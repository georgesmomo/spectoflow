'use strict';
// The flow engine (lib/flow/engine.js): a pure state machine — every call returns a new state, nothing is touched.
const { test } = require('node:test');
const assert = require('node:assert');
const { parseWorkflow } = require('../lib/flow/parse');
const E = require('../lib/flow/engine');

const nodesOf = (...lines) => { const r = parseWorkflow(lines.join('\n')); assert.deepStrictEqual(r.errors, []); return r.nodes; };
const make = (lines, opts = {}) => E.create(nodesOf(...lines), { mode: 'autopilot', ...opts }).state;
const states = (s) => Object.fromEntries(s.order.map((id) => [id, s.nodes[id].state]));
const ready = (s) => E.next(s).ready.map((r) => r.id);
// run a step through to done
const finish = (s, id, result = {}) => { s = E.begin(s, id).state; return E.complete(s, id, { summary: `${id} done`, ...result }).state; };

const LINEAR = ['- [x] A {cap:x}', '- [x] B {cap:x}', '- [x] C {cap:x}'];
const BUILD = [
  '- [x] Develop {cap:implementation}',
  '- [x] Unit tests {cap:testing needs:Develop check:test required}',
  '- [x] Integration tests (optional) {cap:testing needs:Develop}',
  '- [x] End-to-end tests (optional) {cap:testing needs:Develop}',
  '- [x] Review {cap:quality needs:"Unit tests,Integration tests,End-to-end tests" on-reject:Develop max:3}',
];

test('linear: one step ready at a time, in order; the run is done when the last is', () => {
  let s = make(LINEAR);
  assert.deepStrictEqual(ready(s), ['a']);
  s = finish(s, 'a');
  assert.deepStrictEqual(ready(s), ['b']);
  assert.strictEqual(s.status, 'running');
  s = finish(finish(s, 'b'), 'c');
  assert.deepStrictEqual(states(s), { a: 'done', b: 'done', c: 'done' });
  assert.strictEqual(s.status, 'done');
  assert.deepStrictEqual(E.next(s), { status: 'done', ready: [], inFlight: [], done: true, stopped: false });
});

test('pure: no function touches the state it is given', () => {
  const s0 = make(LINEAR);
  const frozen = JSON.stringify(s0);
  const b = E.begin(s0, 'a');
  E.complete(b.state, 'a', { summary: 'x' });
  E.approve(E.begin(make(['- [x] A {cap:x gate:user}'], { mode: 'semi' }), 'a').state, 'a', 'approve');
  E.replan(s0, { size: 'quick' });
  E.interrupt(b.state); E.abort(s0); E.pause(s0);
  assert.strictEqual(JSON.stringify(s0), frozen);
  assert.notStrictEqual(b.state, s0);
});

test('independent ready steps: all listed together; a join waits for all of them', () => {
  let s = make(BUILD);
  s = finish(s, 'develop');
  assert.deepStrictEqual(ready(s), ['unit-tests', 'integration-tests', 'end-to-end-tests']);
  s = finish(s, 'end-to-end-tests');
  assert.deepStrictEqual(ready(s), ['unit-tests', 'integration-tests'], 'a finished sibling does not unlock the join');
  s = E.begin(s, 'unit-tests').state;
  assert.deepStrictEqual(ready(s), ['integration-tests']);
  assert.deepStrictEqual(E.next(s).inFlight, ['unit-tests']);
  s = E.complete(s, 'unit-tests', { summary: 'ok' }).state;
  s = finish(s, 'integration-tests');
  assert.deepStrictEqual(ready(s), ['review']);
});

test('a step cannot start before its dependencies are done', () => {
  const s = make(LINEAR);
  assert.throws(() => E.begin(s, 'b'), /waits for a/);
  assert.throws(() => E.begin(s, 'nope'), /no step "nope"/);
  assert.throws(() => E.complete(s, 'a', {}), /is pending, not running/);
});

