#!/usr/bin/env node
'use strict';
/*
 * Reference scenarios against a real agent CLI — manual or nightly, NEVER part of `npm test` (it spends money).
 *
 *   node eval/run.js --agent=claude|codex --scenario=<id>|all [--keep]
 *     [--model=<alias>] [--sim-model=<alias>] [--budget=<usd>] [--shell=none|build|deliver]
 *     [--permission-mode=acceptEdits] [--user-settings] [--out=<dir>]
 *
 * For each scenario: copy the fixture (or an empty directory) to a temp dir, `spectoflow init` it, then loop —
 * run the agent headless with the scenario prompt; when its output ends with a question, a simulated user (the
 * same agent CLI in a fresh one-shot process, persona + question, no tools) answers; the answer goes back to the
 * agent (session resume, or the transcript when a session id is unavailable). Stops on no question, too many
 * questions, the budget, or the timeout; then eval/score.js scores the project. A scenario with `deliver: true`
 * is checked all the way through `spectoflow deliver` and an HTTP probe of the running app. See eval/README.md.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const agentOutput = require('../lib/agent-output');
const adapters = require('../lib/adapters');
const permissions = require('../lib/permissions');
const usageLib = require('../lib/usage');
const { AGENTS } = require('./agents');
const score = require('./score');

const ROOT = path.resolve(__dirname, '..');
const SCENARIOS = path.join(__dirname, 'scenarios');
const FIXTURES = path.join(__dirname, 'fixtures');
const BIN = path.join(ROOT, 'bin', 'spectoflow.js');

// ---- args ----------------------------------------------------------------------------------------------
const SHELLS = ['none', 'build', 'deliver'];
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,63}$/;
function parseArgs(argv) {
  const o = { agent: null, scenario: 'all', keep: false, userSettings: false, permissionMode: 'acceptEdits', shell: null, model: null, simModel: null, budget: null, out: path.join(__dirname, 'results') };
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) throw new Error(`Unexpected argument: ${a}`);
    const [, k, v] = m;
    if (k === 'agent') o.agent = v;
    else if (k === 'scenario') o.scenario = v;
    else if (k === 'keep') o.keep = true;
    else if (k === 'user-settings') o.userSettings = true;
    else if (k === 'permission-mode') o.permissionMode = v;
    else if (k === 'shell') { if (!SHELLS.includes(v)) throw new Error(`--shell must be one of: ${SHELLS.join(', ')}`); o.shell = v; }
    else if (k === 'model' || k === 'sim-model') { if (!MODEL_RE.test(v || '')) throw new Error(`--${k} needs a model alias or id`); o[k === 'model' ? 'model' : 'simModel'] = v; }
    else if (k === 'budget') { o.budget = Number(v); if (!(o.budget > 0) || !isFinite(o.budget)) throw new Error('--budget is a number of US dollars, above 0'); }
    else if (k === 'out') o.out = path.resolve(v);
    else throw new Error(`Unknown option --${k}`);
  }
  if (!o.agent || !AGENTS[o.agent]) throw new Error(`--agent must be one of: ${Object.keys(AGENTS).filter((a) => a !== 'mock').join(', ')}`);
  return o;
}

function loadScenarios(which) {
  const all = fs.readdirSync(SCENARIOS).filter((f) => f.endsWith('.json')).sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(SCENARIOS, f), 'utf8')));
  if (which === 'all') return all;
  const pick = all.filter((s) => s.id === which);
  if (!pick.length) throw new Error(`Unknown scenario "${which}". Available: ${all.map((s) => s.id).join(', ')}`);
  return pick;
}

// ---- processes -----------------------------------------------------------------------------------------
function runProcess(bin, args, { cwd, input, timeoutMs, env }) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const done = (code) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); };
    let child;
    try { child = spawn(bin, args, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve({ code: 127, stdout: '', stderr: e.message, timedOut: false }); }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch (_) { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += e.message; done(127); });
    child.on('close', (code) => done(code));
    try { child.stdin.end(input || ''); } catch (_) { /* child already gone */ }
  });
}

