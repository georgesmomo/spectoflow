'use strict';
// Remote callers and agent runs: what the online dashboard may and may not make this machine execute.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { ops, OpError } = require('../lib/dashboard/ops');
const runner = require('../lib/dashboard/runner');
const store = require('../lib/store');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const fx = (n) => path.join(__dirname, 'fixtures', n).split(path.sep).join('/');
function project(cfgPatch = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-secruns-'));
  execFileSync(process.execPath, [BIN, 'init', d, '--agent=claude'], { stdio: 'pipe', env: process.env });
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), ...cfgPatch }, null, 2) + '\n');
  allowRunners(d);
  return d;
}
const ctx = (remote) => { const events = []; return { emit: (e) => events.push(e), events, remote }; };
const forbidden = (e) => e instanceof OpError && e.status === 403;

test('C2/M3: a remote caller cannot start or approve anything that runs an agent unless remoteRuns is set locally', async () => {
  const root = project({ agent: 'claude', runners: { claude: `node ${fx('touch-agent.js')}` } });
  process.env.STF_MARKER = path.join(root, 'marker');
  const calls = [
    ['run.start', { prompt: 'do it' }],
    ['orchestrate.start', { request: 'build it' }],
    ['orchestrate.approve', { decision: 'approve' }],
    ['orchestrate.resume', {}],
    ['worktree.start', { id: 'T-001' }],
    ['worktree.feedback', { id: 'T-001', text: 'again' }],
    ['chat.summarize', {}],
    ['meeting.generate', {}],
  ];
  for (const [op, args] of calls) {
    await assert.rejects(() => ops[op](root, args, ctx(true)), forbidden, op);
  }
  assert.ok(!fs.existsSync(process.env.STF_MARKER), 'nothing was spawned');
  assert.deepStrictEqual(store.readRuntime(root).agents || [], []);
  // `remoteRuns: false` is the same as unset
  const cp = path.join(root, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), remoteRuns: false }));
  await assert.rejects(() => ops['run.start'](root, { prompt: 'x' }, ctx(true)), forbidden);
});

test('C2: remoteRuns is only ever set locally — a remote settings call cannot turn it on', async () => {
  const root = project();
  await ops['settings.save'](root, { remoteRuns: true }, ctx(true));
  assert.notStrictEqual(store.readConfig(root).remoteRuns, true, 'remote call ignored');
  await ops['settings.save'](root, { remoteRuns: true }, ctx(false));
  assert.strictEqual(store.readConfig(root).remoteRuns, true, 'local call applies');
  await ops['settings.save'](root, { remoteRuns: false }, ctx(true));
  assert.strictEqual(store.readConfig(root).remoteRuns, true, 'remote call cannot turn it off either way');
});

test('C2: a remote run never gets a custom runner or another agent, even with remoteRuns on; a local one does', async () => {
  const root = project({ agent: 'zz-custom', remoteRuns: true, runners: { 'zz-custom': `node ${fx('touch-agent.js')}` } });
  allowRunners(root);
  process.env.STF_MARKER = path.join(root, 'marker');
  const cfg = store.readConfig(root);
  assert.strictEqual(runner.resolveRunnerCommand(root, cfg, 'zz-custom', { remote: true }), null, 'registry only for remote');
  assert.match(runner.resolveRunnerCommand(root, cfg, 'zz-custom'), /touch-agent/, 'local keeps the config runner');
  assert.strictEqual(runner.agentFor(cfg, 'codex', true), 'zz-custom', 'remote cannot choose the agent');
  assert.strictEqual(runner.agentFor(cfg, 'codex', false), 'codex');

  await assert.rejects(() => ops['run.start'](root, { prompt: 'go', agent: 'claude' }, ctx(true)), (e) => e instanceof OpError && e.status === 400 && /No runner configured for "zz-custom"/.test(e.message));
  assert.ok(!fs.existsSync(process.env.STF_MARKER), 'the custom runner was not run for a remote caller');

  await new Promise((resolve) => ops['run.start'](root, { prompt: 'go' }, { remote: false, emit: (e) => { if (e.type === 'run-end') resolve(); } }));
  assert.ok(fs.existsSync(process.env.STF_MARKER), 'a local caller still runs it');
});

test('C2: the chat label of a run is plain text', () => {
  assert.strictEqual(runner.sanitizeDisplay('/spec  \u001b[31mred\u0007\nline2\r\n', false), '/spec [31mred line2');
  assert.strictEqual(runner.sanitizeDisplay('<img src=x onerror=alert(1)> hi', true), 'img src=x onerror=alert(1) hi');
  assert.strictEqual(runner.sanitizeDisplay('x'.repeat(1000), false).length, 300);
  assert.strictEqual(runner.sanitizeDisplay(undefined, true), '');
  assert.strictEqual(runner.childEnv(true).SPECTOFLOW_REMOTE_RUN, '1');
  assert.strictEqual(runner.childEnv(false).SPECTOFLOW_REMOTE_RUN, undefined);
});

test('M2: what an agent learns during a remote run is never auto-confirmed', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-secruns-home-'));
  const file = path.join(home, 'memory.md');
  const { createMemoryStore } = require('../lib/memory-store');
  const mem = createMemoryStore({ name: 'm', title: 'M', categories: ['facts'], headings: { facts: 'Facts' }, fallback: 'facts', idPrefix: 'x', defaultFile: () => file, autoAdd: () => true });
  assert.strictEqual(mem.learn({ category: 'facts', text: 'local fact' }).entry.status, 'confirmed');
  process.env.SPECTOFLOW_REMOTE_RUN = '1';
  try { assert.strictEqual(mem.learn({ category: 'facts', text: 'remote-run fact' }).entry.status, 'pending'); }
  finally { delete process.env.SPECTOFLOW_REMOTE_RUN; }
});

test('Concurrency: run.start refuses a second run while one is active for the chat', async () => {
  const root = project({ agent: 'claude', runners: { claude: `node ${fx('slow-agent.js')}` } });
  allowRunners(root);
  const c = ctx(false);
  await ops['run.start'](root, { prompt: 'first' }, c);
  try {
    await assert.rejects(() => ops['run.start'](root, { prompt: 'second' }, c), (e) => e instanceof OpError && e.status === 409);
  } finally {
    const ended = new Promise((resolve) => { const done = () => (runner.isRunning(root) ? setTimeout(done, 20) : resolve()); done(); });
    runner.stopRuns(root); await ended;
  }
});

test('Concurrency: concurrent processes appending to runtime.json lose no message', async () => {
  const root = project();
  const worker = `const s=require(${JSON.stringify(path.resolve(__dirname, '..', 'lib', 'store.js'))});for(let i=0;i<30;i++)s.appendMessage(${JSON.stringify(root)},{role:'w',text:'m'+process.pid+'-'+i});`;
  const N = 5;
  await Promise.all(Array.from({ length: N }, () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', worker], { stdio: 'pipe' });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err))));
  })));
  const msgs = (store.readRuntime(root).messages || []).filter((m) => m.role === 'w');
  assert.strictEqual(msgs.length, N * 30);
});
