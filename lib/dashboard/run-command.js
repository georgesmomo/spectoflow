'use strict';
/*
 * The Run button (D98c): offer a command from the catalog, run it when the person says so, show what it prints, and — when it fails or
 * needs a terminal — offer a terminal window or administrator rights. Local only (see ops.js: `command.*` refuse a remote caller and
 * anything that is not a browser page's own fetch).
 *
 * What protects the person, said straight:
 *  - the catalog (lib/command-catalog.js): there is no free text to run, only ids and validated parameters, and no shell;
 *  - the person SEES the exact words before clicking, in the card, and confirms inside it;
 *  - an offer is HMAC-signed with a key that lives in this process's memory, expires after two minutes and works once, for the project
 *    it was made for — a replayed or edited offer is refused;
 *  - every launch leaves a line in `runtime.commands` (the last 50: which entry, the words, how it went, when).
 * What does NOT protect: an agent's shell can reach this loopback hub and `curl` the same endpoints; `Sec-Fetch-Site: same-origin` (what
 * ops.js requires) is a speed bump an honest agent does not cross, not a wall against a hostile one. The agent can also only ever pick
 * a catalog entry — and the catalog holds nothing it cannot already do from its own shell.
 *
 * Output is streamed over SSE (`command-line`, `command-end`, marked `localOnly` so the hub never relays them online), secrets scrubbed
 * and capped. One command at a time per project.
 */
const crypto = require('crypto');
const cp = require('child_process');
const catalog = require('../command-catalog');
const which = require('../which');
const terminalLaunch = require('../terminal-launch');
const store = require('../store');

class CommandError extends Error { constructor(status, message) { super(message); this.status = status; } }

const LIMITS = { stream: 64 * 1024, tail: 8 * 1024, chunk: 4096, offers: 200, history: 50 };

