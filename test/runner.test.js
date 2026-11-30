'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const store = require('../lib/store');
const { startRun } = require('../lib/dashboard/runner');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const FIXTURE = path.join(KIT, 'test', 'fixtures', 'chat-agent.js').split(path.sep).join('/');

function installWithStub() {
  const proj = tmpDir('stf-runner-');
  execFileSync('node', [BIN, 'init', proj], { stdio: 'pipe' });
  const cfgPath = path.join(proj, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.agent = 'claude';
  cfg.runners = { claude: `node ${FIXTURE}` };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(proj);
  return proj;
}
// Run one agent to completion, collecting emitted events.
function runOnce(proj, prompt) {
  return new Promise((resolve) => {
    const events = [];
    const emit = (e) => { events.push(e); if (e.type === 'run-end') resolve(events); };
    const r = startRun(proj, { prompt, agent: 'claude' }, emit);
    if (r.error) resolve([{ type: 'error', error: r.error }]);
  });
}
// Run one agent to completion with an optional display text for the chat bubble.
function runOnceWithDisplay(proj, prompt, display) {
  return new Promise((resolve) => {
    const events = [];
    const emit = (e) => { events.push(e); if (e.type === 'run-end') resolve(events); };
    const r = startRun(proj, { prompt, agent: 'claude', display }, emit);
    if (r.error) resolve([{ type: 'error', error: r.error }]);
  });
}

test('the user prompt is logged as a message before the agent runs', async () => {
  const proj = installWithStub();
  await runOnce(proj, 'add login');
  const msgs = store.readRuntime(proj).messages;
  assert.strictEqual(msgs[0].role, 'user');
  assert.strictEqual(msgs[0].text, 'add login');
});

test('a sentinel line becomes an identified structured message', async () => {
  const proj = installWithStub();
  await runOnce(proj, 'add login');
  const msgs = store.readRuntime(proj).messages;
  const dev = msgs.find((m) => m.role === 'developer');
  assert.ok(dev, 'developer message present');
  assert.strictEqual(dev.kind, 'status');
  assert.match(dev.text, /finished T-001/);
});

test('plain output lines stream as run-line, not as chat bubbles (the run keeps ONE agent-text message as the chat\'s memory)', async () => {
  const proj = installWithStub();
  const events = await runOnce(proj, 'add login');
  const raw = events.filter((e) => e.type === 'run-line').map((e) => e.chunk).join('');
  assert.match(raw, /reading project files/, 'plain line streamed raw');
  assert.match(raw, /all good/);
  const msgs = store.readRuntime(proj).messages;
  assert.ok(!msgs.some((m) => /reading project files/.test(m.text) && m.kind !== 'agent-text'), 'plain line not a chat message');
  const mem = msgs.filter((m) => m.kind === 'agent-text');
  assert.strictEqual(mem.length, 1, 'one agent-text message per run');
  assert.match(mem[0].text, /reading project files[\s\S]*all good/);
  assert.strictEqual(mem[0].runId, mem[0].run);
});

test('a finished status message is appended when the run ends', async () => {
  const proj = installWithStub();
  await runOnce(proj, 'add login');
  const msgs = store.readRuntime(proj).messages;
  const last = msgs[msgs.length - 1];
  assert.strictEqual(last.kind, 'status');
  assert.match(last.text, /finished \(exit 0\)/);
});

test('resolveRunnerCommand prefers an explicit config.json → runners entry over the registry default', () => {
  const { resolveRunnerCommand } = require('../lib/dashboard/runner');
  const cfg = { runners: { claude: 'node custom-claude.js' } };
  assert.strictEqual(resolveRunnerCommand('/irrelevant', cfg, 'claude'), 'node custom-claude.js');
});

test('resolveRunnerCommand falls back to the registry default for a known, headless, installed agent with no configured runner', () => {
  const { resolveRunnerCommand } = require('../lib/dashboard/runner');
  const proj = tmpDir('stf-resolve-');
  fs.mkdirSync(path.join(proj, '.opencode')); // dir signal → "installed" without touching real PATH
  const cfg = { runners: {} };
  assert.strictEqual(resolveRunnerCommand(proj, cfg, 'opencode'), 'opencode run --quiet');
});

test('resolveRunnerCommand returns null for a known agent that is not actually installed', () => {
  const { resolveRunnerCommand } = require('../lib/dashboard/runner');
  const proj = tmpDir('stf-resolve-');
  const cfg = { runners: {} };
  // Isolated PATH: the machine running this suite may genuinely have opencode installed for real,
  // which would make this test flaky if it fell through to the real process.env.PATH.
  const opts = { env: { PATH: tmpDir('stf-empty-') }, platform: 'linux' };
  assert.strictEqual(resolveRunnerCommand(proj, cfg, 'opencode', opts), null);
});

test('resolveRunnerCommand returns null for a non-headless agent (kimi) even if installed', () => {
  const { resolveRunnerCommand } = require('../lib/dashboard/runner');
  const proj = tmpDir('stf-resolve-');
  const cfg = { runners: {} };
  const bindir = tmpDir('stf-kimi-');
  fs.writeFileSync(path.join(bindir, 'kimi'), '');
  const opts = { env: { PATH: bindir }, platform: 'linux' };
  assert.strictEqual(resolveRunnerCommand(proj, cfg, 'kimi', opts), null, 'kimi has no runner regardless of install status');
});

test('display, when given, is what the user bubble shows (the agent still gets the full prompt)', async () => {
  const proj = installWithStub();
  await runOnceWithDisplay(proj, 'FULL EXPANDED INSTRUCTION', '/rapport_jour focus bugs');
  const msgs = store.readRuntime(proj).messages;
  assert.strictEqual(msgs[0].role, 'user');
  assert.strictEqual(msgs[0].text, '/rapport_jour focus bugs');
  assert.ok(!msgs.some((m) => m.role === 'user' && m.text === 'FULL EXPANDED INSTRUCTION'),
    'the long expanded prompt is never shown as the user bubble');
});

test('without display, the user bubble is the prompt (unchanged behavior)', async () => {
  const proj = installWithStub();
  await runOnceWithDisplay(proj, 'add login', undefined);
  assert.strictEqual(store.readRuntime(proj).messages[0].text, 'add login');
});

test('parseLearnLine reads category and msg; anything else is not a learn line', () => {
  const { parseLearnLine } = require('../lib/dashboard/runner');
  assert.deepStrictEqual(parseLearnLine('  ::spectoflow learn category=profile msg=Scrum master and dev  '), { category: 'profile', text: 'Scrum master and dev' });
  assert.deepStrictEqual(parseLearnLine('::spectoflow learn msg=no category=here'), { category: undefined, text: 'no category=here' }, 'category is only read before msg=');
  assert.strictEqual(parseLearnLine('::spectoflow learn category=profile msg=   '), null);
  assert.strictEqual(parseLearnLine('::spectoflow attention msg=x'), null);
});

test('a `::spectoflow learn` line lands in "To confirm" (whatever brain.autoAdd says), never in the chat log, never as raw output', async () => {
  const prevHome = process.env.SPECTOFLOW_HOME;
  process.env.SPECTOFLOW_HOME = tmpDir('stf-runner-brain-');
  try {
    const proj = installWithStub();
    const cfgPath = path.join(proj, '.spectoflow', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.runners = { claude: `node ${path.join(KIT, 'test', 'fixtures', 'learn-agent.js').split(path.sep).join('/')}` };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(proj);
    assert.strictEqual(require('../lib/brain').autoAdd(), true, 'autoAdd is on');
    const events = await runOnce(proj, 'go');
    const text = fs.readFileSync(path.join(process.env.SPECTOFLOW_HOME, 'brain.md'), 'utf8');
    assert.match(text, /## To confirm\n- \[avoid\] Never publish without asking <!-- id:\S+ by:agent/);
    const raw = events.filter((e) => e.type === 'run-line').map((e) => e.chunk).join('');
    assert.ok(!raw.includes('::spectoflow learn') && !raw.includes('Never publish'), 'not streamed raw');
    const log = JSON.stringify(store.readRuntime(proj).messages);
    assert.ok(!log.includes('Never publish') && !/second brain/i.test(log), 'the fact never reaches the chat log (it is part of project.read → the relay snapshot)');
    assert.ok(!JSON.stringify(events).includes('Never publish'), 'nor any emitted event (they are teed to the connector)');
  } finally {
    if (prevHome === undefined) delete process.env.SPECTOFLOW_HOME; else process.env.SPECTOFLOW_HOME = prevHome;
  }
});

test('a run started with learn:false (a remote caller) never writes into the second brain', async () => {
  const prevHome = process.env.SPECTOFLOW_HOME;
  process.env.SPECTOFLOW_HOME = tmpDir('stf-runner-brain-');
  try {
    const proj = installWithStub();
    const cfgPath = path.join(proj, '.spectoflow', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.runners = { claude: `node ${path.join(KIT, 'test', 'fixtures', 'learn-agent.js').split(path.sep).join('/')}` };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(proj);
    const events = await new Promise((resolve) => {
      const ev = []; startRun(proj, { prompt: 'go', agent: 'claude', learn: false }, (e) => { ev.push(e); if (e.type === 'run-end') resolve(ev); });
    });
    assert.ok(!fs.existsSync(path.join(process.env.SPECTOFLOW_HOME, 'brain.md')), 'nothing written');
    assert.ok(!JSON.stringify(events).includes('Never publish'), 'and the line is still not echoed');
  } finally {
    if (prevHome === undefined) delete process.env.SPECTOFLOW_HOME; else process.env.SPECTOFLOW_HOME = prevHome;
  }
});

test('a stuck run can be stopped: its process is killed, the run ends as "stopped"', async () => {
  const { stopRuns } = require('../lib/dashboard/runner');
  const proj = installWithStub();
  const cfgPath = path.join(proj, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.runners = { claude: `node ${path.join(KIT, 'test', 'fixtures', 'slow-agent.js').split(path.sep).join('/')}` };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(proj);
  const events = [];
  const ended = new Promise((resolve) => startRun(proj, { prompt: 'go', agent: 'claude' }, (e) => { events.push(e); if (e.type === 'run-end') resolve(e); }));
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(stopRuns(proj), 1);
  const end = await ended;
  assert.strictEqual(end.type, 'run-end');
  const rt = store.readRuntime(proj);
  assert.strictEqual(rt.agents[rt.agents.length - 1].status, 'stopped');
  assert.strictEqual(rt.messages[rt.messages.length - 1].text, 'stopped');
  assert.strictEqual(stopRuns(proj), 0, 'nothing left to stop');
});

test('at boot, runs still recorded as running after a crash become "interrupted"', () => {
  const { reconcileRunsOnBoot } = require('../lib/dashboard/runner');
  const proj = installWithStub();
  const rt = store.readRuntime(proj);
  rt.agents = [{ id: 'r1', status: 'running' }, { id: 'r2', status: 'done' }];
  store.writeRuntime(proj, rt);
  assert.strictEqual(reconcileRunsOnBoot(proj), 1);
  const after = store.readRuntime(proj).agents;
  assert.deepStrictEqual(after.map((a) => a.status), ['interrupted', 'done']);
  assert.ok(after[0].endedAt);
  assert.strictEqual(reconcileRunsOnBoot(proj), 0);
});

// ---- usage capture (agent output formats) ----
const STREAM = path.join(KIT, 'test', 'fixtures', 'stream-agent.js').split(path.sep).join('/');
function withRunnerConfig(patch) {
  const proj = installWithStub();
  const cfgPath = path.join(proj, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  Object.assign(cfg, patch);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(proj);
  return proj;
}

test('a stream-json agent: text keeps flowing through the sentinel pipeline, usage lands on the run, the event and the totals', async () => {
  const proj = withRunnerConfig({ runners: { claude: `node ${STREAM}` }, runnerOutput: { claude: 'claude-stream-json' } });
  const events = await runOnce(proj, 'go');
  const raw = events.filter((e) => e.type === 'run-line').map((e) => e.chunk).join('');
  assert.match(raw, /all good from the stream/);
  assert.match(raw, /a stray plain line/, 'a non-JSON line still goes through as text');
  assert.ok(!/"type":"assistant"/.test(raw), 'the NDJSON itself never reaches the chat');
  const rt = store.readRuntime(proj);
  assert.ok(rt.messages.some((m) => m.role === 'developer' && /finished T-001/.test(m.text)), 'sentinel parsed');
  const end = events.find((e) => e.type === 'run-end');
  const expected = { inputTokens: 10, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 400, costUsd: 0.05, durationMs: 1234, numTurns: 2, sessionId: 'sess-123', model: null };
  assert.deepStrictEqual(end.usage, expected);
  assert.deepStrictEqual(rt.agents[0].usage, expected);
  assert.strictEqual(rt.usage.byAgent.claude.runs, 1);
  assert.strictEqual(rt.usage.byAgent.claude.outputTokens, 20);
  assert.strictEqual(rt.usage.byAgent.claude.costUsd, 0.05);
  assert.strictEqual(Object.keys(rt.usage.byDay).length, 1);
});

test('a custom runner keeps plain text unless the project sets runnerOutput: nothing is parsed, no usage', async () => {
  const proj = withRunnerConfig({ runners: { claude: `node ${STREAM}` } });
  const events = await runOnce(proj, 'go');
  const raw = events.filter((e) => e.type === 'run-line').map((e) => e.chunk).join('');
  assert.match(raw, /"type":"result"/, 'the NDJSON is shown as the plain text it is');
  assert.strictEqual(events.find((e) => e.type === 'run-end').usage, undefined);
  const usage = store.readRuntime(proj).usage;
  assert.ok(!usage || (!usage.byAgent && !usage.byDay), 'no totals are made up');
  assert.deepStrictEqual(usage && usage.unreported, { claude: 1 }, 'a finished run without usage is counted as not reported');
});

test('resolveRunnerOutput: registry default → its format, explicit setting wins, custom command → text', () => {
  const { resolveRunnerOutput, resolveRunnerCommand } = require('../lib/dashboard/runner');
  const adapters = require('../lib/adapters');
  const agent = (id) => adapters.knownAgents().find((a) => a.id === id);
  assert.strictEqual(agent('claude').output, 'claude-stream-json');
  assert.match(agent('claude').runner, /--output-format stream-json --verbose/);
  assert.strictEqual(agent('codex').output, 'codex-jsonl');
  assert.strictEqual(agent('gemini').output, 'text');
  assert.strictEqual(resolveRunnerOutput({}, 'claude', agent('claude').runner), 'claude-stream-json');
  assert.strictEqual(resolveRunnerOutput({}, 'claude', 'claude -p --model x'), 'text');
  assert.strictEqual(resolveRunnerOutput({ runnerOutput: { claude: 'codex-jsonl' } }, 'claude', 'my-wrapper'), 'codex-jsonl');
  assert.strictEqual(resolveRunnerOutput({ runnerOutput: { claude: 'bogus' } }, 'claude', 'my-wrapper'), 'text');
  // A project still holding an earlier default runs the current default, trusted like it.
  assert.strictEqual(resolveRunnerCommand('/nowhere', { runners: { claude: 'claude -p --permission-mode acceptEdits' } }, 'claude'), agent('claude').runner);
  assert.strictEqual(resolveRunnerCommand('/nowhere', { runners: { codex: 'codex exec' } }, 'codex'), 'codex exec --json');
  assert.strictEqual(resolveRunnerCommand('/nowhere', { runners: { claude: 'claude -p --model x' } }, 'claude'), 'claude -p --model x');
  const trust = require('../lib/runner-trust');
  assert.ok(trust.isDefault('claude', 'claude -p --permission-mode acceptEdits'), 'an earlier default is not "custom"');
});
