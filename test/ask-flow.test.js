'use strict';
// A structured question end to end, with a fake `claude` that speaks stream-json: the chat run that ends on it, the card's
// answer (ops 'ask.answer'), the session that is resumed (`claude -p --resume <id>`), the decision ledger, the cost of a
// resumed run counted once — and the same through a workflow step, plus the fallbacks (a custom runner, a plain question).
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const askLib = require('../lib/ask');
const askLedger = require('../lib/ask-ledger');
const ledger = require('../lib/ledger');
const orch = require('../lib/dashboard/orchestrator');
const { isRunning } = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const FAKE = path.resolve(__dirname, 'fixtures', 'fake-claude.js');

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-ask-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return BASE;
}
function project({ workflow, cfg = {}, mode = 'autopilot' } = {}) {
  const d = tmpDir('stf-ask-');
  fs.cpSync(base(), d, { recursive: true });
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  fs.writeFileSync(cp, JSON.stringify({ ...c, mode, agent: 'claude', ...cfg }, null, 2));
  allowRunners(d);
  return d;
}
// A `claude` on PATH that is the fixture, recording its invocations.
async function withFakeClaude(fake, fn) {
  const bin = tmpDir('stf-ask-bin-');
  const log = path.join(bin, 'argv.jsonl');
  const shim = path.join(bin, 'claude');
  fs.writeFileSync(shim, `#!/usr/bin/env node\nrequire(${JSON.stringify(FAKE)});\n`);
  fs.chmodSync(shim, 0o755);
  const prev = { PATH: process.env.PATH, STF_FAKE: process.env.STF_FAKE, STF_ARGV_LOG: process.env.STF_ARGV_LOG };
  process.env.PATH = bin + path.delimiter + prev.PATH; process.env.STF_FAKE = fake; process.env.STF_ARGV_LOG = log;
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).argv) : []);
  try { return await fn(calls); }
  finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const waitFor = async (fn, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const ctx = (extra) => ({ emit() {}, remote: false, ...extra });
const idle = (root) => !isRunning(root, 'chat');

test('chat: a run that ends on a structured question leaves a card and its session; the answer resumes THAT session, is recorded in the ledger, and the resumed run is billed once', () => withFakeClaude('ask', async (calls) => {
  const root = project();
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true }); fs.writeFileSync(path.join(root, 'specs', 'budget.md'), '# Budget app\n');
  await ops['run.start'](root, { prompt: 'I want a budget app' }, ctx());
  const rt = await waitFor(() => { const r = store.readRuntime(root); return idle(root) && r.ask ? r : null; }, 'the question');

  assert.strictEqual(rt.ask.id, 'db');
  assert.deepStrictEqual(rt.ask.options.map((o) => o.label), ['Postgres', 'SQLite'], 'recommended first');
  assert.strictEqual(rt.ask.source, 'chat'); assert.strictEqual(rt.ask.agent, 'claude'); assert.strictEqual(rt.ask.request, 'I want a budget app');
  assert.strictEqual(rt.sessions.chat.id, 'fake-session-0001');
  assert.strictEqual(rt.sessions.chat.agent, 'claude');
  assert.strictEqual(rt.sessions.chat.costUsd, 0.01);
  const q = rt.messages.find((m) => m.kind === 'question');
  assert.strictEqual(q.text, 'Which database should it use?'); assert.strictEqual(q.ask.id, 'db');
  const first = calls()[0];
  assert.ok(!first.includes('--resume'), 'a fresh run');
  assert.match(first.at(-1), /^I want a budget app\n\nAsking the user:/, 'the agent is told how to ask; the chat shows only the user\'s words');
  assert.strictEqual(rt.messages.find((m) => m.role === 'user').text, 'I want a budget app');
  assert.strictEqual(rt.agents[0].model, 'fake-model-1');
  assert.strictEqual(rt.agents[0].sessionId, 'fake-session-0001');

  await assert.rejects(ops['ask.answer'](root, { id: 'db', selected: ['o9'] }, ctx()), (e) => e.status === 400 && /Unknown option/.test(e.message));
  await assert.rejects(ops['ask.answer'](root, { id: 'something-else', selected: ['o1'] }, ctx()), (e) => e.status === 409);
  assert.ok(store.readRuntime(root).ask, 'a refused answer leaves the question waiting');

  const r = await ops['ask.answer'](root, { id: 'db', selected: ['o1'] }, ctx()); // o1 = the agent's first option, SQLite (Postgres, o2, was the recommended one)
  assert.strictEqual(r.answer, 'SQLite');
  assert.deepStrictEqual(r.ledger, { id: 'D-001', spec: 'specs/budget.md' });
  assert.match(fs.readFileSync(path.join(root, 'specs', 'budget.md'), 'utf8'), /^## Decisions\n\n- D-001 Database: SQLite \(source: user, \d{4}-\d{2}-\d{2}\)\n$/m);

  const rt2 = await waitFor(() => { const x = store.readRuntime(root); return idle(root) && x.agents.length === 2 && x.agents[1].status === 'done' ? x : null; }, 'the resumed run');
  assert.ok(!rt2.ask, 'the card is gone');
  const second = calls()[1];
  const at = second.indexOf('--resume');
  assert.ok(at > 0 && second[at + 1] === 'fake-session-0001', `resumed the same session: ${second.join(' ')}`);
  assert.ok(second.indexOf('--permission-mode') < at, 'the permission arguments stay before the resume');
  assert.match(second.at(-1), /^The user answered your question\.\nQuestion: Which database should it use\?\nAnswer: SQLite\nCarry on\.$/);
  assert.ok(!/Asking the user/.test(second.at(-1)), 'a resumed session was already told');
  assert.strictEqual(rt2.agents[1].resumed, true);
  assert.strictEqual(rt2.messages.filter((m) => m.role === 'user').at(-1).text, 'SQLite');
  // The fake reports the session's cumulative cost (0.01, then 0.03): the second run's own cost is 0.02, the project's total 0.03.
  assert.ok(Math.abs(rt2.agents[1].usage.costUsd - 0.02) < 1e-9, `own cost ${rt2.agents[1].usage.costUsd}`);
  assert.ok(Math.abs(rt2.usage.byAgent.claude.costUsd - 0.03) < 1e-9, `total ${rt2.usage.byAgent.claude.costUsd}`);
  assert.strictEqual(rt2.usage.byModel['fake-model-1'].runs, 2);
  assert.strictEqual(rt2.sessions.chat.id, 'fake-session-0001');
  assert.ok(Math.abs(rt2.sessions.chat.costUsd - 0.03) < 1e-9, 'the cumulative total is kept for the next resume');

  // A message typed afterwards also continues the conversation.
  await ops['run.start'](root, { prompt: 'and add a CSV export' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).agents.length === 3, 'the third run');
  const third = calls()[2];
  assert.strictEqual(third[third.indexOf('--resume') + 1], 'fake-session-0001');
  // the message, then the one-line reminder of how to ask (D93): the full note was in the first prompt of a chat that may last days
  assert.strictEqual(third.at(-1), `and add a CSV export\n\n${require('../lib/ask').ASK_REMINDER}`);
}));

