'use strict';
// The dashboard's orchestrator on the flow engine: skipped steps with reasons, a question that waits for the user,
// verdict loops, checks, parallel steps, resume after a crash.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const orch = require('../lib/dashboard/orchestrator');
const { ops, OpError } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const FIXTURE = path.resolve(__dirname, 'fixtures', 'flow-agent.js').split(path.sep).join('/');

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-orchflow-base-');
  fs.mkdirSync(path.join(BASE, 'src')); fs.writeFileSync(path.join(BASE, 'src', 'index.js'), '');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(BASE, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node ok.js\n');
  fs.writeFileSync(path.join(BASE, 'ok.js'), 'process.exit(0);');
  fs.writeFileSync(path.join(BASE, 'fail.js'), 'console.log("2 failing"); process.exit(1);');
  return BASE;
}
function project({ workflow, mode = 'autopilot', cfg = {} } = {}) {
  const d = tmpDir('stf-orchflow-');
  fs.cpSync(base(), d, { recursive: true });
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  fs.writeFileSync(cp, JSON.stringify({ ...c, mode, agent: 'claude', runners: { claude: `node ${FIXTURE}` }, ...cfg }, null, 2));
  allowRunners(d);
  return d;
}
const approve = () => Promise.resolve({ decision: 'approve' });
const noEmit = () => {};
const names = (o) => o.steps.map((s) => `${s.name}:${s.status}`);
const mk = (fn) => (a) => { fn(a); return Promise.resolve(0); };
const runtime = (d) => store.readRuntime(d).orchestration;

test('the steps a request does not need are skipped, with the reason, in the mirror and in the chat', async () => {
  const d = project();
  const ran = [];
  const o = await orch.runOrchestration({ root: d, request: 'fix the typo', mode: 'autopilot', facts: { size: 'quick', type: 'bugfix' }, runStep: mk(({ step }) => ran.push(step.name)), confirm: approve }, noEmit);
  assert.deepStrictEqual(ran, ['Develop', 'Unit tests', 'Review']);
  assert.strictEqual(o.status, 'done');
  assert.deepStrictEqual(o.steps.map((s) => s.name), ['Develop', 'Unit tests', 'Review'], 'steps = the ones that run');
  assert.deepStrictEqual(o.skipped.map((s) => s.name), ['Brainstorm', 'Analysis', 'Spec', 'Plan', 'Security review', 'Deliver']);
  assert.match(o.skipped[2].reason, /condition not met: size>=standard&&type!=bugfix\|\|type=new \(size quick, type bugfix\)/);
  assert.deepStrictEqual(o.skipped.slice(0, 2).map((s) => s.code), ['when', 'when']);
  assert.strictEqual(o.skipped.find((s) => s.name === 'Security review').code, 'when');
  const msgs = store.readRuntime(d).messages.map((m) => m.text);
  assert.ok(msgs.includes('↷ skipped Spec — condition not met: size>=standard&&type!=bugfix||type=new (size quick, type bugfix)'));
  assert.ok(msgs.includes('■ workflow complete'));
  assert.deepStrictEqual(runtime(d).facts.size, 'quick');
});

test('each step is briefed with what the earlier ones reported, and the run is written under .spectoflow/runs', async () => {
  const d = project();
  const briefs = {};
  const runStep = ({ step, brief }) => { briefs[step.name] = brief.done; return Promise.resolve({ code: 0, summary: `${step.name} summary`, artifacts: [`out/${step.name}.md`] }); };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  assert.strictEqual(briefs.Develop, '');
  assert.strictEqual(briefs['Unit tests'], '- Develop: Develop summary [out/Develop.md]');
  assert.match(briefs.Review, /- Develop: Develop summary \[out\/Develop\.md\]\n- Unit tests: Unit tests summary/);
  const state = flow.load(d, o.runId);
  assert.strictEqual(state.driver, 'dashboard');
  assert.strictEqual(state.nodes.develop.summary, 'Develop summary');
  assert.deepStrictEqual(flow.runs.log(d, o.runId).filter((e) => e.type === 'done').map((e) => e.node), ['develop', 'unit-tests', 'review']);
});

