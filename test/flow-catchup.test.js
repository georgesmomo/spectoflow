'use strict';
// A step switched ON after the work was done (D97d): a design step whose place has passed stays out of the run (`enabled-late`), a check / build
// step becomes a catch-up that runs next (steps after it that already finished are `staleAfter`, never re-run), and once the run is finished a catch-up
// RUN holding only that step starts at the next `spectoflow next` — no request needed. Deliver is offered again, never repeated by itself.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseWorkflow } = require('../lib/flow/parse');
const E = require('../lib/flow/engine');
const kind = require('../lib/flow/kind');
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const catchup = require('../lib/flow/catchup');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const nodesOf = (...lines) => { const r = parseWorkflow(lines.join('\n')); assert.deepStrictEqual(r.errors, []); return r.nodes; };
const make = (lines, opts = {}) => E.create(nodesOf(...lines), { mode: 'autopilot', ...opts }).state;
const finish = (s, id) => { s = E.begin(s, id).state; return E.complete(s, id, { summary: `${id} done` }).state; };
const ready = (s) => E.next(s).ready.map((r) => r.id);
const sync = (s, ...lines) => E.syncWorkflow(s, nodesOf(...lines));

// ---- the kinds ---------------------------------------------------------------------------------------------------------

test('kind: design steps are told by capability, not by name; everything else — a step with no capability too — checks or builds', () => {
  for (const cap of ['intake', 'research', 'analysis', 'architecture', 'planning', 'design']) assert.strictEqual(kind.kindOf({ cap, name: 'Whatever' }), 'design', cap);
  for (const cap of ['implementation', 'testing', 'security', 'quality', 'operations', 'governance', null]) assert.strictEqual(kind.kindOf({ cap, name: 'Spec' }), 'check', String(cap));
  assert.strictEqual(kind.isDeliver({ cap: 'operations' }), true);
  assert.strictEqual(kind.isDeliver({ cap: 'testing', skill: 'write-tests' }), false);
});

// ---- in a run that goes on ------------------------------------------------------------------------------------------------

const DESIGN_OFF = ['- [ ] Analysis (optional) {cap:analysis}', '- [x] Spec {cap:intake}', '- [x] Develop {cap:implementation}', '- [x] Review {cap:quality}'];
const DESIGN_ON = DESIGN_OFF.map((l) => l.replace('- [ ] Analysis', '- [x] Analysis'));

test('a design step switched on after its place has passed stays skipped (enabled-late) and the run goes on in order; said once', () => {
  let s = make(DESIGN_OFF);
  assert.strictEqual(s.nodes.analysis.skip.code, 'disabled');
  s = finish(s, 'spec');
  const r = sync(s, ...DESIGN_ON);
  assert.deepStrictEqual(r.events.map((e) => e.type), ['step-enabled-late']);
  s = r.state;
  assert.strictEqual(s.nodes.analysis.state, 'skipped');
  assert.strictEqual(s.nodes.analysis.skip.code, 'enabled-late');
  assert.match(s.nodes.analysis.skip.reason, /next request/);
  assert.strictEqual(s.nodes.analysis.enabled, true);
  assert.deepStrictEqual(ready(s), ['develop'], 'nothing replays out of order');
  // nothing more happens at the next sync, nor at a re-plan: the step stays out of THIS run
  assert.deepStrictEqual(sync(s, ...DESIGN_ON).events, []);
  const re = E.replan(s, { size: 'major' }, { nodes: nodesOf(...DESIGN_ON) });
  assert.strictEqual(re.state.nodes.analysis.state, 'skipped');
  assert.strictEqual(re.state.nodes.analysis.skip.code, 'enabled-late');
  // the run completes without it
  s = finish(finish(s, 'develop'), 'review');
  assert.strictEqual(s.status, 'done');
});