test('chat: typing on instead of answering drops the card; Clear forgets the card and the session', () => withFakeClaude('ask', async (calls) => {
  const root = project();
  await ops['run.start'](root, { prompt: 'a todo app' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).ask, 'the question');
  await ops['run.start'](root, { prompt: 'actually, never mind the database' }, ctx());
  assert.ok(!store.readRuntime(root).ask, 'superseded');
  await waitFor(() => idle(root) && calls().length === 2, 'the run');
  assert.ok(calls()[1].includes('--resume'), 'the typed message continues the session');
  await ops['chat.clear'](root, {}, ctx());
  const rt = store.readRuntime(root);
  assert.ok(!rt.ask && !(rt.sessions && rt.sessions.chat), 'a new conversation');
  await ops['run.start'](root, { prompt: 'again' }, ctx());
  await waitFor(() => idle(root) && calls().length === 3, 'the run');
  assert.ok(!calls()[2].includes('--resume'));
}));

test('chat: when the conversation goes on with an agent that has no session to keep, the old session is dropped, not left to be resumed later', () => withFakeClaude('ask', async () => {
  const root = project();
  await ops['run.start'](root, { prompt: 'a todo app' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).sessions && store.readRuntime(root).sessions.chat, 'the session');
  // the project's agent becomes a plain-text one (no stream, no session id)
  const cp = path.join(root, '.spectoflow', 'config.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  fs.writeFileSync(cp, JSON.stringify({ ...c, runners: { claude: `node ${path.resolve(__dirname, 'fixtures', 'chat-agent.js').split(path.sep).join('/')}` } }, null, 2));
  allowRunners(root);
  await ops['run.start'](root, { prompt: 'and now?' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).agents.length === 2 && store.readRuntime(root).agents[1].status !== 'running', 'the plain run');
  const rt = store.readRuntime(root);
  assert.ok(!(rt.sessions && rt.sessions.chat), 'no stale session left behind');
}));

test('chat: an agent started by a custom command cannot be resumed — the answer starts a fresh run with a compact hand-off', () => withFakeClaude('ask', async (calls) => {
  const root = project({ cfg: { runners: { claude: `node ${FAKE.split(path.sep).join('/')}` }, runnerOutput: { claude: 'claude-stream-json' } } });
  await ops['run.start'](root, { prompt: 'I want a budget app' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).ask, 'the question');
  assert.ok(store.readRuntime(root).sessions.chat.id, 'the id is known…');
  await ops['ask.answer'](root, { id: 'db', other: 'MariaDB, it is already on the server' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).agents.length === 2, 'the second run');
  const second = calls()[1];
  assert.ok(!second.includes('--resume'), '…but a custom command is never given resume arguments');
  assert.match(second.at(-1), /^Earlier request: I want a budget app\nYou asked the user: Which database should it use\?\nThe user answered: MariaDB, it is already on the server\nCarry on from there\.\n\nAsking the user:/);
}));

test('ask.answer: a remote caller needs the run rights, like starting a run; "you decide" asks nothing of the ledger', () => withFakeClaude('ask', async () => {
  const root = project();
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true }); fs.writeFileSync(path.join(root, 'specs', 's.md'), '# S\n');
  await ops['run.start'](root, { prompt: 'x' }, ctx());
  await waitFor(() => idle(root) && store.readRuntime(root).ask, 'the question');
  await assert.rejects(ops['ask.answer'](root, { id: 'db', selected: ['o1'] }, ctx({ remote: true })), (e) => e.status === 403);
  const r = await ops['ask.answer'](root, { id: 'db', decide: true }, ctx());
  assert.match(r.answer, /You decide/);
  assert.deepStrictEqual(r.ledger, { skipped: 'decided' });
  assert.strictEqual(fs.readFileSync(path.join(root, 'specs', 's.md'), 'utf8'), '# S\n', 'the agent records its own assumption');
  await waitFor(() => idle(root), 'the run');
}));