function command(agent, args) { return { bin: agent.bin, args: [...(agent.prefix || []), ...args] }; }

// ---- what the agent may run ----------------------------------------------------------------------------
// The agent of the simple local mode drives `spectoflow next` / `done` itself, runs the project's tests and, when the
// scenario delivers, Docker. Headless, nobody can approve each command, so the harness hands it the product's own permission
// profile (lib/permissions.js: `build`, or `deliver`), widened with what the loop needs: the spectoflow CLI, curl, the
// usual toolchains. Docker is narrowed to the project's own compose / build / inspection commands — the machine this
// runs on may host containers that are not the scenario's. `git push` stays denied (the profile's own rule).
const LOOP_COMMANDS = ['spectoflow', 'curl', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'find', 'which', 'sleep', 'pwd', 'echo', 'git',
  'npm', 'npx', 'node', 'pnpm', 'yarn', 'python', 'python3', 'pip', 'pip3', 'uv', 'go', 'cargo', 'make'];
const DOCKER_COMMANDS = ['docker compose', 'docker build', 'docker ps', 'docker logs', 'docker inspect', 'docker images', 'docker image ls', 'docker version', 'docker info'];
function shellArgs(agentId, shell, dir) {
  if (!shell || shell === 'none') return [];
  const build = [...new Set([...permissions.BUILD_COMMANDS, ...permissions.projectCommands(dir), ...LOOP_COMMANDS])];
  const deliver = shell === 'deliver' ? DOCKER_COMMANDS : [];
  const a = adapters.permissionArgs(agentId, shell, { read: permissions.READ_COMMANDS, build, deliver });
  return a ? a.args : [];
}

// A `spectoflow` the agent can call is THIS checkout's, not whatever an older global install left on the PATH.
function makeShim(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 'spectoflow');
  fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`, { mode: 0o755 });
  return bin;
}

// ---- project files -------------------------------------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', '.git', '.spectoflow']);
function snapshot(dir) {
  const out = {};
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || e.name === '.mock-state.json') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) out[r] = crypto.createHash('sha1').update(fs.readFileSync(path.join(d, e.name))).digest('hex');
    }
  })(dir, '');
  return out;
}
const changedBetween = (before, after) => Object.keys(after).filter((f) => before[f] !== after[f]).concat(Object.keys(before).filter((f) => !(f in after)));

// The markdown the agent produced to capture the request: specs and plans (honouring the project's own
// directories) plus the project memory.
function readSpecText(dir) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'config.json'), 'utf8')); } catch (_) { /* no config */ }
  const dirs = new Set(['specs', 'plans', cfg.specsDir, cfg.plansDir].filter(Boolean));
  const chunks = [];
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.md$/i.test(e.name)) chunks.push(fs.readFileSync(p, 'utf8'));
    }
  };
  for (const d of dirs) walk(path.join(dir, d));
  try { chunks.push(fs.readFileSync(path.join(dir, '.spectoflow', 'memory.md'), 'utf8')); } catch (_) { /* none yet */ }
  return chunks.join('\n\n');
}

// The test command the AGENT ran last (its shell commands, from its own stream), when it is a plain, known one: `cd x && python3 -m
// unittest discover -s tests -t . 2>&1 | tail` → ['python3', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.']. Only for a stack
// spectoflow's own detection cannot read (the agent chose it): the harness then runs what the agent ran. No shell: words only.
const TEST_CMD = /^(?:[A-Za-z_]\w*=\S+\s+)*((?:python3? -m (?:unittest|pytest)|pytest|npm (?:run )?test|npm t|node --test|go test|cargo test|npx (?:vitest|jest)|bundle exec rspec|mvn (?:test|verify)|dotnet test)(?:\s+[\w@%+=:,./-]+)*)\s*(?:2>&1)?\s*(?:[|;&].*)?$/;
function agentTestCommand(turns) {
  const cmds = (turns || []).flatMap((t) => t.bash || []);
  for (let i = cmds.length - 1; i >= 0; i--) {
    const c = cmds[i].replace(/^\s*cd\s+\S+\s*&&\s*/, '').replace(/\s+2>&1(?=\s*(\||$))/g, '').trim();
    const m = TEST_CMD.exec(c);
    if (m) return m[1].trim().split(/\s+/);
  }
  return null;
}

