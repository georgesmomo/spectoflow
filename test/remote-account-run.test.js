'use strict';
// The hub side of agent accounts (D85): a run started from the online dashboard on an API-key account gets the key in ITS
// environment only — never process.env, never a file, never a log or an event — and only when the owner turned remote runs on.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const orch = require('../lib/dashboard/orchestrator');
const { isRunning, childEnv } = require('../lib/dashboard/runner');
const { ops, OpError } = require('../lib/dashboard/ops');
const accounts = require('../lib/agent-accounts');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const FAKE = path.resolve(__dirname, 'fixtures', 'fake-claude.js');
const SECRET = 'sk-ant-api03-FAKE-hub-test-key-0123456789abcdef';
const API = { id: 'acc1', kind: 'api_key', agent: 'claude', secret: SECRET };
const SUB = { id: 'acc2', kind: 'subscription', agent: 'claude' };
const USER = { userId: 'user_1' };

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-acct-base-'));
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return BASE;
}
function project({ remoteRuns = true, workflow, cfg = {} } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-acct-'));
  fs.cpSync(base(), d, { recursive: true });
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode: 'autopilot', agent: 'claude', ...(remoteRuns ? { remoteRuns: true } : {}), ...cfg }, null, 2));
  allowRunners(d);
  return d;
}
// A `claude` on PATH that is the fixture, logging the credentials it was started with.
async function withFakeClaude(fn) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-acct-bin-'));
  const argvLog = path.join(bin, 'argv.jsonl'), envLog = path.join(bin, 'env.jsonl');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node\nrequire(${JSON.stringify(FAKE)});\n`);
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const keys = ['PATH', 'STF_FAKE', 'STF_ARGV_LOG', 'STF_ENV_LOG', 'ANTHROPIC_API_KEY'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { PATH: bin + path.delimiter + prev.PATH, STF_FAKE: 'plain', STF_ARGV_LOG: argvLog, STF_ENV_LOG: envLog });
  delete process.env.ANTHROPIC_API_KEY;
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  try { return await fn({ envs: () => lines(envLog).map((l) => l.env), invocations: () => lines(argvLog).length }); }
  finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const waitFor = async (fn, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const remote = (extra) => { const events = []; return { emit: (e) => events.push(e), events, remote: true, ...extra }; };
const idle = (root) => !isRunning(root, 'chat');
// Every file under `dir` that contains `needle`.
function filesContaining(dir, needle) {
  const hits = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (e.isFile() && fs.readFileSync(p).includes(needle)) hits.push(p);
    }
  })(dir);
  return hits;
}

test('an API-key account reaches the agent through its environment only: not process.env, not a file, not an event, not the run record', () => withFakeClaude(async ({ envs }) => {
  const root = project();
  const ctx = remote({ actor: USER, account: API });
  const r = await ops['run.start'](root, { prompt: 'build it' }, ctx);
  assert.ok(r.runId);
  const rt = await waitFor(() => { const x = store.readRuntime(root); return idle(root) && x.agents.length === 1 && x.agents[0].status === 'done' ? x : null; }, 'the run');

  // 1. the agent process got the key, under the variable Claude Code documents.
  assert.strictEqual(envs().length, 1);
  assert.strictEqual(envs()[0].ANTHROPIC_API_KEY, SECRET);
  assert.strictEqual(envs()[0].SPECTOFLOW_REMOTE_RUN, '1');
  // 2. nothing in THIS process changed.
  assert.strictEqual(process.env.ANTHROPIC_API_KEY, undefined, 'process.env never carries it');
  // 3. the run records who and which account — not the key.
  assert.deepStrictEqual(rt.agents[0].startedBy, { userId: 'user_1', via: 'online' });
  assert.deepStrictEqual(rt.agents[0].account, { id: 'acc1', kind: 'api_key', agent: 'claude' });
  // 4. nowhere on disk (the project, runtime.json, the chat log, the hub's own home) and in no event.
  assert.deepStrictEqual(filesContaining(root, SECRET), []);
  assert.deepStrictEqual(filesContaining(process.env.SPECTOFLOW_HOME, SECRET), []);
  assert.ok(!JSON.stringify(ctx.events).includes(SECRET), 'no event carried the key');
  assert.ok(ctx.events.some((e) => e.type === 'run-start' && e.run.startedBy.userId === 'user_1'), 'the run-start event says who');
  // 5. a later run with no account starts clean: the key did not stick to anything.
  const ctx2 = remote({ actor: USER });
  await ops['run.start'](root, { prompt: 'again' }, ctx2);
  await waitFor(() => idle(root) && store.readRuntime(root).agents.length === 2 && store.readRuntime(root).agents[1].status === 'done', 'the second run');
  assert.strictEqual(envs()[1].ANTHROPIC_API_KEY, null);
  assert.strictEqual(store.readRuntime(root).agents[1].account, undefined);
}));

test('a subscription account adds nothing to the environment: the CLI on the machine uses whatever it is signed into', () => withFakeClaude(async ({ envs }) => {
  const root = project();
  process.env.ANTHROPIC_API_KEY = 'the-machines-own-value'; // restored by withFakeClaude
  await ops['run.start'](root, { prompt: 'go' }, remote({ actor: USER, account: SUB }));
  const rt = await waitFor(() => { const x = store.readRuntime(root); return idle(root) && x.agents[0] && x.agents[0].status === 'done' ? x : null; }, 'the run');
  assert.strictEqual(envs()[0].ANTHROPIC_API_KEY, 'the-machines-own-value', 'untouched, not replaced and not removed');
  assert.deepStrictEqual(rt.agents[0].account, { id: 'acc2', kind: 'subscription', agent: 'claude' });
  assert.deepStrictEqual(rt.agents[0].startedBy, { userId: 'user_1', via: 'online' });
}));

test('remote runs stay off unless the owner turned them on locally: no process starts, no key is read', () => withFakeClaude(async ({ envs, invocations }) => {
  const root = project({ remoteRuns: false });
  const calls = [
    ['run.start', { prompt: 'x' }], ['orchestrate.start', { request: 'x' }], ['orchestrate.resume', {}],
    ['worktree.start', { id: 'T-001' }], ['worktree.feedback', { id: 'T-001', text: 'again' }], ['chat.summarize', {}],
  ];
  for (const [op, args] of calls) {
    await assert.rejects(() => ops[op](root, args, remote({ actor: USER, account: API })), (e) => e instanceof OpError && e.status === 403 && /turned off/.test(e.message), op);
  }
  assert.strictEqual(invocations(), 0);
  assert.deepStrictEqual(store.readRuntime(root).agents || [], []);
}));

test('a local caller never gets an injected key, whatever the context says', () => withFakeClaude(async ({ envs }) => {
  const root = project({ remoteRuns: false });
  await ops['run.start'](root, { prompt: 'local' }, { emit() {}, remote: false, actor: USER, account: API });
  await waitFor(() => { const x = store.readRuntime(root); return idle(root) && x.agents[0] && x.agents[0].status === 'done'; }, 'the run');
  assert.strictEqual(envs()[0].ANTHROPIC_API_KEY, null);
  assert.strictEqual(envs()[0].SPECTOFLOW_REMOTE_RUN, null);
  const run = store.readRuntime(root).agents[0];
  assert.strictEqual(run.account, undefined);
  assert.strictEqual(run.startedBy, undefined);
  assert.strictEqual(childEnv(false, API).ANTHROPIC_API_KEY, undefined, 'childEnv itself only injects for a remote run');
}));

test('an account for another agent than the one the project runs is refused before anything starts', () => withFakeClaude(async ({ invocations }) => {
  const root = project(); // claude
  await assert.rejects(() => ops['run.start'](root, { prompt: 'x' }, remote({ account: { id: 'c1', kind: 'api_key', agent: 'codex', secret: SECRET } })), (e) => e.status === 409 && /codex account, but the project runs claude/.test(e.message));
  await assert.rejects(() => ops['orchestrate.start'](root, { request: 'x' }, remote({ account: { id: 'c1', kind: 'subscription', agent: 'codex' } })), (e) => e.status === 409);
  assert.strictEqual(invocations(), 0);
}));

test('an orchestration carries the actor and account to every step it runs', () => withFakeClaude(async ({ envs }) => {
  const root = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n- [x] Develop {cap:implementation skill:implement}\n' });
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true }); fs.writeFileSync(path.join(root, 'specs', 'app.md'), '# App\n');
  const ctx = remote({ actor: USER, account: API });
  await ops['orchestrate.start'](root, { request: 'build an app' }, ctx);
  const rt = await waitFor(() => { const x = store.readRuntime(root); return x.orchestration && x.orchestration.status === 'done' && !idle(root) === false ? x : null; }, 'the orchestration');
  assert.strictEqual(envs().length, 2, 'two steps, two agent processes');
  assert.ok(envs().every((e) => e.ANTHROPIC_API_KEY === SECRET));
  assert.ok(rt.agents.every((a) => a.startedBy.userId === 'user_1' && a.account.id === 'acc1'));
  assert.deepStrictEqual(filesContaining(root, SECRET), []);
  assert.ok(!JSON.stringify(ctx.events).includes(SECRET));
}));

test('the summary run takes the key too', () => withFakeClaude(async ({ envs }) => {
  const root = project();
  store.appendMessage(root, { role: 'user', kind: 'message', text: 'something to summarize' });
  await ops['chat.summarize'](root, {}, remote({ actor: USER, account: API }));
  await waitFor(() => envs().length === 1, 'the summary run');
  assert.strictEqual(envs()[0].ANTHROPIC_API_KEY, SECRET);
  assert.strictEqual(process.env.ANTHROPIC_API_KEY, undefined);
  await waitFor(() => idle(root), 'the summary to end');
  assert.deepStrictEqual(filesContaining(root, SECRET), []);
}));

test('work on a task in isolation records who started it and gets the key, in its own worktree', () => withFakeClaude(async ({ envs }) => {
  const { execFileSync } = require('node:child_process');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stf-acct-wt-')));
  fs.mkdirSync(path.join(top, '.spectoflow'), { recursive: true }); fs.mkdirSync(path.join(top, 'plans'));
  fs.writeFileSync(path.join(top, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', remoteRuns: true }) + '\n');
  fs.writeFileSync(path.join(top, '.gitignore'), '.spectoflow/runtime.json\n');
  fs.writeFileSync(path.join(top, 'plans', 'plan.md'), '# Plan\n\n## Build\n- [ ] T-001 Add the feature\n');
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'dev@example.com'); git(top, 'config', 'user.name', 'Dev');
  git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'init');
  await ops['worktree.start'](top, { id: 'T-001' }, remote({ actor: USER, account: API }));
  const rt = await waitFor(() => { const x = store.readRuntime(top); return x.agents && x.agents[0] && x.agents[0].status !== 'running' && !isRunning(top, 'task:T-001') ? x : null; }, 'the isolated run');
  assert.strictEqual(envs()[0].ANTHROPIC_API_KEY, SECRET);
  assert.strictEqual(rt.agents[0].task, 'T-001');
  assert.deepStrictEqual(rt.agents[0].startedBy, { userId: 'user_1', via: 'online' });
  assert.deepStrictEqual(rt.agents[0].account, { id: 'acc1', kind: 'api_key', agent: 'claude' });
  assert.deepStrictEqual(filesContaining(top, SECRET), []);
}));

// ---- the wire format ----

test('fromOpFrame: a well-formed actor and account pass; a malformed account is refused, never ignored', () => {
  assert.deepStrictEqual(accounts.fromOpFrame({ actor: USER, account: API }), { actor: USER, account: API });
  assert.deepStrictEqual(accounts.fromOpFrame({ actor: USER, account: SUB }), { actor: USER, account: SUB });
  assert.deepStrictEqual(accounts.fromOpFrame(undefined), { actor: undefined, account: undefined });
  assert.deepStrictEqual(accounts.fromOpFrame({ account: null }), { actor: undefined, account: undefined });
  assert.strictEqual(accounts.fromOpFrame({ actor: { userId: 'has space' } }).actor, undefined, 'a malformed actor is dropped');
  assert.strictEqual(accounts.fromOpFrame({ actor: { userId: 42 } }).actor, undefined);
  const refused = (account) => assert.throws(() => accounts.fromOpFrame({ account }), (e) => e.status === 400, JSON.stringify(account));
  refused({ id: 'a', kind: 'api_key', agent: 'claude' });                                      // a key account with no key
  refused({ id: 'a', kind: 'api_key', agent: 'claude', secret: 'short' });
  refused({ id: 'a', kind: 'api_key', agent: 'claude', secret: 'has a space 0123456789abc' });
  refused({ id: 'a', kind: 'subscription', agent: 'claude', secret: SECRET });                 // a subscription never carries a key
  refused({ id: 'a', kind: 'api_key', agent: 'goose', secret: SECRET });                        // no documented variable for that agent
  refused({ id: 'a', kind: 'api_key', agent: 'nope', secret: SECRET });
  refused({ id: 'a b', kind: 'subscription', agent: 'claude' });
  refused({ id: 'a', kind: 'password', agent: 'claude' });
  refused('acc1');
  refused({});
});

test('the connector hands an op frame\'s actor and account to execOp', async () => {
  const { createConnector } = require('../lib/dashboard/connector');
  const seen = [];
  const c = createConnector({ url: 'http://x', token: 't', machineName: 'm', listPublished: () => [], readSnapshot: async () => null, execOp: async (...a) => { seen.push(a); return { ok: true }; } });
  // handleDownward is internal: drive it through a fake transport by patching the global WebSocket the connector opens.
  const sent = [];
  const realWS = global.WebSocket;
  let handlers = {};
  global.WebSocket = class { constructor() { this.readyState = 1; setImmediate(() => handlers.open && handlers.open()); } addEventListener(n, f) { handlers[n] = f; } send(s) { sent.push(JSON.parse(s)); } close() {} };
  try {
    c.start();
    await new Promise((r) => setTimeout(r, 30));
    handlers.message({ data: JSON.stringify({ type: 'auth-ok', machineId: 'm1' }) });
    handlers.message({ data: JSON.stringify({ type: 'op', reqId: 'r1', p: 'aaaaaa', op: 'run.start', args: { prompt: 'x' }, actor: USER, account: API }) });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(seen[0], ['aaaaaa', 'run.start', { prompt: 'x' }, { actor: USER, account: API }]);
    assert.deepStrictEqual(sent.find((f) => f.type === 'reply'), { type: 'reply', reqId: 'r1', result: { ok: true } }, 'the reply carries no account');
  } finally { c.stop(); global.WebSocket = realWS; }
});