test('workflow step: a question waits for the user; the answer resumes the step\'s own session with a compact prompt, and the next step starts fresh', () => withFakeClaude('ask', async (calls) => {
  const root = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n- [x] Develop {cap:implementation skill:implement}\n' });
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true }); fs.writeFileSync(path.join(root, 'specs', 'app.md'), '# App\n');
  const events = [];
  const done = orch.runOrchestration({ root, request: 'build a budget app', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: orch.defaultConfirm }, (e) => events.push(e));
  const o = await waitFor(() => { const x = store.readRuntime(root).orchestration; return x && x.status === 'awaiting_answer' && orch.pendingInfo(root) ? x : null; }, 'the question');
  assert.strictEqual(o.ask.id, 'db');
  assert.strictEqual(o.question, 'Which database should it use?');
  assert.strictEqual(o.questionStep, 'Spec');
  assert.ok(!store.readRuntime(root).ask, 'a step\'s question belongs to the orchestrator, not to the chat');
  assert.strictEqual(orch.pendingInfo(root).ask.id, 'db');
  const state0 = flow.load(root, o.runId);
  assert.strictEqual(state0.nodes.spec.session.id, 'fake-session-0001', 'the session is kept on the step');
  assert.strictEqual(state0.nodes.spec.ask.id, 'db');

  await assert.rejects(ops['ask.answer'](root, { id: 'db', selected: ['zz'] }, ctx()), (e) => e.status === 400);
  const r = await ops['ask.answer'](root, { id: 'db', selected: ['o1'] }, ctx());
  assert.deepStrictEqual(r.ledger, { id: 'D-001', spec: 'specs/app.md' });
  const end = await done;
  assert.strictEqual(end.status, 'done', JSON.stringify(end.steps));

  const c = calls();
  assert.strictEqual(c.length, 3, 'Spec, Spec again (answered), Develop');
  const resumed = c[1];
  assert.strictEqual(resumed[resumed.indexOf('--resume') + 1], 'fake-session-0001');
  assert.match(resumed.at(-1), /^The user answered your question\.\nQuestion: Which database should it use\?\nAnswer: SQLite\nCarry on with the step "Spec" for the request: build a budget app/);
  assert.ok(!/Already done in this run/.test(resumed.at(-1)), 'the session already holds the brief');
  assert.ok(!c[2].includes('--resume'), 'another step is another conversation');
  assert.match(c[2].at(-1), /Already done in this run[\s\S]*Spec: Continued the session with: SQLite/, 'and it gets the brief of the steps before');

  const state = flow.load(root, o.runId);
  assert.strictEqual(state.nodes.spec.runs.length, 2);
  assert.strictEqual(state.nodes.spec.runs[1].resumed, true);
  assert.strictEqual(state.nodes.spec.runs[0].model, 'fake-model-1');
  assert.strictEqual(state.nodes.spec.usage.runs, 2);
  assert.ok(Math.abs(state.nodes.spec.usage.costUsd - 0.03) < 1e-9, `the step cost ${state.nodes.spec.usage.costUsd}: 0.01 + 0.02, not 0.01 + 0.03`);
  assert.strictEqual(state.nodes.develop.usage.runs, 1);
  assert.deepStrictEqual(state.nodes.spec.answers, [{ question: 'Which database should it use?', answer: 'SQLite' }]);
  const rt = store.readRuntime(root);
  assert.strictEqual(rt.usage.byStep.Spec.runs, 2); assert.strictEqual(rt.usage.byStep.Develop.runs, 1);
  assert.ok(rt.agents.every((a) => a.flow && a.flow.runId === o.runId), 'each run knows its step');
  assert.deepStrictEqual(rt.agents.map((a) => a.flow.step), ['Spec', 'Spec', 'Develop']);
  assert.ok(!rt.ask && !(rt.sessions && rt.sessions.chat), 'flow runs never touch the chat\'s session');
  assert.match(fs.readFileSync(path.join(root, 'specs', 'app.md'), 'utf8'), /- D-001 Database: SQLite/);
}));