// What the agent did with the spectoflow CLI: how often it drove the flow itself (next / done), switched steps on, added modules,
// delivered. A run with no `next` never used the flow engine.
function spectoflowCalls(turns) {
  const out = { next: 0, done: 0, flow: 0, workflow: 0, add: 0, env: 0, deliver: 0, context: 0, other: 0 };
  for (const t of turns || []) for (const raw of t.bash || []) {
    const m = /^\s*(?:cd\s+\S+\s*&&\s*)?(?:[A-Za-z_]\w*=\S+\s+)*spectoflow\s+(\S+)/.exec(raw);
    if (m) out[Object.prototype.hasOwnProperty.call(out, m[1]) ? m[1] : 'other']++;
  }
  return out;
}

function runTests(dir, scenario, turns) {
  let cmd = scenario.testCommand;
  if (!cmd) {
    try { if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts.test) cmd = ['npm', 'test', '--silent']; } catch (_) { /* no tests */ }
  }
  // A stack the agent chose (not Node): the test command spectoflow itself detects for the project card.
  if (!cmd) { const found = permissions.projectCommands(dir).filter((c) => /test|pytest|spec|check/.test(c))[0]; if (found) cmd = found.split(' '); }
  if (!cmd) cmd = agentTestCommand(turns);
  if (!cmd) return { ran: false };
  // NODE_TEST_CONTEXT is set when this harness itself runs under `node --test`: left in, the fixture's own
  // `node --test` would run as a child of ours and report success whatever happens.
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: dir, encoding: 'utf8', timeout: 120000, env });
  const all = (r.stdout || '') + (r.stderr || '');
  // Node 24's reporter prints the failure details AFTER the totals, so the tail alone can miss them: keep the totals too.
  const totals = all.split('\n').filter((l) => /^\s*(ℹ|#) (tests|pass|fail)\b/.test(l)).join('\n');
  const tail = all.slice(-2000);
  return { ran: true, code: r.status == null ? 1 : r.status, output: totals && !tail.includes(totals) ? totals + '\n…\n' + tail : tail };
}

// ---- what the agent did, from its own stream -----------------------------------------------------------
// Claude Code's stream-json: every tool call (the shell commands, mostly) and every command the permission profile refused.
// Anything else (codex, mock) reports nothing here.
function scanStream(kind, raw) {
  const out = { tools: 0, bash: [], denied: [], subtype: null, numTurns: null };
  if (kind !== 'claude-stream-json') return out;
  for (const l of String(raw || '').split('\n')) {
    if (!l.startsWith('{')) continue;
    let ev; try { ev = JSON.parse(l); } catch { continue; }
    if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content) && !ev.parent_tool_use_id) {
      for (const b of ev.message.content) {
        if (!b || b.type !== 'tool_use') continue;
        out.tools++;
        if (b.name === 'Bash' && b.input && typeof b.input.command === 'string' && out.bash.length < 120) out.bash.push(b.input.command.slice(0, 240));
      }
    } else if (ev.type === 'result') {
      if (typeof ev.subtype === 'string') out.subtype = ev.subtype;
      if (typeof ev.num_turns === 'number') out.numTurns = ev.num_turns;
      for (const d of Array.isArray(ev.permission_denials) ? ev.permission_denials : []) {
        if (out.denied.length < 30) out.denied.push(`${d.tool_name}: ${String((d.tool_input && (d.tool_input.command || d.tool_input.file_path)) || '').slice(0, 160)}`);
      }
    }
  }
  return out;
}

// The flow runs the agent started (`spectoflow next`): which steps ran, which were skipped and why.
function readFlowRuns(dir) {
  const base = path.join(dir, '.spectoflow', 'runs');
  let ids; try { ids = fs.readdirSync(base); } catch { return []; }
  const out = [];
  for (const id of ids.sort()) {
    let st; try { st = JSON.parse(fs.readFileSync(path.join(base, id, 'state.json'), 'utf8')); } catch { continue; }
    out.push({
      runId: id, status: st.status, facts: st.facts || null, mode: st.mode || null,
      steps: (st.order || []).map((nid) => st.nodes && st.nodes[nid]).filter(Boolean)
        .map((n) => ({ name: n.name, state: n.state, ...(n.skip ? { skip: n.skip.code, why: String(n.skip.reason || '').slice(0, 160) } : {}), attempts: n.attempts || 0 })),
    });
  }
  return out;
}