test('a step that ends on a question waits for the user; the answer re-runs it with the answer in its brief', async () => {
  const d = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n- [x] Plan {cap:planning skill:write-plan}\n' });
  const calls = []; const asked = [];
  const runStep = ({ step, brief }) => {
    calls.push([step.name, brief.answers.length]);
    return Promise.resolve(step.name === 'Spec' && !brief.answers.length ? { code: 0, question: 'Which database?' } : { code: 0, summary: 'ok' });
  };
  let seenStatus = null;
  const confirm = (step, reason) => {
    asked.push([step.name, reason.kind, reason.question]);
    const o = runtime(d);
    seenStatus = [o.status, o.steps[0].status, o.question, o.questionStep];   // what the dashboard sees while it waits
    return Promise.resolve({ decision: 'answer', note: 'Postgres' });
  };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep, confirm }, noEmit);
  assert.deepStrictEqual(calls, [['Spec', 0], ['Spec', 1], ['Plan', 0]], 'Spec ran again with the answer; Plan only once Spec was really done');
  assert.deepStrictEqual(asked, [['Spec', 'answer', 'Which database?']]);
  assert.deepStrictEqual(seenStatus, ['awaiting_answer', 'awaiting_answer', 'Which database?', 'Spec']);
  assert.strictEqual(o.status, 'done');
  assert.deepStrictEqual(flow.load(d, o.runId).nodes.spec.answers, [{ question: 'Which database?', answer: 'Postgres' }]);
  const texts = store.readRuntime(d).messages.map((m) => m.text);
  assert.ok(texts.some((t) => /Spec \(product-manager\) asks: Which database\?/.test(t)));
  assert.ok(texts.includes('answer: Postgres'));
});

test('cancelling while a step waits for an answer cancels the run', async () => {
  const d = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n- [x] Plan {cap:planning skill:write-plan}\n' });
  const ran = [];
  const runStep = ({ step }) => { ran.push(step.name); return Promise.resolve({ code: 0, question: 'Which database?' }); };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep, confirm: () => Promise.resolve({ decision: 'cancel' }) }, noEmit);
  assert.strictEqual(o.status, 'cancelled');
  assert.deepStrictEqual(ran, ['Spec']);
});

test('submitDecision: a gate takes approve/cancel, a question takes answer (non-empty) or cancel', async () => {
  const root = '/fake/root/q';
  const q = orch.defaultConfirm({ name: 'Spec' }, { root, kind: 'answer', question: 'Which?' });
  assert.strictEqual(orch.submitDecision('approve', 'yes', root), false, 'approving is not answering');
  assert.strictEqual(orch.submitDecision('answer', '   ', root), false, 'an empty answer is refused');
  assert.strictEqual(orch.submitDecision('answer', ' Postgres ', root), true);
  assert.deepStrictEqual(await q, { decision: 'answer', note: 'Postgres' });
  const g = orch.defaultConfirm({ name: 'Plan' }, { root, policy: false });
  assert.strictEqual(orch.submitDecision('answer', 'x', root), false, 'a gate does not take an answer');
  assert.strictEqual(orch.submitDecision('cancel', '', root), true);
  assert.strictEqual((await g).decision, 'cancel');
  const c = orch.defaultConfirm({ name: 'Spec' }, { root, kind: 'answer' });
  orch.submitDecision('cancel', '', root);
  assert.strictEqual((await c).decision, 'cancel');
  assert.strictEqual(orch.submitDecision('approve', '', root), false, 'nothing pending');
  const long = orch.defaultConfirm({ name: 'S' }, { root, kind: 'answer' });
  orch.submitDecision('answer', 'x'.repeat(9000), root);
  assert.strictEqual((await long).note.length, 4000);
});

test('a review that rejects sends the work back to Develop with the reason; the run finishes when it passes', async () => {
  const d = project();
  const calls = []; const feedback = [];
  const runStep = ({ step, brief }) => {
    calls.push(step.name); if (brief.feedback) feedback.push([step.name, brief.feedback]);
    return Promise.resolve(step.name === 'Review' && calls.filter((c) => c === 'Review').length === 1 ? { code: 0, rejected: 'the SQL is built from user input' } : 0);
  };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  assert.deepStrictEqual(calls, ['Develop', 'Unit tests', 'Review', 'Develop', 'Unit tests', 'Review']);
  assert.deepStrictEqual(feedback, [['Develop', 'the SQL is built from user input'], ['Review', 'the SQL is built from user input']]);
  assert.strictEqual(o.status, 'done');
  assert.strictEqual(o.steps.find((s) => s.name === 'Review').loops, 1);
  assert.ok(store.readRuntime(d).messages.some((m) => /↺ Review sent the work back to Develop \(1\/3\): the SQL is built from user input/.test(m.text)));
});