test('workflow step: a plain final question (no structured line) is still asked, as a free-text card', async () => {
  const root = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n', cfg: { runners: { claude: `node ${path.resolve(__dirname, 'fixtures', 'flow-agent.js').split(path.sep).join('/')}` } } });
  process.env.STF_FLOW = 'ask';
  try {
    const done = orch.runOrchestration({ root, request: 'x', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: orch.defaultConfirm }, () => {});
    const o = await waitFor(() => { const x = store.readRuntime(root).orchestration; return x && x.status === 'awaiting_answer' && orch.pendingInfo(root) ? x : null; }, 'the question');
    assert.strictEqual(o.question, 'Which database should it use?');
    assert.deepStrictEqual(o.ask.options, []);
    assert.match(o.ask.id, /^plain-spec-1$/);
    await ops['ask.answer'](root, { id: o.ask.id, other: 'Postgres please' }, ctx());
    assert.strictEqual((await done).status, 'done');
  } finally { delete process.env.STF_FLOW; }
});

test('the ledger: only a .md file inside the specs folder is ever written — the agent naming config.json gets the newest spec instead', () => {
  const root = project();
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'specs', 'one.md'), '# One\n');
  const cfgBefore = fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8');
  const a = askLib.normalizeAsk({ question: 'DB?', options: ['x', 'y'], ledger: 'DB', spec: '.spectoflow/config.json' });
  const ans = askLib.answerFrom(a, { selected: ['o1'] });
  for (const evil of ['.spectoflow/config.json', '../outside.md', '/etc/passwd', 'package.json', 'specs/../README.md', 'specs/x.txt']) {
    const r = askLedger.record(root, { ...a, spec: evil }, ans);
    assert.strictEqual(r.spec, 'specs/one.md', `${evil} → the newest spec`);
  }
  assert.strictEqual(fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8'), cfgBefore);
  assert.ok(!fs.existsSync(path.join(root, '..', 'outside.md')));
  assert.strictEqual(ledger.active(fs.readFileSync(path.join(root, 'specs', 'one.md'), 'utf8')).length, 1, 'the same answer is not written twice');
  // a named spec that does not exist yet is created, with a title
  const made = askLedger.record(root, { ...a, spec: 'specs/new-thing.md' }, ans);
  assert.deepStrictEqual(made, { id: 'D-001', spec: 'specs/new-thing.md' });
  assert.match(fs.readFileSync(path.join(root, 'specs', 'new-thing.md'), 'utf8'), /^# New thing\n\n## Decisions\n\n- D-001 DB: x/);
  // no spec at all: nothing is invented
  const bare = project();
  assert.deepStrictEqual(askLedger.record(bare, a, ans), { skipped: 'no-spec' });
  // a question that did not ask for the ledger writes nothing
  assert.deepStrictEqual(askLedger.record(root, { ...a, ledger: undefined }, ans), { skipped: 'no-ledger' });
});