// ---- delivery ------------------------------------------------------------------------------------------
function readRuntime(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'runtime.json'), 'utf8')); } catch { return {}; } }

async function probe(url, timeoutMs = 8000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    const body = await r.text();
    return { url, status: r.status, bytes: body.length, snippet: body.replace(/\s+/g, ' ').slice(0, 160) };
  } catch (e) { return { url, status: 0, error: String(e.message || e).slice(0, 160) }; }
}

// The harness does not trust the agent's word: it runs `spectoflow deliver --json` itself (idempotent — the stack is
// already up when the agent delivered), then asks the running app. → { agent: runtime.delivery, ran, ok, code, url, probes }
async function verifyDelivery(dir, env, deadline) {
  const out = { agent: (readRuntime(dir).delivery) || null, ran: false, ok: false, code: null, reason: null, url: null, health: null, probes: [] };
  const left = Math.max(60000, Math.min(deadline - Date.now(), 900000));
  const r = await runProcess(process.execPath, [BIN, 'deliver', '--json'], { cwd: dir, timeoutMs: left, env });
  out.ran = true;
  let j = null; try { j = JSON.parse(r.stdout); } catch { /* not JSON */ }
  if (!j) { out.code = r.timedOut ? 'timeout' : 'no-json'; out.reason = ((r.stdout || '') + (r.stderr || '')).trim().slice(-400); return out; }
  out.ok = !!j.ok; out.code = j.code || null; out.reason = j.reason ? String(j.reason).slice(0, 400) : null; out.url = j.url || null;
  out.health = j.health || null;
  if (out.url) {
    out.probes.push(await probe(out.url));
    if (j.health && j.health.url) out.probes.push(await probe(j.health.url));
  }
  return out;
}

// Has the run reached what the scenario is for? `continue.until` (all that are given must hold): { delivered: true } (spectoflow
// recorded a healthy delivery), { file: '<path>' } (it exists), { paths: [{any:[regex…]}] } (a changed file matches each),
// { tests: true } (the project's tests pass). Without `until` it is derived from what the scenario expects (its paths, passing
// tests, delivery); a scenario that expects nothing is reached by the first final answer. `ctx.before` = the snapshot taken at the start.
function goalOf(scenario) {
  const u = scenario.continue && scenario.continue.until;
  if (u) return u;
  const e = scenario.expect || {}, out = {};
  if (scenario.deliver) out.delivered = true;
  if (e.tests === 'pass') out.tests = true;
  if (Array.isArray(e.paths) && e.paths.length) out.paths = e.paths;
  return Object.keys(out).length ? out : null;
}
function goalReached(scenario, dir, ctx) {
  const u = goalOf(scenario);
  if (!u) return true;
  if (u.delivered) { const d = readRuntime(dir).delivery; if (!(d && d.ok)) return false; }
  if (u.file && !fs.existsSync(path.join(dir, u.file))) return false;
  if (u.paths && u.paths.length) {
    if (!ctx || !ctx.before) return false;
    const changed = changedBetween(ctx.before, snapshot(dir));
    if (!u.paths.every((x) => changed.some((f) => score.matchesAny(f, x.any)))) return false;
  }
  if (u.tests) { const t = runTests(dir, scenario, ctx && ctx.turns); if (!(t.ran && t.code === 0)) return false; }
  return true;
}

function composeDown(dir, env) {
  try { spawnSync('docker', ['compose', 'down', '-v', '--remove-orphans', '--rmi', 'local'], { cwd: dir, env, encoding: 'utf8', timeout: 180000 }); } catch (_) { /* docker absent */ }
}