test('a design step switched on BEFORE its place has passed joins the run as always (no late flag)', () => {
  const s = make(DESIGN_OFF);
  const r = sync(s, ...DESIGN_ON);
  assert.deepStrictEqual(r.events.map((e) => e.type), ['workflow-synced', 'activated']);
  assert.strictEqual(r.state.nodes.analysis.state, 'pending');
  assert.deepStrictEqual(ready(r.state), ['analysis']);
});

const BUILD_OFF = [
  '- [x] Develop {cap:implementation}',
  '- [x] Unit tests {cap:testing needs:Develop}',
  '- [ ] End-to-end tests (optional) {cap:testing needs:Develop}',
  '- [x] Review {cap:quality needs:"Unit tests,End-to-end tests"}',
  '- [x] Deliver (optional) {cap:operations skill:deploy needs:Review profile:deliver}',
  '- [x] Docs (optional) {cap:documentation needs:Develop}',
];
const BUILD_ON = BUILD_OFF.map((l) => l.replace('- [ ] End-to-end', '- [x] End-to-end'));

test('a check step switched on after its place has passed becomes a catch-up that runs next; what finished after it is stale, never re-run', () => {
  let s = make(BUILD_OFF);
  s = finish(finish(finish(finish(s, 'develop'), 'unit-tests'), 'review'), 'deliver');
  assert.strictEqual(s.nodes['end-to-end-tests'].skip.code, 'disabled');
  const r = sync(s, ...BUILD_ON);
  assert.deepStrictEqual(r.events.map((e) => e.type), ['step-catch-up']);
  assert.deepStrictEqual(r.events[0].stale, ['review', 'deliver']);
  s = r.state;
  const e2e = s.nodes['end-to-end-tests'];
  assert.strictEqual(e2e.state, 'pending');
  assert.strictEqual(e2e.catchUp, true);
  assert.deepStrictEqual(s.nodes.review.staleAfter, ['end-to-end-tests']);
  assert.deepStrictEqual(s.nodes.deliver.staleAfter, ['end-to-end-tests']);
  assert.strictEqual(s.nodes['unit-tests'].staleAfter, undefined, 'a step BEFORE its place is not stale');
  assert.strictEqual(s.nodes.review.state, 'done', 'never re-run automatically');
  assert.deepStrictEqual(ready(s).sort(), ['docs', 'end-to-end-tests'], 'it runs next: its own needs (Develop) are done');
  assert.strictEqual(s.status, 'running');
  // the run is only done once the catch-up is
  s = finish(s, 'docs');
  assert.strictEqual(s.status, 'running');
  // Deliver ran before: a new delivery is OFFERED once the catch-up is done — never started by the engine
  assert.deepStrictEqual(catchup.redeliver(null, s), []);
  s = finish(s, 'end-to-end-tests');
  assert.strictEqual(s.status, 'done');
  assert.strictEqual(s.nodes.deliver.state, 'done');
  assert.deepStrictEqual(catchup.redeliver(null, s), [{ step: 'deliver', name: 'Deliver', because: ['End-to-end tests'] }]);
});

test('a check step switched on before anything that follows it has started is a plain step (no catch-up, nothing stale)', () => {
  let s = make(BUILD_OFF);
  s = finish(s, 'develop');
  const r = sync(s, ...BUILD_ON);
  assert.deepStrictEqual(r.events.map((e) => e.type), ['workflow-synced', 'activated']);
  assert.strictEqual(r.state.nodes['end-to-end-tests'].catchUp, undefined);
  assert.deepStrictEqual(ready(r.state).sort(), ['docs', 'end-to-end-tests', 'unit-tests']);
});

test('a catch-up step the facts skip (its `when` does not hold) is not a catch-up', () => {
  const off = ['- [x] Develop {cap:implementation}', '- [ ] Security review (optional) {cap:security needs:Develop when:touches=auth}', '- [x] Review {cap:quality needs:"Develop,Security review"}', '- [x] Docs {cap:documentation needs:Review}'];
  let s = make(off, { facts: { size: 'quick' } });
  s = finish(finish(s, 'develop'), 'review');
  const r = E.syncWorkflow(s, nodesOf(...off.map((l) => l.replace('- [ ]', '- [x]'))));
  assert.strictEqual(r.state.nodes['security-review'].state, 'skipped');
  assert.strictEqual(r.state.nodes['security-review'].catchUp, undefined);
  assert.strictEqual(r.state.nodes.review.staleAfter, undefined);
});