test('engine: a question keeps its structure; a rejection loop, an interruption and an abort forget it; the books never change a step\'s state', () => {
  const engine = flow.engine;
  const { nodes } = flow.parse.parseWorkflow('- [x] Spec {cap:intake skill:write-spec}\n- [x] Review {cap:quality skill:code-review on-reject:Spec}\n');
  let { state } = engine.create(nodes, { runId: 'r1', request: 'x', mode: 'autopilot' });
  ({ state } = engine.begin(state, 'spec'));
  const a = askLib.normalizeAsk({ question: 'DB?', options: ['a', 'b'] });
  ({ state } = engine.complete(state, 'spec', { question: 'DB?', ask: a }));
  assert.strictEqual(state.nodes.spec.state, 'awaiting_answer');
  assert.deepStrictEqual(state.nodes.spec.ask.options.map((o) => o.label), ['a', 'b']);
  const view = flow.orchestration(state);
  assert.strictEqual(view.ask.id, a.id); assert.strictEqual(view.questionStep, 'Spec');
  const before = JSON.stringify(state.nodes.spec.state);
  ({ state } = engine.recordRun(state, 'spec', { runId: 'r', agent: 'claude', model: 'm', sessionId: 'abc12345', cwd: '/x', sessionCost: 0.5, usage: { inputTokens: 1, outputTokens: 2, costUsd: 0.5 } }));
  assert.strictEqual(JSON.stringify(state.nodes.spec.state), before);
  assert.deepStrictEqual(state.nodes.spec.session && { agent: state.nodes.spec.session.agent, id: state.nodes.spec.session.id, costUsd: state.nodes.spec.session.costUsd }, { agent: 'claude', id: 'abc12345', costUsd: 0.5 });
  assert.strictEqual(state.nodes.spec.usage.costUsd, 0.5);
  ({ state } = engine.recordRun(state, 'spec', { runId: 'r2', agent: 'opencode', usage: null }));
  assert.strictEqual(state.nodes.spec.unreported, 1, 'a run that reported nothing is counted, not guessed');
  assert.strictEqual(state.nodes.spec.runs.length, 2);
  ({ state } = engine.interrupt(state, 'restart'));
  assert.strictEqual(state.nodes.spec.ask, null);
  // a plain question gets a free-text ask
  ({ state } = engine.resume(state));
  ({ state } = engine.begin(state, 'spec'));
  ({ state } = engine.complete(state, 'spec', { question: 'Which colour?' }));
  assert.deepStrictEqual(state.nodes.spec.ask.options, []);
  assert.strictEqual(state.nodes.spec.ask.question, 'Which colour?');
  ({ state } = engine.abort(state, 'x'));
  assert.strictEqual(state.nodes.spec.ask, null);
});