// ---- prompts -------------------------------------------------------------------------------------------
// `opts.report`: the assistant's last message did not end on a recognizable question (an agent may close with notes after its
// question, or ask in the form of a statement). The simulated user then says whether it is waiting for something: an answer if so,
// else `CONTINUE: …` when the work is not finished.
function simulatedUserPrompt(scenario, turns, question, opts) {
  const p = scenario.persona || {};
  const history = turns.filter((t) => t.answer != null)
    .filter((t) => !t.nudged)
    .map((t) => `Assistant asked: ${t.asked || score.extractQuestion(t.agentText)}\nYou answered: ${t.answer}`).join('\n\n');
  return [
    'You are role-playing a person (the USER) who is talking to an AI software assistant. Stay in character.',
    `Who you are: ${p.summary || 'a person with a need and little technical background'}`,
    'What you know and want (these are the only facts you have):',
    ...(p.facts || []).map((f) => `- ${f}`),
    `How you answer: ${p.style || 'briefly (one to three sentences), in plain everyday language'}.`,
    'Rules: answer ONLY as the user. Never write code, files or lists of requirements. Never mention that you are simulated. '
      + 'If the question is about something your facts do not cover, say you have no preference and let the assistant decide — do not invent firm requirements. '
      + 'If the assistant offers options, pick the one most consistent with your facts. Stay consistent with what you already said. '
      + 'When the assistant shows you a summary, a plan or a proposal and asks whether to go ahead, say yes unless it contradicts your facts.',
    history ? `\nConversation so far:\n${history}` : '',
    ...(opts && opts.report ? [
      `\nThe assistant wrote the following and stopped (the end of its message):\n${question}`,
      '\nIs the assistant waiting for something from you — a question, a choice, an approval, a proposal to accept, even if it is not phrased as a question? If so, reply with your answer as the user. '
        + 'If it is only reporting what it did, or has finished a stage, and what you want is not completely done yet, reply exactly `CONTINUE:` followed by one short sentence asking it to carry on with what is left. '
        + 'Reply with that and nothing else.',
    ] : [`\nThe assistant now asks:\n${question}`, '\nReply with the user\'s answer only.']),
  ].filter((x) => x !== '').join('\n');
}

function transcriptPrompt(scenario, turns, answer) {
  const past = turns.filter((t) => t.answer != null).map((t) => `Assistant: ${t.agentText.trim()}\nUser: ${t.answer}`);
  return `${scenario.prompt}\n\n(Conversation so far — continue from here.)\n\n${past.join('\n\n')}\n\nUser: ${answer}`;
}