// ---- scrubbing ---------------------------------------------------------------------------------------------------------
const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g, /\bgithub_pat_[A-Za-z0-9_]{20,}/g, /\bglpat-[A-Za-z0-9_-]{10,}/g, /\bnpm_[A-Za-z0-9]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, /\bAKIA[0-9A-Z]{16}\b/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
];
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KEYED = /((?:token|secret|password|passwd|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi;
// Variables of the environment that look like secrets: their VALUES are scrubbed wherever they appear in the output.
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE|AUTH)/i;
function secretValues(env) {
  return Object.entries(env || {}).filter(([k, v]) => SECRET_ENV.test(k) && typeof v === 'string' && v.length >= 8).map(([, v]) => v);
}
function scrub(text, values = []) {
  let s = String(text);
  for (const v of values) if (s.includes(v)) s = s.split(v).join('[hidden]');
  for (const re of TOKEN_PATTERNS) s = s.replace(re, '[hidden]');
  s = s.replace(BEARER, (m, kind) => kind + ' [hidden]');
  return s.replace(KEYED, (m, head) => head + '[hidden]');
}

const WIN_SHELL = /^(npm|npx|vercel|netlify|wrangler)$/;

function createRunner(opts = {}) {
  const key = opts.key || crypto.randomBytes(32); // in this process's memory only: an offer does not outlive the hub
  const now = opts.now || Date.now;
  const spawn = opts.spawn || cp.spawn;
  const find = opts.find || which.find;
  const platform = opts.platform || process.platform;
  const baseEnv = opts.env || process.env;
  const launcher = opts.launch || terminalLaunch.launch;
  const ttl = opts.ttlMs || 2 * 60 * 1000;
  const home = opts.home;

  const offers = new Map(); // random part → { entryId, params, root, exp, used }
  const active = new Map(); // project root → command id

  // dockerDesktop: Docker's own desktop app is how this machine runs Docker (Linux: a user service, no administrator rights; `systemctl start docker`
  // starts an engine that is not installed there and waits for a password — found in the owner's rc.6 test).
  const dockerDesktop = () => { try { const h = home || require('os').homedir(); return platform === 'linux' && !!h && require('fs').existsSync(require('path').join(h, '.docker', 'desktop')); } catch { return false; } };
  const machine = () => ({ platform, home, dockerDesktop: dockerDesktop(), has: (b) => !!find(b, { env: baseEnv, platform }) });
  const sign = (rand, rec) => crypto.createHmac('sha256', key).update([rand, rec.exp, rec.root, rec.entryId, JSON.stringify(Object.keys(rec.params).sort().map((k) => [k, rec.params[k]]))].join('\n')).digest('hex').slice(0, 40);

  function purge() {
    const t = now();
    for (const [k, v] of offers) if (v.exp < t) offers.delete(k);
    while (offers.size > LIMITS.offers) offers.delete(offers.keys().next().value);
  }
  function mint(root, entryId, params) {
    purge();
    const rand = crypto.randomBytes(9).toString('hex');
    const rec = { entryId, params, root, exp: now() + ttl, used: false };
    offers.set(rand, rec);
    return { offerId: `${rand}.${rec.exp}.${sign(rand, rec)}`, expiresAt: new Date(rec.exp).toISOString() };
  }
  // The offer behind an id, for THIS project — or an error. Does not use it up.
  function check(root, offerId) {
    const parts = typeof offerId === 'string' ? offerId.split('.') : [];
    if (parts.length !== 3) throw new CommandError(400, 'Not an offer.');
    const [rand, exp, sig] = parts;
    const rec = offers.get(rand);
    if (!rec) throw new CommandError(410, 'This offer has expired or was already used: ask again.');
    const good = Buffer.from(sign(rand, rec));
    const got = Buffer.from(String(sig).padEnd(good.length, ' ').slice(0, good.length));
    if (String(rec.exp) !== exp || sig.length !== good.length || !crypto.timingSafeEqual(good, got)) throw new CommandError(403, 'This offer was changed: ask again.');
    if (rec.root !== root) throw new CommandError(403, 'This offer is for another project.');
    if (rec.exp < now()) { offers.delete(rand); throw new CommandError(410, 'This offer has expired: ask again.'); }
    if (rec.used) throw new CommandError(410, 'This offer was already used: ask again.');
    return { rand, rec };
  }

  const adminOf = (b) => (b.root ? terminalLaunch.adminPlan({ argv: b.argv, platform, find }) : null);
  const descr = (b, root, o) => ({
    ok: true, ...o, id: b.id, title: b.title, params: b.params, risk: b.risk, argv: b.shown, display: b.display, root: b.root, tty: b.tty,
    admin: (() => { const a = adminOf(b); return a ? (a.ok ? { available: true, display: ['pkexec', '--disable-internal-agent', b.shown[0], ...b.shown.slice(1)].join(' ') } : { available: false, message: a.message }) : null; })(),
  });

  // ---- offer ----------------------------------------------------------------------------------------------------------
  function offer(root, { id, params } = {}) {
    let b;
    try { b = catalog.build(id, params, machine()); } catch (e) { if (e instanceof catalog.CatalogError) throw new CommandError(e.status || 400, e.message); throw e; }
    if (!b.available) return { ok: false, id: b.id, title: b.title, code: b.code, message: b.message, ...(b.page ? { page: b.page } : {}) };
    return descr(b, root, mint(root, b.id, b.params));
  }

  // ---- audit ----------------------------------------------------------------------------------------------------------
  function record(root, rec) {
    try {
      store.updateRuntime(root, (rt) => {
        rt.commands = Array.isArray(rt.commands) ? rt.commands : [];
        const i = rec.cmdId ? rt.commands.findIndex((c) => c.cmdId === rec.cmdId) : -1;
        if (i >= 0) rt.commands[i] = { ...rt.commands[i], ...rec }; else rt.commands.push(rec);
        if (rt.commands.length > LIMITS.history) rt.commands = rt.commands.slice(-LIMITS.history);
      });
    } catch { /* an audit line that cannot be written must not hide the command's own result */ }
  }

  // ---- running --------------------------------------------------------------------------------------------------------
  // Runs bin/args in the project, streams the scrubbed output, ends with `command-end`. `via`: 'run' | 'admin'.
  function execute(root, built, { bin, args, via, cmdId }, ctx) {
    const env = { ...which.augmentedEnv(baseEnv, { platform, home }), NO_COLOR: '1', FORCE_COLOR: '0', GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', TERM: 'dumb' }; // no prompt: stdin is closed (git push would wait for a password for ever)
    delete env.SPECTOFLOW_DASHBOARD_RUN;
    const secrets = secretValues(env);
    const started = now();
    const emit = (e) => { try { ctx.emit({ ...e, id: cmdId, localOnly: true }); } catch { /* a closed stream */ } };
    let streamed = 0, truncated = false, tail = '', pending = '', done = false, timedOut = false, timer = null, child = null, notFound = false;
    const push = (text) => {
      let clean = scrub(text, secrets);
      tail = (tail + clean).slice(-LIMITS.tail);
      if (truncated) return;
      let note = '';
      if (streamed + clean.length > LIMITS.stream) { truncated = true; clean = clean.slice(0, Math.max(0, LIMITS.stream - streamed)); note = '\n… output truncated\n'; }
      streamed += clean.length;
      for (let i = 0; i < clean.length; i += LIMITS.chunk) emit({ type: 'command-line', chunk: clean.slice(i, i + LIMITS.chunk) });
      if (note) emit({ type: 'command-line', chunk: note });
    };
    // Whole lines only: a secret cut in two by a chunk boundary would not match its pattern.
    const take = (d) => {
      pending += d.toString('utf8');
      const cut = pending.lastIndexOf('\n');
      if (cut >= 0) { push(pending.slice(0, cut + 1)); pending = pending.slice(cut + 1); }
      else if (pending.length > LIMITS.chunk) { push(pending); pending = ''; }
    };
    const finish = (code, signal) => {
      if (done) return; done = true; clearTimeout(timer);
      if (pending) { push(pending); pending = ''; }
      active.delete(root);
      const failed = code !== 0;
      const eacces = /EACCES|EPERM|permission denied/i.test(tail);
      const follow = {};
      if (failed) {
        follow.terminal = mint(root, built.id, built.params);
        if (via !== 'admin' && built.root) { const a = adminOf(built); if (a && a.ok) follow.admin = { ...mint(root, built.id, built.params), display: ['pkexec', '--disable-internal-agent', built.shown[0], ...built.shown.slice(1)].join(' ') }; }
        if (built.id === 'install-cli' && eacces) {
          try { const alt = offer(root, { id: 'install-cli-user', params: built.params }); if (alt.ok) follow.alternatives = [alt]; } catch { /* none */ }
        }
      }
      const ms = now() - started;
      record(root, { cmdId, code: typeof code === 'number' ? code : null, ms, ...(timedOut ? { timedOut: true } : {}), ...(notFound ? { notFound: true } : {}) });
      emit({ type: 'command-end', code: typeof code === 'number' ? code : null, signal: signal || null, timedOut, notFound, ms, via, followUps: follow });
      try { ctx.emit({ type: 'change' }); } catch { /* closed */ }
    };
    try {
      child = spawn(bin, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: platform === 'win32' && WIN_SHELL.test(bin) });
    } catch (e) { notFound = e.code === 'ENOENT'; push(`${bin}: ${e.code === 'ENOENT' ? 'command not found' : e.message}\n`); finish(null, null); return; }
    timer = setTimeout(() => {
      timedOut = true; push('\n… stopped: it took too long.\n');
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(null, 'SIGTERM'); }, 3000).unref();
    }, opts.timeoutMs || built.timeoutMs || 5 * 60 * 1000);
    if (timer.unref) timer.unref();
    child.stdout && child.stdout.on('data', take);
    child.stderr && child.stderr.on('data', take);
    child.once('error', (e) => { notFound = e.code === 'ENOENT'; push(`${bin}: ${e.code === 'ENOENT' ? 'command not found' : e.message}\n`); finish(null, null); });
    child.once('close', (code, signal) => finish(code, signal));
  }

  function rebuild(rec) {
    let b;
    try { b = catalog.build(rec.entryId, rec.params, machine()); } catch (e) { if (e instanceof catalog.CatalogError) throw new CommandError(e.status || 400, e.message); throw e; }
    if (!b.available) throw new CommandError(409, b.message);
    return b;
  }

  // ---- run ------------------------------------------------------------------------------------------------------------
  function run(root, { offerId } = {}, ctx) {
    const { rand, rec } = check(root, offerId);
    const built = rebuild(rec);
    if (built.tty) throw new CommandError(409, 'This command asks you questions: open it in a terminal window.');
    if (active.has(root)) throw new CommandError(409, 'Another command is still running.');
    rec.used = true; offers.delete(rand);
    const cmdId = rand;
    active.set(root, cmdId);
    record(root, { cmdId, cmd: built.id, display: built.display, via: 'run', at: new Date(now()).toISOString(), code: null });
    execute(root, built, { bin: built.argv[0], args: built.argv.slice(1), via: 'run', cmdId }, ctx);
    return { started: true, id: cmdId, display: built.display };
  }

  // ---- escalate: a terminal window, or administrator rights ----------------------------------------------------------------
  async function escalate(root, { offerId, how } = {}, ctx) {
    if (how !== 'terminal' && how !== 'admin') throw new CommandError(400, 'how must be "terminal" or "admin".');
    const { rand, rec } = check(root, offerId);
    const built = rebuild(rec);
    if (how === 'terminal') {
      rec.used = true; // double click
      const r = await launcher({ argv: built.argv, cwd: root, platform, find, env: which.augmentedEnv(baseEnv, { platform, home }) });
      if (!r.ok) { rec.used = false; throw new CommandError(409, r.message || 'No terminal could be opened.'); }
      offers.delete(rand);
      record(root, { cmdId: rand, cmd: built.id, display: built.display, via: 'terminal', at: new Date(now()).toISOString(), code: null, launched: true });
      try { ctx.emit({ type: 'command-end', id: rand, code: null, launched: true, terminal: r.terminal, via: 'terminal', followUps: {}, localOnly: true }); ctx.emit({ type: 'change' }); } catch { /* closed */ }
      return { launched: true, terminal: r.terminal, id: rand, display: built.display };
    }
    if (!built.root) throw new CommandError(409, 'This command does not need administrator rights.');
    const plan = terminalLaunch.adminPlan({ argv: built.argv, platform, find });
    if (!plan.ok) throw new CommandError(409, plan.message);
    if (active.has(root)) throw new CommandError(409, 'Another command is still running.');
    rec.used = true; offers.delete(rand);
    active.set(root, rand);
    record(root, { cmdId: rand, cmd: built.id, display: built.display, via: 'admin', at: new Date(now()).toISOString(), code: null });
    execute(root, built, { bin: plan.bin, args: plan.args, via: 'admin', cmdId: rand }, ctx);
    return { started: true, id: rand, display: built.display };
  }

  const busy = (root) => active.has(root);
  return { offer, run, escalate, busy, _offers: offers };
}

const history = (root) => { try { const c = store.readRuntime(root).commands; return Array.isArray(c) ? c : []; } catch { return []; } };

let shared = null;
const defaultRunner = () => shared || (shared = createRunner());

module.exports = { createRunner, defaultRunner, scrub, history, CommandError, LIMITS };