test('adaptive: a step whose `when` is false is skipped, with the reason in the state and the log', () => {
  const lines = ['- [x] Spec {cap:x when:size>=standard}', '- [x] Develop {cap:x}', '- [x] Security {cap:security when:touches=auth|payment|secrets}'];
  const quick = E.create(nodesOf(...lines), { facts: { size: 'quick' }, mode: 'autopilot' });
  assert.deepStrictEqual(states(quick.state), { spec: 'skipped', develop: 'pending', security: 'skipped' });
  assert.strictEqual(quick.state.nodes.spec.skip.code, 'when');
  assert.match(quick.state.nodes.spec.skip.reason, /condition not met: size>=standard \(size quick\)/);
  assert.match(quick.state.nodes.security.skip.reason, /touches=auth\|payment\|secrets \(touches none\)/);
  assert.deepStrictEqual(quick.events.filter((e) => e.type === 'skipped').map((e) => e.node), ['spec', 'security']);
  assert.deepStrictEqual(ready(quick.state), ['develop'], 'a skipped first step does not block the next');
  const touching = E.create(nodesOf(...lines), { facts: { size: 'major', touches: ['payment'] }, mode: 'autopilot' }).state;
  assert.deepStrictEqual(states(touching), { spec: 'pending', develop: 'pending', security: 'pending' });
  assert.deepStrictEqual(touching.nodes.security.deps, ['develop']);
});

test('a disabled step is skipped as `disabled`, and looked through: the line stays a line', () => {
  const s = make(['- [x] A {cap:x}', '- [ ] B {cap:x}', '- [ ] C {cap:x}', '- [x] D {cap:x}']);
  assert.deepStrictEqual(s.nodes.d.deps, ['a']);
  assert.deepStrictEqual([s.nodes.b.skip.code, s.nodes.c.skip.code], ['disabled', 'disabled']);
  // an explicit `needs` on a skipped step is looked through too
  const t = make(['- [x] Dev {cap:x}', '- [ ] Tests {cap:x needs:Dev}', '- [x] Review {cap:x needs:Tests}']);
  assert.deepStrictEqual(t.nodes.review.deps, ['dev']);
  assert.deepStrictEqual(ready(t), ['dev']);
});

test('required: a `when` can never skip it (strict or not), a disabled step still stays off', () => {
  const lines = ['- [x] A {cap:x}', '- [x] Must {cap:x when:size=major required}', '- [ ] Off {cap:x required}'];
  const s = E.create(nodesOf(...lines), { facts: { size: 'quick' }, mode: 'autopilot' }).state;
  assert.strictEqual(s.nodes.must.state, 'pending');
  assert.strictEqual(s.nodes.must.mustRun, true);
  assert.strictEqual(s.nodes.off.state, 'skipped');
  assert.strictEqual(s.nodes.off.skip.code, 'disabled');
});

test('strict ignores every `when` — but still respects disabled steps', () => {
  const lines = ['- [x] A {cap:x when:size=major}', '- [ ] B {cap:x when:size=quick}', '- [x] C {cap:x when:touches=db}'];
  const adaptive = E.create(nodesOf(...lines), { facts: { size: 'quick' } }).state;
  assert.deepStrictEqual(states(adaptive), { a: 'skipped', b: 'skipped', c: 'skipped' });
  const strict = E.create(nodesOf(...lines), { facts: { size: 'quick' }, strict: true }).state;
  assert.deepStrictEqual(states(strict), { a: 'pending', b: 'skipped', c: 'pending' });
  assert.strictEqual(strict.strict, true);
  assert.strictEqual(strict.nodes.b.skip.code, 'disabled');
});

test('rigor presets: what becomes required (and critical implies strict)', () => {
  const lines = [
    '- [x] Dev {cap:implementation}', '- [x] Unit {cap:testing when:size=major}', '- [ ] Integ (optional) {cap:testing when:size=major}',
    '- [x] E2E (optional) {cap:testing skill:write-e2e-tests when:size=major}', '- [x] Sec {cap:security when:touches=auth}', '- [x] Rev {cap:quality when:size=major}',
    '- [x] Ship {cap:operations profile:deliver}',
  ];
  const run = (rigor) => E.create(nodesOf(...lines), { facts: { size: 'quick' }, rigor, mode: 'autopilot' }).state;
  const required = (s) => s.order.filter((id) => s.nodes[id].mustRun);
  const active = (s) => s.order.filter((id) => s.nodes[id].state === 'pending');

  const proto = run('prototype');
  assert.deepStrictEqual(required(proto), []);
  assert.deepStrictEqual(active(proto), ['dev', 'ship'], 'prototype: only what is not conditional');

  const product = run('product');
  assert.deepStrictEqual(required(product), ['unit', 'rev'], 'product: tests and review (a step marked optional is not)');
  assert.deepStrictEqual(active(product), ['dev', 'unit', 'rev', 'ship']);
  assert.strictEqual(product.strict, false);

  const critical = run('critical');
  assert.strictEqual(critical.strict, true, 'critical ignores `when`');
  assert.deepStrictEqual(required(critical), ['unit', 'integ', 'e2e', 'sec', 'rev'], 'critical: + security, optional tests, e2e');
  assert.deepStrictEqual(active(critical), ['dev', 'unit', 'e2e', 'sec', 'rev', 'ship'], 'integ is still switched off in the file: required never turns a disabled step on');
});