test('rejected over and over: the run is blocked (not failed), says why, and resume gives it a fresh budget', async () => {
  const d = project();
  let reject = true; const calls = [];
  const runStep = ({ step }) => { calls.push(step.name); return Promise.resolve(step.name === 'Review' && reject ? { code: 0, rejected: 'still wrong' } : 0); };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'blocked');
  assert.strictEqual(calls.filter((c) => c === 'Review').length, 4, 'three loops, then blocked');
  assert.strictEqual(o.steps.find((s) => s.name === 'Review').status, 'blocked');
  assert.match(o.steps.find((s) => s.name === 'Review').reason, /rejected 4 times \(max 3\) — still wrong/);
  assert.ok(store.readRuntime(d).messages.some((m) => /■ Review blocked — rejected 4 times/.test(m.text)));
  reject = false; calls.length = 0;
  const again = await orch.runOrchestration({ root: d, resume: true, runStep, confirm: approve }, noEmit);
  assert.strictEqual(again.status, 'done');
  assert.deepStrictEqual(calls, ['Review'], 'Develop and the tests are not run again: only the blocked step');
});

test('check:test: failing tests send the step back (the output is its feedback); passing tests let it through', async () => {
  const d = project();
  fs.writeFileSync(path.join(d, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node fail.js\n');
  const calls = []; const feedback = [];
  const runStep = ({ step, brief }) => {
    calls.push(step.name); if (brief.feedback) feedback.push(brief.feedback);
    if (step.name === 'Unit tests' && calls.filter((c) => c === 'Unit tests').length === 2) fs.writeFileSync(path.join(d, 'fail.js'), 'process.exit(0);'); // the agent fixes it
    return Promise.resolve(0);
  };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  assert.deepStrictEqual(calls, ['Develop', 'Unit tests', 'Unit tests', 'Review']);
  assert.strictEqual(feedback.length, 1);
  assert.match(feedback[0], /check failed \(test\): "node fail\.js" exited 1 — 2 failing/);
  assert.strictEqual(o.status, 'done');
});

test('a test command that does not exist blocks the step at once — nothing is looped', async () => {
  const d = project();
  fs.writeFileSync(path.join(d, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Deploy: nothing\n');
  fs.rmSync(path.join(d, 'src'), { recursive: true });
  const calls = [];
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep: mk(({ step }) => calls.push(step.name)), confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'blocked');
  assert.deepStrictEqual(calls, ['Develop', 'Unit tests']);
  assert.match(o.steps.find((s) => s.name === 'Unit tests').reason, /no test command known/);
});

test('a failing exit code fails the run; resume retries that step only', async () => {
  const d = project();
  let fail = true; const calls = [];
  const runStep = ({ step }) => { calls.push(step.name); return Promise.resolve(step.name === 'Unit tests' && fail ? 2 : 0); };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'failed');
  assert.deepStrictEqual(names(o), ['Develop:done', 'Unit tests:failed', 'Review:pending']);
  fail = false; calls.length = 0;
  const again = await orch.runOrchestration({ root: d, resume: true, runStep, confirm: approve }, noEmit);
  assert.strictEqual(again.status, 'done');
  assert.deepStrictEqual(calls, ['Unit tests', 'Review']);
});

test('resume after a crash: the run is marked interrupted at boot, and continues without repeating what is done', async () => {
  const d = project();
  const first = []; let hang = null;
  // the process "dies" while Unit tests runs: that call never returns
  const runStep = ({ step }) => { first.push(step.name); return step.name === 'Unit tests' ? new Promise(() => {}) : Promise.resolve(0); };
  hang = orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep, confirm: approve }, noEmit);
  for (let i = 0; i < 100 && !first.includes('Unit tests'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(first, ['Develop', 'Unit tests']);
  assert.strictEqual(runtime(d).status, 'running');
  const runId = runtime(d).runId;
  // --- a new process boots
  assert.strictEqual(orch.reconcileOnBoot(d), true);
  const o = runtime(d);
  assert.strictEqual(o.status, 'interrupted');
  assert.deepStrictEqual(names(o), ['Develop:done', 'Unit tests:pending', 'Review:pending']);
  assert.strictEqual(flow.load(d, runId).status, 'interrupted');
  assert.ok(flow.runs.log(d, runId).some((e) => e.type === 'interrupted' && e.node === 'unit-tests'));
  // --- and the user resumes
  const second = [];
  const resumed = await orch.runOrchestration({ root: d, resume: true, runStep: mk(({ step }) => second.push(step.name)), confirm: approve }, noEmit);
  assert.strictEqual(resumed.status, 'done');
  assert.deepStrictEqual(second, ['Unit tests', 'Review'], 'Develop is done: it is not run again');
  assert.strictEqual(flow.load(d, runId).nodes.develop.attempts, 1);
  assert.ok(hang);
});

test('reconcileOnBoot also marks a run that waited for an answer or for an approval; a finished one is left alone', async () => {
  const d = project({ workflow: '- [x] Spec {cap:intake skill:write-spec gate:user}\n' });
  const p = orch.runOrchestration({ root: d, request: 'x', mode: 'semi', runStep: mk(() => {}), confirm: () => new Promise(() => {}) }, noEmit); // waits at the gate
  for (let i = 0; i < 100 && runtime(d).status !== 'awaiting_approval'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(runtime(d).status, 'awaiting_approval');
  assert.strictEqual(orch.reconcileOnBoot(d), true);
  assert.strictEqual(runtime(d).status, 'interrupted');
  assert.strictEqual(orch.reconcileOnBoot(d), false, 'already reconciled');
  assert.ok(p);
});

test('independent steps run side by side up to config.flowParallel; the join waits; gates are asked one at a time', async () => {
  const wf = ['- [x] Develop {cap:implementation skill:implement}', '- [x] Unit tests {cap:testing skill:write-tests needs:Develop}', '- [x] Docs {cap:implementation skill:implement needs:Develop gate:user}',
    '- [x] Types {cap:implementation skill:implement needs:Develop gate:user}', '- [x] Review {cap:quality skill:code-review needs:"Unit tests,Docs,Types"}', ''].join('\n');
  const track = () => { let now = 0, max = 0; const log = []; return { log, get max() { return max; }, run: (step) => { now++; max = Math.max(max, now); log.push(`start ${step.name}`); return new Promise((r) => setTimeout(() => { now--; log.push(`end ${step.name}`); r(0); }, 40)); } }; };
  const seq = track();
  await orch.runOrchestration({ root: project({ workflow: wf }), request: 'x', mode: 'autopilot', runStep: ({ step }) => seq.run(step), confirm: approve }, noEmit);
  assert.strictEqual(seq.max, 1, 'default: one agent at a time in the working tree');

  const par = track(); let inGate = 0, maxGate = 0;
  const confirm = async (step) => { inGate++; maxGate = Math.max(maxGate, inGate); await new Promise((r) => setTimeout(r, 10)); inGate--; return { decision: 'approve' }; };
  const d = project({ workflow: wf, cfg: { flowParallel: 3 } });
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: ({ step }) => par.run(step), confirm }, noEmit);
  assert.strictEqual(o.status, 'done');
  assert.ok(par.max >= 2, `parallel steps overlapped (max ${par.max})`);
  assert.strictEqual(maxGate, 1, 'one decision pending at a time');
  const at = (s) => par.log.indexOf(s);
  assert.ok(at('start Review') > at('end Unit tests') && at('start Review') > at('end Docs') && at('start Review') > at('end Types'), 'the join waits for all three');
});

test('a step with no agent for its capability fails the run with a clear message; an unreadable workflow.md is reported, not thrown', async () => {
  const d = project({ workflow: '- [x] Mystery {cap:telepathy skill:read-minds}\n' });
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: mk(() => {}), confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'failed');
  assert.deepStrictEqual(names(o), ['Mystery:failed']);
  assert.ok(store.readRuntime(d).messages.some((m) => /no agent for capability "telepathy"/.test(m.text)));
  const bad = project({ workflow: '- [x] A {cap:intake needs:Ghost}\n' });
  const e = await orch.runOrchestration({ root: bad, request: 'x', mode: 'autopilot', runStep: mk(() => assert.fail('must not run')), confirm: approve }, noEmit);
  assert.strictEqual(e.status, 'failed');
  assert.match(e.error, /line 1 \(A\): needs "Ghost": no such step/);
  assert.ok(store.readRuntime(bad).messages.some((m) => /workflow\.md has problems/.test(m.text)));
});