test('a rejection that sends the work back clears what was stale: it runs again anyway', () => {
  const lines = ['- [x] Develop {cap:implementation}', '- [x] Unit tests {cap:testing needs:Develop}', '- [ ] End-to-end tests (optional) {cap:testing needs:Develop}', '- [x] Review {cap:quality needs:"Unit tests,End-to-end tests" on-reject:Develop max:3}', '- [x] Docs {cap:documentation needs:Review}'];
  let s = make(lines);
  s = finish(finish(s, 'develop'), 'unit-tests');
  s = E.begin(s, 'review').state;
  s = sync(s, ...lines.map((l) => l.replace('- [ ]', '- [x]'))).state;
  assert.strictEqual(s.nodes['end-to-end-tests'].catchUp, true);
  s = E.complete(s, 'review', { rejected: 'defect' }).state;
  assert.strictEqual(s.nodes.review.state, 'pending');
  assert.strictEqual(s.nodes.develop.state, 'pending');
});

// ---- the CLI, in a real project ------------------------------------------------------------------------------------------------

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const HOME = tmpDir('stf-cu-home-');
let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-cu-base-');
  fs.mkdirSync(path.join(BASE, 'src')); fs.writeFileSync(path.join(BASE, 'src', 'index.js'), '');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME } });
  assert.strictEqual(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(BASE, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node tests.js\n');
  fs.writeFileSync(path.join(BASE, 'tests.js'), 'process.exit(0);');
  return BASE;
}
function project({ workflow } = {}) {
  const d = tmpDir('stf-cu-');
  fs.cpSync(base(), d, { recursive: true });
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode: 'autopilot' }));
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  return d;
}
async function sf(d, ...args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const E2E = 'End-to-end tests';
const wfPath = (d) => path.join(d, '.spectoflow', 'workflow.md');
const tick = (d, name, on = true) => fs.writeFileSync(wfPath(d), fs.readFileSync(wfPath(d), 'utf8').replace(new RegExp(`^- \\[[ x]\\] ${name}\\b`, 'm'), `- [${on ? 'x' : ' '}] ${name}`));
const ctx = () => ({ emit: () => {} });
async function runToDone(d) {
  await sf(d, 'next', '--request', 'fix the login redirect', '--facts', 'size=quick,type=bugfix');
  await sf(d, 'done', 'develop', '--summary', 'fixed');
  await sf(d, 'next');
  await sf(d, 'done', 'unit-tests', '--summary', 'tests');
  await sf(d, 'next');
  const last = await sf(d, 'done', 'review', '--summary', 'ok');
  assert.match(last.out, /All steps are done/);
}

test('a run finished with E2E off, E2E switched on after: `next` (no request) starts a catch-up run with only that step; not repeated once done', async () => {
  const d = project();
  await runToDone(d);
  assert.strictEqual((await sf(d, 'next')).code, 1, 'nothing switched on: no run, as before');
  // the dashboard's toggle says what happens to work already done
  const t = await ops['workflow.toggle'](d, { name: E2E }, ctx());
  assert.strictEqual(t.enabled, true);
  assert.deepStrictEqual(t.catchUp, { step: E2E, mode: 'next-turn', steps: [E2E] });
  // …and the dashboard's run view says it applies at the next agent turn, not "switched off"
  const ov = flow.overview(d).run;
  assert.deepStrictEqual(ov.catchUpPending, ['end-to-end-tests']);
  assert.strictEqual(ov.nodes['end-to-end-tests'].whyCode, 'catch-up-pending');
  // no request needed: the next `next` starts the catch-up
  const n = await sf(d, 'next', '--json');
  assert.strictEqual(n.code, 0, n.out);
  const j = n.json();
  assert.deepStrictEqual(j.ready, ['end-to-end-tests']);
  assert.strictEqual(j.catchUp.run, true);
  assert.deepStrictEqual(j.catchUp.steps, [E2E]);
  assert.match(j.catchUp.say, /End-to-end tests was switched on after the last run: running it now as a catch-up/);
  assert.deepStrictEqual(j.run.steps.map((s) => s.id), ['end-to-end-tests'], 'a run of one step, nothing else');
  assert.match(j.run.request, /^Catch-up: End-to-end tests/);
  const s = flow.load(d, flow.active(d, 'agent').id);
  assert.strictEqual(s.catchUpRun, true);
  assert.ok(flow.runs.log(d, s.runId).some((e) => e.type === 'step-catch-up' && e.node === 'end-to-end-tests'));
  const text = (await sf(d, 'next')).out;
  assert.match(text, /Catch-up|catch-up/);
  const fin = await sf(d, 'done', 'end-to-end-tests', '--summary', 'e2e written and green');
  assert.match(fin.out, /All steps are done/);
  // done: it does not start again
  assert.strictEqual((await sf(d, 'next')).code, 1);
  assert.strictEqual(catchup.pending(d), null);
  assert.strictEqual(flow.overview(d).run.catchUpPending, undefined);
  // the Board's view of the finished catch-up is the whole pipeline with the catch-up step ticked — not "1 of 1 steps done" with everything else dim
  const shown = flow.overview(d).run;
  assert.strictEqual(shown.nodes.review.state, 'done');
  assert.strictEqual(shown.nodes['end-to-end-tests'].state, 'done');
  assert.ok(shown.order.length > 1 && shown.catchUpRun === true);
});

test('`spectoflow workflow enable` after a finished run does the same as the toggle: the next `next` starts the catch-up', async () => {
  const d = project();
  await runToDone(d);
  const r = spawnSync('node', [BIN, 'workflow', 'enable', 'End-to-end tests'], { cwd: d, encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME, NO_COLOR: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /switched on End-to-end tests/);
  assert.match(r.stdout, /End-to-end tests will run for the current code at your agent's next turn/);
  const n = (await sf(d, 'next', '--json')).json();
  assert.strictEqual(n.catchUp.run, true);
  assert.deepStrictEqual(n.ready, ['end-to-end-tests']);
});

test('a request wins over a pending catch-up: the new run simply has the step (no catch-up run first)', async () => {
  const d = project();
  await runToDone(d);
  tick(d, E2E);
  const n = await sf(d, 'next', '--request', 'add a CSV export', '--facts', 'size=quick,type=feature', '--json');
  const j = n.json();
  assert.strictEqual(j.catchUp, undefined);
  assert.ok(j.run.steps.some((s) => s.id === 'end-to-end-tests' && s.state !== 'skipped'));
});

test('a design step switched on after a finished run is for the next request: the toggle says so and no catch-up run starts', async () => {
  const d = project();
  await runToDone(d);
  tick(d, 'Analysis', false);
  const t = await ops['workflow.toggle'](d, { name: 'Analysis' }, ctx());
  assert.strictEqual(t.enabled, true);
  assert.deepStrictEqual(t.catchUp, { step: 'Analysis', mode: 'next-request' });
  assert.strictEqual((await sf(d, 'next')).code, 1);
});

test('in a live run: E2E switched on after Review started → a catch-up in the run; `next` says so (and the other steps are not repeated); done ends the run', async () => {
  const d = project();
  await sf(d, 'next', '--request', 'fix the login redirect', '--facts', 'size=quick,type=bugfix');
  await sf(d, 'done', 'develop', '--summary', 'fixed');
  await sf(d, 'next');
  await sf(d, 'done', 'unit-tests', '--summary', 'tests');
  await sf(d, 'next'); // Review runs now
  const t = await ops['workflow.toggle'](d, { name: E2E }, ctx());
  assert.deepStrictEqual(t.catchUp, { step: E2E, mode: 'in-run' });
  const n = await sf(d, 'next', '--json');
  const j = n.json();
  assert.strictEqual(j.catchUp.run, false);
  assert.deepStrictEqual(j.catchUp.steps, ['end-to-end-tests']);
  assert.match(j.catchUp.items[0].say, /End-to-end tests was switched on after the run had moved on/);
  assert.ok(j.ready.includes('end-to-end-tests'));
  assert.deepStrictEqual(j.workflowChanged, undefined, 'it is not announced as a plain sync');
  const st = (await sf(d, 'flow', 'status')).out;
  assert.match(st, /end-to-end-tests.*catch-up/);
  await sf(d, 'done', 'review', '--summary', 'ok');
  const fin = await sf(d, 'done', 'end-to-end-tests', '--summary', 'green');
  assert.match(fin.out, /All steps are done/);
});

test('in a live run: a design step switched on after its place → skipped for this run; `next` says it ONCE', async () => {
  const wf = '# w\n- [ ] Analysis (optional) {cap:analysis skill:analyze-requirements}\n- [x] Spec {cap:intake skill:write-spec}\n- [x] Develop {cap:implementation skill:implement}\n';
  const d = project({ workflow: wf });
  await sf(d, 'next', '--request', 'x', '--facts', 'size=standard,type=feature');
  await sf(d, 'done', 'spec', '--summary', 'spec');
  tick(d, 'Analysis');
  const n = await sf(d, 'next', '--json');
  const j = n.json();
  assert.deepStrictEqual(j.enabledLate.map((x) => x.step), ['analysis']);
  assert.match(j.enabledLate[0].say, /Analysis was switched on after its place in this run had passed, so it will run with your next request/);
  assert.deepStrictEqual(j.ready, ['develop']);
  const again = (await sf(d, 'next', '--json')).json();
  assert.strictEqual(again.enabledLate, undefined, 'said once');
  const s = flow.load(d, flow.active(d, 'agent').id);
  assert.strictEqual(s.nodes.analysis.skip.code, 'enabled-late');
  assert.ok(flow.runs.log(d, s.runId).some((e) => e.type === 'step-enabled-late' && e.node === 'analysis'));
  const shown = flow.overview(d).run.nodes.analysis;
  assert.strictEqual(shown.whyCode, 'enabled-late');
});

test('Deliver that already ran is OFFERED again after a catch-up run — never started by it', async () => {
  const d = project();
  // a finished run that delivered: a hand-made workflow with a Deliver step that needs no environment
  fs.writeFileSync(wfPath(d), '# w\n- [x] Develop {cap:implementation skill:implement}\n- [ ] End-to-end tests (optional) {cap:testing skill:write-e2e-tests needs:Develop}\n- [x] Ship (optional) {cap:operations skill:deploy needs:Develop profile:deliver}\n');
  await sf(d, 'next', '--request', 'x', '--facts', 'size=quick,type=feature');
  await sf(d, 'done', 'develop', '--summary', 'd');
  await sf(d, 'next');
  const last = await sf(d, 'done', 'ship', '--summary', 'delivered');
  assert.match(last.out, /All steps are done/);
  tick(d, E2E);
  const n = (await sf(d, 'next', '--json')).json();
  assert.strictEqual(n.catchUp.run, true);
  const fin = await sf(d, 'done', 'end-to-end-tests', '--summary', 'green', '--json');
  const j = fin.json();
  assert.strictEqual(j.redeliver.length, 1);
  assert.strictEqual(j.redeliver[0].name, 'Ship');
  assert.deepStrictEqual(j.redeliver[0].because, [E2E]);
  assert.strictEqual(j.redeliver[0].command, 'spectoflow deliver');
  assert.strictEqual(flow.load(d, flow.runs.latest(d).id).order.includes('ship'), false, 'the catch-up run does not hold Deliver');
});