test('gates by mode: manual asks everywhere; policy asks in every mode; gate:user is not asked in yolo', () => {
  const lines = ['- [x] Plain {cap:x}', '- [x] Brief {cap:x gate:user}', '- [x] Deploy {cap:x policy}', '- [x] Sec {cap:security}'];
  const gates = (mode, rigor) => E.plan(nodesOf(...lines), {}, { mode, rigor }).gates;
  assert.deepStrictEqual(gates('manual'), { plain: 'user', brief: 'user', deploy: 'policy', sec: 'policy' });
  assert.deepStrictEqual(gates('semi'), { plain: null, brief: 'user', deploy: 'policy', sec: 'policy' });
  assert.deepStrictEqual(gates('autopilot'), { plain: null, brief: 'user', deploy: 'policy', sec: 'policy' });
  assert.deepStrictEqual(gates('yolo'), { plain: null, brief: null, deploy: 'policy', sec: 'policy' });
  const ship = nodesOf('- [x] Ship {cap:operations profile:deliver}');
  assert.deepStrictEqual(E.plan(ship, {}, { mode: 'autopilot', rigor: 'critical' }).gates, { ship: 'user' }, 'critical: a user gate before delivering');
  assert.deepStrictEqual(E.plan(ship, {}, { mode: 'autopilot', rigor: 'product' }).gates, { ship: null });
});

test('a gate: the step waits (awaiting_approval) until approved; declining cancels the run', () => {
  let s = make(['- [x] A {cap:x}', '- [x] B {cap:x gate:user}', '- [x] C {cap:x}'], { mode: 'semi' });
  s = finish(s, 'a');
  assert.deepStrictEqual(E.next(s).ready, [{ id: 'b', gate: 'user' }]);
  const b = E.begin(s, 'b');
  assert.strictEqual(b.awaiting, true);
  assert.strictEqual(b.state.status, 'awaiting_approval');
  assert.strictEqual(b.state.nodes.b.state, 'awaiting_approval');
  assert.deepStrictEqual(b.events.map((e) => e.type), ['awaiting_approval']);
  assert.throws(() => E.complete(b.state, 'b', {}), /awaiting_approval, not running/);
  const ok = E.approve(b.state, 'b', 'approve', 'looks good');
  assert.strictEqual(ok.state.nodes.b.state, 'running');
  assert.strictEqual(ok.state.status, 'running');
  assert.deepStrictEqual(ok.events.map((e) => e.type), ['approved', 'started']);
  const no = E.approve(b.state, 'b', 'cancel');
  assert.strictEqual(no.state.status, 'cancelled');
  assert.strictEqual(no.state.nodes.b.skip.code, 'declined');
  assert.deepStrictEqual(E.next(no.state).ready, [], 'nothing runs after a cancel');
  // approval is remembered: a retry of the same step does not ask again
  const again = E.complete(E.approve(b.state, 'b', 'approve').state, 'b', { ok: false, reason: 'crash' }).state;
  const resumed = E.resume(again).state;
  assert.deepStrictEqual(E.next(resumed).ready, [{ id: 'b', gate: null }]);
});

test('a negative verdict loops back to on-reject, resetting what lies between; the reason travels', () => {
  let s = make(BUILD);
  s = finish(s, 'develop');
  s = finish(finish(s, 'unit-tests'), 'integration-tests');
  s = finish(s, 'end-to-end-tests');
  s = E.begin(s, 'review').state;
  const r = E.complete(s, 'review', { rejected: 'the SQL is built from user input' });
  assert.deepStrictEqual(states(r.state), { develop: 'pending', 'unit-tests': 'pending', 'integration-tests': 'pending', 'end-to-end-tests': 'pending', review: 'pending' });
  assert.strictEqual(r.state.nodes.review.loops, 1);
  assert.strictEqual(r.state.nodes.develop.feedback, 'the SQL is built from user input');
  assert.deepStrictEqual(r.state.nodes.develop.history.map((h) => h.summary), ['develop done']);
  assert.strictEqual(r.state.status, 'running');
  const loop = r.events.find((e) => e.type === 'loop');
  assert.deepStrictEqual([loop.node, loop.to, loop.note], ['review', 'develop', '1/3: back to Develop']);
  assert.deepStrictEqual(ready(r.state), ['develop']);
  assert.strictEqual(E.brief(r.state, 'develop').feedback, 'the SQL is built from user input');
  // the rework goes through again
  let t = finish(r.state, 'develop');
  assert.strictEqual(t.nodes.develop.feedback, null, 'the feedback is spent once the step is done');
});