test('workflow.md warnings (unknown annotation) are posted but do not stop the run', async () => {
  const d = project({ workflow: '- [x] Spec {cap:intake skill:write-spec shiny}\n' });
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: mk(() => {}), confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'done');
  assert.ok(store.readRuntime(d).messages.some((m) => /line 1 \(Spec\): unknown annotation "shiny"/.test(m.text)));
});

// ---- defaultRunStep: what an agent's output turns into --------------------------------------------------------------

test('readOutcome: summary and artifacts from sentinel lines, a final question, a final REJECTED verdict', () => {
  const line = (chunk) => ({ type: 'run-line', chunk: chunk + '\n' });
  const msg = (kind, text) => ({ type: 'message', message: { kind, text } });
  assert.deepStrictEqual(orch.readOutcome([line('working'), msg('summary', 'Did it'), msg('artifact', 'specs/a.md'), msg('artifact', 'specs/b.md'), line('all good')]),
    { summary: 'Did it', artifacts: ['specs/a.md', 'specs/b.md'], question: null, rejected: null });
  assert.strictEqual(orch.readOutcome([line('step one'), line('Which database should it use?')]).question, 'Which database should it use?');
  assert.strictEqual(orch.readOutcome([line('Which database should it use?  ')]).question, 'Which database should it use?');
  assert.strictEqual(orch.readOutcome([line('> **Should I use Postgres?**')]).question, 'Should I use Postgres?', 'markdown around a question is tolerated');
  assert.strictEqual(orch.readOutcome([line('Which one?'), line('Never mind, done.')]).question, null, 'a question that is not the last word is not a question');
  assert.strictEqual(orch.readOutcome([msg('question', 'Postgres or MySQL?'), msg('status', 'finished (exit 0)')]).question, 'Postgres or MySQL?');
  assert.strictEqual(orch.readOutcome([line('x'.repeat(700) + '?')]).question, null, 'a wall of text ending in ? is not put to the user');
  const rej = orch.readOutcome([line('Found a hole'), line('REJECTED: the SQL is built from user input')]);
  assert.strictEqual(rej.rejected, 'the SQL is built from user input');
  assert.strictEqual(rej.summary, null);
  assert.strictEqual(orch.readOutcome([line('Everything is fine, nothing rejected.')]).rejected, null);
  assert.strictEqual(orch.readOutcome([line('long output line one'), line('the last thing the agent said')]).summary, 'the last thing the agent said', 'fallback summary: the last line');
  assert.deepStrictEqual(orch.readOutcome([]), { summary: null, artifacts: [], question: null, rejected: null });
});

