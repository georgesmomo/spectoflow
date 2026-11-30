'use strict';
/*
 * What this computer is connected to (D98c): GitHub, GitLab, Vercel, Netlify, Cloudflare, and Docker — the Connections tab.
 *
 * The state comes from the CLIs' own commands (`gh auth status`, `vercel whoami`…): spectoflow never reads, stores or sends a token — each
 * CLI keeps its own login, and "Connect" simply runs that CLI's login (command catalog, in a terminal window). Local only: the answer names
 * accounts on this machine.
 *
 * Probes run without a shell, with a timeout, and are cached for 60 seconds (a tab opened twice does not run six programs twice). `exec`
 * is injectable, so the tests answer with canned output.
 */
const cp = require('child_process');
const catalog = require('./command-catalog');
const which = require('./which');
const environments = require('./environments');

const TTL_MS = 60 * 1000;
const PROBE_MS = 10 * 1000;
const WIN_SHELL = /^(npm|npx|vercel|netlify|wrangler)$/;

// → { code, stdout, stderr, notFound, timedOut }. Never throws.
function defaultExec(bin, args, { timeoutMs = PROBE_MS, env = process.env, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, timedOut = false, child;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: null, stdout: out, stderr: err, notFound: false, timedOut, ...r }); };
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } finish({}); }, timeoutMs);
    try {
      child = cp.spawn(bin, args, { env: { ...which.augmentedEnv(env, { platform }), NO_COLOR: '1', FORCE_COLOR: '0', GH_PROMPT_DISABLED: '1', TERM: 'dumb' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: platform === 'win32' && WIN_SHELL.test(bin) });
    } catch (e) { return finish({ notFound: e.code === 'ENOENT', stderr: e.message }); }
    child.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
    child.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    child.once('error', (e) => finish({ notFound: e.code === 'ENOENT', stderr: e.message }));
    child.once('close', (code) => finish({ code }));
  });
}

const clean = (s) => String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const both = (r) => clean(r.stdout) + '\n' + clean(r.stderr);
const word = (s) => (/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,98}$/.test(s) ? s : null); // an account name, never free text
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };

// ---- one probe per CLI. Each → { connected, account?, detail? } from the output of the CLI's own status command. ----------------------------
const PROBES = {
  async gh(run) {
    const j = await run('gh', ['auth', 'status', '--json', 'hosts']);
    const data = j.code === 0 || j.stdout ? parseJson(j.stdout) : null;
    if (data && data.hosts && typeof data.hosts === 'object') {
      for (const list of Object.values(data.hosts)) for (const h of Array.isArray(list) ? list : []) {
        if (h && h.state === 'success' && h.active !== false && word(h.login)) return { connected: true, account: h.login, detail: word(h.host) || undefined };
      }
      return { connected: false };
    }
    const t = await run('gh', ['auth', 'status']);
    const m = /Logged in to (\S+) (?:account|as) (\S+)/i.exec(both(t));
    return m && word(m[2]) ? { connected: true, account: m[2], detail: word(m[1]) || undefined } : { connected: false };
  },
  async glab(run) {
    const r = await run('glab', ['auth', 'status']);
    const m = /Logged in to (\S+) (?:as|account) (\S+)/i.exec(both(r));
    return m && word(m[2].replace(/[()]/g, '')) ? { connected: true, account: m[2].replace(/[()]/g, ''), detail: word(m[1]) || undefined } : { connected: false };
  },
  async vercel(run) {
    const r = await run('vercel', ['whoami']);
    if (r.code !== 0) return { connected: false };
    const name = clean(r.stdout).split('\n').map((l) => l.trim()).filter(Boolean).pop();
    return word(name || '') ? { connected: true, account: name } : { connected: false };
  },
  async netlify(run) {
    const r = await run('netlify', ['status', '--json']);
    const j = parseJson(r.stdout);
    const acct = j && (j.account || j.userData || {});
    const name = acct && (acct.name || acct.email || acct.full_name);
    if (name && /^[^\r\n]{1,100}$/.test(name)) return { connected: true, account: String(name) };
    const t = both(r);
    const m = /(?:Name|Email):\s*(.+)/i.exec(t);
    if (m && !/not (?:logged|signed)|run `?netlify login/i.test(t)) return { connected: true, account: m[1].trim().slice(0, 100) };
    return { connected: false };
  },
  async wrangler(run) {
    const r = await run('wrangler', ['whoami', '--json']);
    const j = parseJson(r.stdout);
    if (j && j.loggedIn === true) return { connected: true, account: String(j.email || (j.accounts && j.accounts[0] && j.accounts[0].name) || 'Cloudflare').slice(0, 100) };
    if (j && j.loggedIn === false) return { connected: false };
    const m = /associated with the email (\S+)/i.exec(both(r));
    return m ? { connected: true, account: m[1].replace(/[.,]$/, '') } : { connected: false };
  },
};
const VERSION_ARG = { gh: ['--version'], glab: ['--version'], vercel: ['--version'], netlify: ['--version'], wrangler: ['--version'] };

async function probeService(id, run) {
  const svc = catalog.SERVICES[id], tool = catalog.TOOLS[svc.tool];
  const base = { id, name: svc.name, tool: svc.tool, toolName: tool.name, installPage: tool.page, npm: !!tool.npm };
  const v = await run(svc.tool, VERSION_ARG[svc.tool]);
  if (v.notFound || (v.code !== 0 && !clean(v.stdout).trim() && !clean(v.stderr).trim())) return { ...base, installed: false, connected: false };
  if (v.code !== 0 && /not found|not recognized|no such file/i.test(both(v))) return { ...base, installed: false, connected: false };
  let p;
  try { p = await PROBES[svc.tool](run); } catch { p = { connected: false }; }
  return { ...base, installed: true, connected: !!p.connected, ...(p.account ? { account: p.account } : {}), ...(p.detail ? { detail: p.detail } : {}) };
}

async function probeDocker(run) {
  const v = await run('docker', ['--version']);
  if (v.notFound || (v.code !== 0 && /not found|not recognized/i.test(both(v)))) return { installed: false, running: false };
  const i = await run('docker', ['info', '--format', '{{.ServerVersion}}']);
  if (i.code === 0 && /\S/.test(i.stdout)) return { installed: true, running: true, version: clean(i.stdout).trim().slice(0, 40) };
  const t = both(i);
  return { installed: true, running: false, ...(/permission denied/i.test(t) ? { detail: 'no-access' } : /cannot connect|is the docker daemon running|error during connect/i.test(t) ? { detail: 'stopped' } : {}) };
}

const cache = { at: 0, data: null };

// The state of everything, cached for a minute (`refresh: true` skips the cache). → { at, services: [...], docker, environments: [...] }
async function status(root, { exec = defaultExec, now = Date.now, refresh = false, useCache = true, env, platform } = {}) {
  let hit = null;
  if (useCache && !refresh && cache.data && now() - cache.at < TTL_MS) hit = cache.data;
  if (!hit) {
    // A probe that throws is a probe that found nothing: it must not take the others down.
    const run = async (bin, args) => {
      try { return await exec(bin, args, { timeoutMs: PROBE_MS, env: env || process.env, platform: platform || process.platform }); }
      catch (e) { return { code: null, stdout: '', stderr: String((e && e.message) || e), notFound: false }; }
    };
    const ids = Object.keys(catalog.SERVICES);
    const [services, docker] = await Promise.all([Promise.all(ids.map((id) => probeService(id, run))), probeDocker(run)]);
    hit = { at: new Date(now()).toISOString(), services, docker };
    if (useCache) { cache.at = now(); cache.data = hit; }
  }
  let envs = [];
  try { envs = environments.summary(root).environments.filter((e) => ['coolify', 'dokploy', 'vercel'].includes(e.type)).map((e) => ({ name: e.name, type: e.type })); } catch { /* no environments yet */ }
  return { ...hit, environments: envs };
}
const forget = () => { cache.at = 0; cache.data = null; };

module.exports = { status, forget, defaultExec, probeService, PROBES, TTL_MS };