test('the loop is bounded: exceeding `max` blocks the step and the run', () => {
  let s = make(['- [x] Dev {cap:x}', '- [x] Rev {cap:x on-reject:Dev max:2}']);
  for (let i = 1; i <= 2; i++) {
    s = finish(s, 'dev');
    s = E.complete(E.begin(s, 'rev').state, 'rev', { rejected: `no ${i}` }).state;
    assert.strictEqual(s.status, 'running', `rejection ${i} loops`);
    assert.strictEqual(s.nodes.rev.loops, i);
  }
  s = finish(s, 'dev');
  const third = E.complete(E.begin(s, 'rev').state, 'rev', { rejected: 'still wrong' });
  assert.strictEqual(third.state.nodes.rev.state, 'blocked');
  assert.strictEqual(third.state.status, 'blocked');
  assert.match(third.state.nodes.rev.reason, /rejected 3 times \(max 2\) — still wrong/);
  assert.ok(third.events.some((e) => e.type === 'blocked'));
  assert.deepStrictEqual(E.next(third.state).ready, []);
  assert.strictEqual(E.next(third.state).stopped, true);
  // resume gives a fresh budget and never replays what is done
  const back = E.resume(third.state).state;
  assert.strictEqual(back.nodes.rev.loops, 0);
  assert.strictEqual(back.status, 'running');
  assert.deepStrictEqual(ready(back), ['rev']);
  assert.strictEqual(back.nodes.dev.state, 'done');
});

test('default max is 3; a step with no on-reject retries itself', () => {
  let s = make(['- [x] A {cap:x}']);
  for (let i = 0; i < 3; i++) { s = E.complete(E.begin(s, 'a').state, 'a', { rejected: 'meh' }).state; assert.strictEqual(s.nodes.a.state, 'pending'); }
  s = E.complete(E.begin(s, 'a').state, 'a', { rejected: 'meh' }).state;
  assert.strictEqual(s.nodes.a.state, 'blocked');
});

test('a failed check is a rejection (retry, bounded); a check that cannot be retried blocks at once', () => {
  let s = make(['- [x] Dev {cap:x}', '- [x] Tests {cap:x check:test}']);
  s = finish(s, 'dev');
  s = E.begin(s, 'tests').state;
  const bad = E.complete(s, 'tests', { summary: 'wrote tests', check: { kind: 'test', ok: false, reason: '"npm test" exited 1' } });
  assert.strictEqual(bad.state.nodes.tests.state, 'pending', 'not done: it goes again');
  assert.match(bad.state.nodes.tests.feedback, /check failed \(test\): "npm test" exited 1/);
  assert.strictEqual(bad.state.nodes.tests.loops, 1);
  assert.strictEqual(bad.events.find((e) => e.type === 'rejected').check.ok, false);
  const good = E.complete(E.begin(bad.state, 'tests').state, 'tests', { summary: 'fixed', check: { kind: 'test', ok: true } });
  assert.strictEqual(good.state.nodes.tests.state, 'done');
  assert.deepStrictEqual(good.events.find((e) => e.type === 'done').check, { kind: 'test', ok: true });
  const stub = E.complete(s, 'tests', { check: { kind: 'health', ok: false, retry: false, reason: 'health check not configured' } });
  assert.strictEqual(stub.state.nodes.tests.state, 'blocked');
  assert.strictEqual(stub.state.status, 'blocked');
  assert.match(stub.state.nodes.tests.reason, /health check not configured/);
});

test('a failed check on a step with on-reject loops back there', () => {
  let s = make(['- [x] Dev {cap:x}', '- [x] Tests {cap:x check:test on-reject:Dev}']);
  s = E.complete(E.begin(finish(s, 'dev'), 'tests').state, 'tests', { check: { kind: 'test', ok: false, reason: 'red' } }).state;
  assert.deepStrictEqual(states(s), { dev: 'pending', tests: 'pending' });
  assert.match(s.nodes.dev.feedback, /check failed/);
});