test('buildPrompt: the brief, the feedback and the answers reach the agent, with how to report and how to ask', () => {
  const step = { name: 'Develop', cap: 'implementation' };
  const bare = orch.buildPrompt({ step, agent: 'developer', skill: 'implement', request: 'add login' });
  assert.match(bare, /^You are the developer \(capability: implementation\)\. Run the "implement" skill/);
  assert.match(bare, /Request: add login/);
  assert.match(bare, /kind=summary/);
  assert.match(bare, /kind=artifact/);
  assert.match(bare, /ONE question \(a line ending with "\?"\)/);
  assert.match(bare, /REJECTED: <reason>/);
  assert.doesNotMatch(bare, /Already done|sent back|already answered/);
  const full = orch.buildPrompt({ step, agent: 'developer', skill: null, request: 'r', facts: { size: 'quick', touches: ['auth', 'db'] },
    brief: { done: '- Spec: wrote it', feedback: 'the SQL is built from user input', answers: [{ question: 'Which db?', answer: 'Postgres' }] } });
  assert.match(full, /Apply your role's mandate/);
  assert.match(full, /Task facts: size=quick touches=auth\|db/);
  assert.match(full, /Already done in this run[^\n]*\n- Spec: wrote it/);
  assert.match(full, /sent back — fix what it says before anything else: the SQL is built from user input/);
  assert.match(full, /The user already answered:\n- Which db\? → Postgres/);
});

test('defaultRunStep with a real (stub) agent: summary and artifacts come back through the outcome, the exit code stays a number', async () => {
  const d = project();
  process.env.STF_FLOW = 'report';
  const outcome = {};
  const code = await orch.defaultRunStep({ root: d, step: { name: 'Develop', cap: 'implementation' }, agent: 'developer', skill: null, request: 'x', outcome }, noEmit);
  assert.strictEqual(code, 0);
  const { run, ...said } = outcome;
  assert.deepStrictEqual(said, { summary: 'Did the implementation work', artifacts: ['src/index.js'], question: null, rejected: null });
  assert.strictEqual(run.agent, 'claude', 'the run is reported for the books (cost, session)');
});

test('end to end with a stub agent: it asks, the user answers, it finishes; a reviewer rejects once and is satisfied after the rework', async () => {
  const d = project({ workflow: '- [x] Spec {cap:intake skill:write-spec}\n- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review}\n' });
  process.env.STF_FLOW = 'ask';
  const asked = [];
  const confirm = (step, reason) => { asked.push(reason.question); return Promise.resolve({ decision: 'answer', note: 'Postgres please' }); };
  const o = await orch.runOrchestration({ root: d, request: 'build it', mode: 'autopilot', runStep: orch.defaultRunStep, confirm }, noEmit);
  assert.strictEqual(o.status, 'done', JSON.stringify(o.steps));
  assert.deepStrictEqual(asked, ['Which database should it use?'], 'only the first step asked, once');
  const state = flow.load(d, o.runId);
  assert.deepStrictEqual(state.nodes.spec.answers, [{ question: 'Which database should it use?', answer: 'Postgres please' }]);
  assert.match(state.nodes.spec.summary, /Used Postgres/);
  assert.deepStrictEqual(state.nodes.spec.artifacts, ['src/index.js']);

  process.env.STF_FLOW = 'reject';
  const d2 = project({ workflow: '- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review on-reject:Develop}\n' });
  const o2 = await orch.runOrchestration({ root: d2, request: 'x', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: approve }, noEmit);
  assert.strictEqual(o2.status, 'done');
  const s2 = flow.load(d2, o2.runId);
  assert.strictEqual(s2.nodes.review.loops, 1);
  assert.deepStrictEqual(s2.nodes.develop.history.map((h) => h.summary), ['Did the implementation work']);
  assert.strictEqual(s2.nodes.develop.attempts, 2);
  process.env.STF_FLOW = 'report';
});

// ---- ops ----------------------------------------------------------------------------------------------------------

const ctx = (remote) => { const events = []; return { emit: (e) => events.push(e), events, remote }; };

test('orchestrate.resume: refused when there is nothing to resume, when a run is active, or when it is done', async () => {
  const d = project();
  await assert.rejects(() => ops['orchestrate.resume'](d, {}, ctx()), (e) => e instanceof OpError && e.status === 409 && /Nothing to resume/.test(e.message));
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep: mk(() => {}), confirm: approve }, noEmit);
  await assert.rejects(() => ops['orchestrate.resume'](d, {}, ctx()), (e) => e.status === 409 && /done cannot be resumed/.test(e.message));
  store.updateRuntime(d, (rt) => { rt.orchestration.status = 'running'; });
  await assert.rejects(() => ops['orchestrate.resume'](d, {}, ctx()), (e) => e.status === 409 && /already active/.test(e.message));
  await assert.rejects(() => ops['orchestrate.start'](d, { request: 'again' }, ctx()), (e) => e.status === 409);
  await assert.rejects(() => ops['orchestrate.start'](d, { request: 'again' }, ctx()), /already active/);
  assert.ok(o);
});