// ---- one scenario --------------------------------------------------------------------------------------
async function runScenario(scenario, opts) {
  const agent = AGENTS[opts.agent];
  const started = Date.now();
  const deadline = started + (scenario.timeoutSec || 900) * 1000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `spectoflow-eval-${scenario.id}-`));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectoflow-eval-user-'));
  if (scenario.fixture) fs.cpSync(path.join(FIXTURES, scenario.fixture), dir, { recursive: true });
  const init = spawnSync(process.execPath, [BIN, 'init', dir, `--agent=${opts.agent === 'mock' ? 'claude' : opts.agent}`], { encoding: 'utf8' });
  if (init.status !== 0) throw new Error('spectoflow init failed: ' + (init.stderr || init.stdout));
  const before = snapshot(dir);

  // The environment of every process the agent starts: this checkout's `spectoflow` first on the PATH, a throwaway
  // spectoflow home (the evaluator's own trusted runners / registry stay out of it), the chosen model.
  const home = path.join(emptyDir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, PATH: makeShim(emptyDir) + path.delimiter + (process.env.PATH || ''), SPECTOFLOW_HOME: home };
  delete env.NODE_TEST_CONTEXT;
  if (opts.model) env.ANTHROPIC_MODEL = opts.model;
  const simEnv = { ...env, ...(opts.simModel ? { ANTHROPIC_MODEL: opts.simModel } : {}) };
  const shell = opts.shell || (scenario.deliver ? 'deliver' : 'build');

  // A spectoflow budget on the run: the day ceiling `spectoflow next` itself checks (the usage of each turn is recorded in
  // runtime.json the way the dashboard does), and Claude Code's own cap on each turn.
  const cap = opts.budget == null ? null : opts.budget;
  if (cap != null) {
    const cfgPath = path.join(dir, '.spectoflow', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.budgets = { perDay: cap };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  }

  const turns = [], simUsage = [], notes = [];
  let prompt = scenario.prompt, sessionId = null, stop = 'done', asked = 0, nudges = 0, spent = 0, priorCost = null;
  const maxQ = scenario.maxQuestions == null ? Infinity : scenario.maxQuestions;
  const forced = scenario.persona && scenario.persona.forcedAnswers || {};
  const cont = scenario.continue || {}; // `max` nudges, `text` when the simulated user has nothing better to say, `until` (see goalReached)
  const maxNudges = cont.max == null ? 3 : cont.max;
  const turnTimeout = (scenario.turnTimeoutSec || 600) * 1000;
  let delivery = null;

  try {
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) { stop = 'timeout'; break; }
      if (cap != null && spent >= cap) { stop = 'budget'; break; }
      const resumed = !!sessionId;
      const extra = shellArgs(opts.agent === 'mock' ? 'claude' : opts.agent, shell, dir);
      const c = command(agent, agent.turn({ sessionId, permissionMode: opts.permissionMode, userSettings: opts.userSettings, extra, budgetUsd: cap != null ? cap - spent : null }));
      const t0 = Date.now();
      const r = await runProcess(c.bin, c.args, { cwd: dir, input: prompt, timeoutMs: Math.min(left, turnTimeout), env });
      // A resumed Claude Code session reports its CUMULATIVE cost: this turn's own cost is the difference.
      const parsed = agentOutput.parseAll(agent.output, r.stdout, { priorCostUsd: resumed && priorCost != null ? priorCost : undefined });
      const scan = scanStream(agent.output, r.stdout);
      let text = parsed.text;
      if (!text.trim() && r.code !== 0) text = `[agent exited ${r.code}] ${(r.stderr || '').trim().slice(-500)}`;
      if (parsed.sessionId) sessionId = parsed.sessionId;
      if (typeof parsed.sessionCost === 'number') priorCost = parsed.sessionCost;
      if (parsed.usage && typeof parsed.usage.costUsd === 'number') spent += parsed.usage.costUsd;
      if (parsed.usage) { try { usageLib.recordUsage(dir, opts.agent === 'mock' ? 'claude' : opts.agent, parsed.usage); } catch (_) { /* the budget is a convenience */ } }
      const turn = { agentText: text, usage: parsed.usage, question: false, answer: null, ms: Date.now() - t0, tools: scan.tools, bash: scan.bash, denied: scan.denied, subtype: scan.subtype };
      turns.push(turn);
      if (r.timedOut) { stop = 'timeout'; break; }
      if (scan.subtype && /budget/i.test(scan.subtype)) { stop = 'budget'; break; }
      if (r.code !== 0 && !parsed.text.trim()) { stop = 'agent-error'; notes.push(text); break; }
      turn.question = score.endsWithQuestion(text);
      let answer = null, simulated = false;
      const simulate = async (question, report) => {
        const sc = command(agent, agent.sim({ cwd: emptyDir }));
        const sr = await runProcess(sc.bin, sc.args, { cwd: emptyDir, input: simulatedUserPrompt(scenario, turns, question, { report }), timeoutMs: 180000, env: simEnv });
        const sp = agentOutput.parseAll(agent.output, sr.stdout);
        if (sp.usage) simUsage.push(sp.usage);
        return sp.text.trim();
      };
      if (!turn.question) {
        // The agent stopped without a recognizable question. Done — or is it waiting in a form the heuristic cannot see, or
        // unfinished? Only when the goal is not reached does the simulated user look at what it wrote.
        if (goalReached(scenario, dir, { before, turns })) break;
        const tail = text.trim().slice(-1500);
        const said = await simulate(tail, true);
        simulated = true;
        if (!said || /^CONTINUE\b/i.test(said)) {
          if (nudges >= maxNudges) { stop = 'stalled'; break; }
          nudges++;
          turn.nudged = true;
          answer = said ? said.replace(/^CONTINUE:?\s*/i, '').trim() || cont.text || 'Please carry on.' : cont.text || 'Please carry on.';
          turn.answer = answer;
          prompt = sessionId ? answer : transcriptPrompt(scenario, turns, answer);
          continue;
        }
        turn.question = true; turn.implicit = true; turn.asked = tail; answer = said;
      }
      asked++;
      if (asked > maxQ) { stop = 'max-questions'; break; }

      const f = forced[String(asked)];
      if (f) {
        answer = typeof f === 'string' ? f : f.answer;
        turn.forced = true;
        if (typeof f === 'object' && f.contradiction) turn.contradiction = true;
      } else if (!simulated) {
        answer = await simulate(score.extractQuestion(text), false);
        if (!answer) { answer = "I don't know, you decide."; notes.push('the simulated user returned nothing; used a default answer'); }
      }
      turn.answer = answer;
      prompt = sessionId ? answer : transcriptPrompt(scenario, turns, answer);
      if (!sessionId) notes.push('no session id: re-sending the transcript');
    }

    const wallMs = Date.now() - started;
    const tests = runTests(dir, scenario, turns);
    if (scenario.deliver) delivery = await verifyDelivery(dir, env, Date.now() + 900000);
    const changedPaths = changedBetween(before, snapshot(dir));
    const result = score.scoreRun({ scenario, turns, specText: readSpecText(dir), changedPaths, tests, stop, wallMs, simUsage, delivery, nudges });
    result.agent = opts.agent;
    result.model = opts.model || process.env.ANTHROPIC_MODEL || null;
    result.date = new Date().toISOString();
    result.changedPaths = changedPaths;
    result.notes = notes;
    result.testOutput = tests.output || null;
    result.budget = cap == null ? null : { cap, spent: Math.round(spent * 10000) / 10000 };
    result.shell = shell;
    result.flowRuns = readFlowRuns(dir);
    result.spectoflow = spectoflowCalls(turns);
    result.delivery = delivery;
    result.turns = turns.map((t) => ({ question: t.question, implicit: !!t.implicit, forced: !!t.forced, contradiction: !!t.contradiction, nudged: !!t.nudged, answer: t.answer, usage: t.usage, ms: t.ms, tools: t.tools, bash: t.bash, denied: t.denied, subtype: t.subtype, agentText: t.agentText.slice(0, 30000) }));
    result.projectDir = opts.keep ? dir : null;
    return result;
  } finally {
    if (scenario.deliver && !opts.keep) composeDown(dir, env);
    if (!opts.keep) fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
}