test('a step that fails (ok:false) fails the run; resume retries it and only it', () => {
  let s = make(LINEAR);
  s = finish(s, 'a');
  s = E.complete(E.begin(s, 'b').state, 'b', { ok: false, reason: 'exit 1', summary: 'partial' }).state;
  assert.deepStrictEqual([s.status, s.nodes.b.state, s.nodes.b.reason], ['failed', 'failed', 'exit 1']);
  assert.deepStrictEqual(E.next(s).ready, [], 'nothing starts in a failed run');
  assert.throws(() => E.begin(s, 'c'), /the run is failed/);
  const back = E.resume(s).state;
  assert.deepStrictEqual([back.status, states(back)], ['running', { a: 'done', b: 'pending', c: 'pending' }]);
  assert.strictEqual(back.nodes.b.attempts, 1, 'attempts are kept');
  assert.strictEqual(back.nodes.a.attempts, 1, 'a done step is not run again');
  assert.ok(E.resume(s).events.some((e) => e.type === 'retry' && e.node === 'b'));
});

test('resume is only for paused / failed / blocked / interrupted', () => {
  const s = make(LINEAR);
  assert.throws(() => E.resume(s), /a run that is running cannot be resumed/);
  const done = finish(finish(finish(s, 'a'), 'b'), 'c');
  assert.throws(() => E.resume(done), /a run that is done cannot be resumed/);
  assert.throws(() => E.resume(E.abort(s).state), /cancelled cannot be resumed/);
  assert.doesNotThrow(() => E.resume(E.pause(s).state));
  assert.deepStrictEqual(E.RESUMABLE, ['paused', 'failed', 'blocked', 'interrupted']);
  assert.throws(() => E.pause(done), /the run is done/);
});

test('interrupt: in-flight steps go back to pending, finished ones stay; resume continues', () => {
  let s = make(BUILD);
  s = finish(s, 'develop');
  s = E.begin(E.begin(s, 'unit-tests').state, 'integration-tests').state;
  assert.deepStrictEqual(E.next(s).inFlight.sort(), ['integration-tests', 'unit-tests']);
  const i = E.interrupt(s, 'the hub restarted');
  assert.strictEqual(i.state.status, 'interrupted');
  assert.deepStrictEqual(states(i.state), { develop: 'done', 'unit-tests': 'pending', 'integration-tests': 'pending', 'end-to-end-tests': 'pending', review: 'pending' });
  assert.deepStrictEqual(i.events.filter((e) => e.type === 'interrupted' && e.node).map((e) => e.node), ['unit-tests', 'integration-tests']);
  assert.deepStrictEqual(E.next(i.state).ready, []);
  const r = E.resume(i.state).state;
  assert.deepStrictEqual(ready(r), ['unit-tests', 'integration-tests', 'end-to-end-tests']);
  assert.strictEqual(r.nodes.develop.attempts, 1);
  // a run that already stopped is left as it is; a finished one is untouched
  const failed = E.complete(E.begin(make(LINEAR), 'a').state, 'a', { ok: false }).state;
  assert.strictEqual(E.interrupt(failed).state.status, 'failed');
  assert.strictEqual(E.interrupt(E.abort(failed).state).state.status, 'cancelled');
});

test('a question: the step waits (awaiting_answer); the answer re-runs it with the answer in its brief', () => {
  let s = make(LINEAR);
  s = finish(s, 'a');
  s = E.begin(s, 'b').state;
  const q = E.complete(s, 'b', { question: 'Which database?', summary: 'drafted two options' });
  assert.deepStrictEqual([q.state.status, q.state.nodes.b.state, q.state.nodes.b.question], ['awaiting_answer', 'awaiting_answer', 'Which database?']);
  assert.deepStrictEqual(E.next(q.state), { status: 'awaiting_answer', ready: [], inFlight: ['b'], done: false, stopped: false });
  assert.throws(() => E.answer(q.state, 'b', '  '), /an answer is required/);
  const a = E.answer(q.state, 'b', 'Postgres');
  assert.deepStrictEqual([a.state.status, a.state.nodes.b.state, a.state.nodes.b.attempts], ['running', 'running', 2]);
  assert.deepStrictEqual(E.brief(a.state, 'b').answers, [{ question: 'Which database?', answer: 'Postgres' }]);
  assert.strictEqual(a.state.nodes.b.question, null);
  const done = E.complete(a.state, 'b', { summary: 'used Postgres' }).state;
  assert.strictEqual(done.nodes.b.state, 'done');
  // an interrupted question goes back to pending (the agent asks again)
  assert.strictEqual(E.interrupt(q.state).state.nodes.b.state, 'pending');
});