test('orchestrate.resume continues a run that failed (the same op the dashboard calls), through the real stub agent', async () => {
  const d = project({ workflow: '- [x] Develop {cap:implementation skill:implement}\n- [x] Spec {cap:intake skill:write-spec}\n' });
  // a run that failed on Spec
  await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: ({ step }) => Promise.resolve(step.name === 'Spec' ? 1 : 0), confirm: approve }, noEmit);
  assert.strictEqual(runtime(d).status, 'failed');
  process.env.STF_FLOW = 'report';
  const c = ctx();
  const r = await ops['orchestrate.resume'](d, {}, c);
  assert.ok(r.orchestrationId);
  for (let i = 0; i < 100 && runtime(d).status !== 'done'; i++) await new Promise((x) => setTimeout(x, 100));
  assert.strictEqual(runtime(d).status, 'done');
  assert.ok(c.events.some((e) => e.type === 'change'));
});

test('orchestrate.resume has the same rights as start: a remote caller needs remoteRuns', async () => {
  // `kimi` has no headless runner: when the resumed run reaches an agent it fails fast — no real agent is ever launched here
  const d = project({ cfg: { agent: 'kimi' } });
  await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep: () => Promise.resolve(1), confirm: approve }, noEmit);
  assert.strictEqual(runtime(d).status, 'failed');
  await assert.rejects(() => ops['orchestrate.resume'](d, {}, ctx(true)), (e) => e instanceof OpError && e.status === 403);
  assert.strictEqual(runtime(d).status, 'failed', 'refused: nothing was touched');
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), remoteRuns: true }));
  const r = await ops['orchestrate.resume'](d, {}, ctx(true));
  assert.ok(r.orchestrationId, 'with the owner\'s opt-in it is accepted');
  for (let i = 0; i < 100 && runtime(d).status !== 'failed'; i++) await new Promise((x) => setTimeout(x, 20));
  assert.ok(store.readRuntime(d).messages.some((m) => /No runner configured for "kimi"/.test(m.text)), 'it ran, and stopped at the missing runner');
});