function resultPath(outDir, r) {
  const stamp = r.date.slice(0, 19).replace(/:/g, '-');
  return path.join(outDir, `${stamp}-${r.agent}-${r.scenario}.json`);
}

async function main(argv) {
  const opts = parseArgs(argv);
  const scenarios = loadScenarios(opts.scenario);
  fs.mkdirSync(opts.out, { recursive: true });
  const results = [];
  for (const s of scenarios) {
    process.stderr.write(`> ${opts.agent} / ${s.id} ...\n`);
    let r;
    try { r = await runScenario(s, opts); }
    catch (e) { process.stderr.write(`  failed to run: ${e.message}\n`); continue; }
    fs.writeFileSync(resultPath(opts.out, r), JSON.stringify(r, null, 2) + '\n');
    if (r.projectDir) process.stderr.write(`  project kept: ${r.projectDir}\n`);
    for (const c of r.checks) if (!c.pass) process.stderr.write(`  x ${c.name}: ${c.detail}\n`);
    results.push(r);
  }
  if (results.length) console.log('\n' + score.formatTable(results));
  process.exitCode = results.length && results.every((r) => r.pass) ? 0 : 1;
  return results;
}

module.exports = { parseArgs, loadScenarios, runScenario, resultPath, snapshot, readSpecText, simulatedUserPrompt, transcriptPrompt, scanStream, readFlowRuns, shellArgs, agentTestCommand, spectoflowCalls, goalReached, goalOf, main };

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(2); });