test('replan: new facts re-judge the steps that have not started; started ones keep their state', () => {
  const lines = ['- [x] Spec {cap:x when:size>=standard}', '- [x] Dev {cap:x}', '- [x] Sec {cap:security when:touches=auth}', '- [ ] Off {cap:x}'];
  let s = E.create(nodesOf(...lines), { facts: { size: 'quick' }, mode: 'autopilot' }).state;
  assert.deepStrictEqual(states(s), { spec: 'skipped', dev: 'pending', sec: 'skipped', off: 'skipped' });
  const r = E.replan(s, { size: 'major', touches: 'auth' });
  assert.deepStrictEqual(states(r.state), { spec: 'pending', dev: 'pending', sec: 'pending', off: 'skipped' });
  assert.deepStrictEqual(r.events.filter((e) => e.type === 'activated').map((e) => e.node), ['spec', 'sec']);
  assert.deepStrictEqual(r.state.facts.touches, ['auth']);
  assert.deepStrictEqual(r.state.nodes.sec.deps, ['dev'], 'its place in the line is recomputed');
  // started / done steps are never re-judged
  let t = finish(r.state, 'spec');
  t = E.replan(t, { size: 'quick', touches: [] }).state;
  assert.strictEqual(t.nodes.spec.state, 'done');
  assert.strictEqual(t.nodes.sec.state, 'skipped', 'not started yet → follows the new facts');
  // a disabled step stays disabled whatever the facts
  assert.strictEqual(E.replan(s, { size: 'major' }).state.nodes.off.state, 'skipped');
});

test('startAt: what a step depends on counts as done', () => {
  const t = E.startAt(make(['- [x] Spec {cap:x}', '- [x] Plan {cap:x}', '- [x] Dev {cap:x}', '- [x] Rev {cap:x}']), 'dev');
  assert.deepStrictEqual(states(t.state), { spec: 'done', plan: 'done', dev: 'pending', rev: 'pending' });
  assert.deepStrictEqual(ready(t.state), ['dev']);
  assert.match(t.state.nodes.spec.summary, /before this run/);
  assert.throws(() => E.startAt(E.create(nodesOf('- [ ] Off {cap:x}'), {}).state, 'off'), /is skipped/);
});

test('brief: summaries of the finished steps, in order, bounded', () => {
  let s = make(LINEAR);
  s = E.complete(E.begin(s, 'a').state, 'a', { summary: 'wrote the spec', artifacts: ['specs/login.md'] }).state;
  s = E.complete(E.begin(s, 'b').state, 'b', { summary: 'x'.repeat(5000) }).state;
  const b = E.brief(s, 'c');
  assert.match(b.done, /^- A: wrote the spec \[specs\/login\.md\]\n- B: x+…$/m);
  assert.ok(b.done.length < 1400, `bounded (${b.done.length})`);
  assert.strictEqual(E.brief(s, 'a').done.includes('- A:'), false, 'a step is not briefed with itself');
  assert.strictEqual(E.brief(make(LINEAR), 'a').done, '');
});

test('an empty / all-skipped workflow is done at once; settings are normalised', () => {
  assert.strictEqual(E.create([], {}).state.status, 'done');
  assert.strictEqual(make(['- [ ] A {cap:x}']).status, 'done');
  const s = E.create(nodesOf('- [x] A {cap:x}'), { mode: 'bogus', rigor: 'bogus', facts: { size: 'major' } }).state;
  assert.deepStrictEqual([s.mode, s.rigor, s.facts.size, s.facts.mode, s.facts.rigor], ['semi', 'product', 'major', 'semi', 'product']);
});

test('the log events describe every transition', () => {
  let s = E.create(nodesOf('- [x] A {cap:x}'), { mode: 'autopilot' });
  const log = [...s.events];
  const b = E.begin(s.state, 'a'); log.push(...b.events);
  const c = E.complete(b.state, 'a', { summary: 'ok', artifacts: ['f.md'] }); log.push(...c.events);
  assert.deepStrictEqual(log.map((e) => e.type), ['created', 'started', 'done']);
  assert.deepStrictEqual(log[2].artifacts, ['f.md']);
  assert.strictEqual(log[0].mode, 'autopilot');
});