test('orchestrate.approve with decision "answer" only works while a question waits', async () => {
  const d = project();
  await assert.rejects(() => ops['orchestrate.approve'](d, { decision: 'answer', note: 'x' }, ctx()), (e) => e.status === 409);
  const p = orch.defaultConfirm({ name: 'Spec' }, { root: d, kind: 'answer' });
  await assert.rejects(() => ops['orchestrate.approve'](d, { decision: 'approve' }, ctx()), (e) => e.status === 409, 'approve is not an answer');
  assert.deepStrictEqual(await ops['orchestrate.approve'](d, { decision: 'answer', note: 'Postgres' }, ctx()), { ok: true });
  assert.strictEqual((await p).note, 'Postgres');
});

test('settings.save: rigor, workflowStrict and flowParallel are validated', async () => {
  const d = project();
  const save = (patch) => ops['settings.save'](d, patch, ctx());
  await save({ rigor: 'critical', workflowStrict: true, flowParallel: 3 });
  assert.deepStrictEqual([store.readConfig(d).rigor, store.readConfig(d).workflowStrict, store.readConfig(d).flowParallel], ['critical', true, 3]);
  await save({ rigor: 'reckless', workflowStrict: 'yes', flowParallel: 99 });
  assert.deepStrictEqual([store.readConfig(d).rigor, store.readConfig(d).workflowStrict, store.readConfig(d).flowParallel], ['critical', true, 3], 'invalid values are ignored');
});

test('project.read carries the workflow graph (a level per step) and the newest run\'s step states', async () => {
  const d = project();
  assert.strictEqual((await ops['project.read'](d, {}, ctx())).flow.run, null);
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', facts: { size: 'quick' }, runStep: mk(() => {}), confirm: approve }, noEmit);
  const p = await ops['project.read'](d, {}, ctx());
  assert.strictEqual(p.flow.layout.develop, 4);
  assert.strictEqual(p.flow.layout['unit-tests'], 5);
  assert.deepStrictEqual(p.flow.errors, []);
  assert.strictEqual(p.flow.run.id, o.runId);
  assert.strictEqual(p.flow.run.status, 'done');
  assert.strictEqual(p.flow.run.nodes.develop.state, 'done');
  assert.match(p.flow.run.nodes.spec.reason, /condition not met/);
  assert.ok(p.workflow.find((s) => s.name === 'Review').onReject === 'develop', 'the steps carry their graph annotations');
});

test('orchestrate.start takes the task facts: a quick bugfix skips the structure', async () => {
  const d = project({ cfg: {} });
  const c = ctx();
  const r = await ops['orchestrate.start'](d, { request: 'fix typo', facts: { size: 'quick', type: 'bugfix' } }, c);
  assert.ok(r.orchestrationId);
  assert.strictEqual(runtime(d).facts.size, 'quick');
  assert.ok(runtime(d).skipped.length >= 4);
  for (let i = 0; i < 100 && !['done', 'failed', 'blocked', 'awaiting_approval'].includes(runtime(d).status); i++) await new Promise((x) => setTimeout(x, 100));
  orch.clearPending(d);
});
