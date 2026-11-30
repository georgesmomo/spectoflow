'use strict';
// The owner's third real test (D95a): a step ticked in the dashboard installs its module; a step switched on or off while a run goes on joins
// or leaves it before it starts; a re-plan with new facts prepares steps like a start does; `next "text"` starts a run; a project with code
// whose last run is done starts a fresh feature run. Every page is back in a core project's navigation (test/costs-nav.test.js).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const modules = require('../lib/modules');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const HOME = tmpDir('stf-sync-home-');
const ENV = { ...process.env, SPECTOFLOW_HOME: HOME, NO_COLOR: '1' };

let BASE = null;
function project(cfg = {}) {
  if (!BASE) {
    BASE = tmpDir('stf-sync-base-');
    const r = spawnSync('node', [BIN, 'init', BASE, '--agent=claude'], { encoding: 'utf8', env: ENV });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  const d = tmpDir('stf-sync-');
  fs.cpSync(BASE, d, { recursive: true });
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), ...cfg }, null, 2));
  return d;
}
const cfgOf = (d) => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
const stepOn = (d, name) => new RegExp(`^- \\[x\\] ${name}\\b`, 'm').test(fs.readFileSync(path.join(d, '.spectoflow', 'workflow.md'), 'utf8'));
async function sf(d, args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const ctx = (extra = {}) => ({ emit: () => {}, ...extra });
const E2E = 'End-to-end tests';
const stateOf = (d) => flow.load(d, flow.active(d, 'agent').id);

// ---- 1. the toggle installs the module -------------------------------------------------------------------------------------

test('workflow.toggle ON for a step whose module is missing installs the module, says so, and the step resolves', async () => {
  const d = project();
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('e2e'));
  const before = (await ops['project.read'](d)).workflow.find((s) => s.name === E2E);
  assert.strictEqual(before.enabled, false);
  assert.strictEqual(before.moduleMissing, 'e2e', 'the drawer can say "Enable step (installs …)"');
  assert.match(before.moduleLabel, /Playwright browser tests/);
  const r = await ops['workflow.toggle'](d, { name: E2E }, ctx());
  assert.strictEqual(r.enabled, true);
  assert.deepStrictEqual(r.installed.map((m) => m.name), ['e2e']);
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'skills', 'write-e2e-tests', 'SKILL.md')));
  assert.ok(modules.selection(cfgOf(d)).modules.includes('e2e'));
  assert.strictEqual(stepOn(d, E2E), true);
  const after = (await ops['project.read'](d)).workflow.find((s) => s.name === E2E);
  assert.strictEqual(after.moduleMissing, undefined);
  // switching it off again is a plain toggle: nothing installed, nothing removed
  const off = await ops['workflow.toggle'](d, { name: E2E }, ctx());
  assert.deepStrictEqual({ enabled: off.enabled, installed: off.installed }, { enabled: false, installed: [] });
  assert.strictEqual(stepOn(d, E2E), false);
});

test('workflow.toggle: a step already ticked but whose module is missing (the owner\'s case) gets its module instead of being switched off', async () => {
  const d = project();
  const wf = path.join(d, '.spectoflow', 'workflow.md');
  fs.writeFileSync(wf, fs.readFileSync(wf, 'utf8').replace(`- [ ] ${E2E}`, `- [x] ${E2E}`));
  assert.strictEqual((await ops['project.read'](d)).workflow.find((s) => s.name === E2E).moduleMissing, 'e2e');
  const r = await ops['workflow.toggle'](d, { name: E2E }, ctx());
  assert.strictEqual(r.enabled, true);
  assert.deepStrictEqual(r.installed.map((m) => m.name), ['e2e']);
  assert.strictEqual(stepOn(d, E2E), true, 'still on');
});

test('workflow.toggle from a remote caller: a step that needs a module is refused with a clear message, nothing changes; a step with its module toggles', async () => {
  const d = project();
  await assert.rejects(() => ops['workflow.toggle'](d, { name: E2E }, ctx({ remote: true })), (e) => e.status === 403 && /module, which is not installed/.test(e.message) && /spectoflow add e2e/.test(e.message));
  assert.strictEqual(stepOn(d, E2E), false);
  assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'skills', 'write-e2e-tests')));
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('e2e'));
  const r = await ops['workflow.toggle'](d, { name: 'Unit tests' }, ctx({ remote: true })); // already on, its skill is in the core: a plain toggle
  assert.deepStrictEqual({ enabled: r.enabled, installed: r.installed }, { enabled: false, installed: [] });
  assert.strictEqual(stepOn(d, 'Unit tests'), false);
});

// ---- 2. a step switched on during a run joins it ---------------------------------------------------------------------------

test('a step switched on in the dashboard before it starts joins the run at the next `next`, with a log event; one already done is never touched', async () => {
  const d = project();
  const a = await sf(d, ['next', '--request', 'add a CSV export', '--facts', 'size=standard,type=feature']);
  assert.strictEqual(a.code, 0, a.out);
  const s0 = stateOf(d);
  assert.strictEqual(s0.nodes['end-to-end-tests'].state, 'skipped');
  assert.strictEqual(s0.nodes['end-to-end-tests'].skip.code, 'disabled');
  // what the dashboard shows right now already follows the file once the owner ticks it
  await ops['workflow.toggle'](d, { name: E2E }, ctx());
  const shown = flow.overview(d).run.nodes['end-to-end-tests'];
  assert.strictEqual(shown.state, 'pending', 'the dashboard shows the step as upcoming, not skipped');
  assert.strictEqual(stateOf(d).nodes['end-to-end-tests'].state, 'skipped', 'viewing writes nothing');
  const doneBefore = Object.values(s0.nodes).filter((n) => n.state === 'running' || n.state === 'done').map((n) => [n.id, n.state]);
  const b = await sf(d, ['next', '--json']);
  const s1 = stateOf(d);
  assert.strictEqual(s1.nodes['end-to-end-tests'].state, 'pending');
  assert.strictEqual(s1.nodes['end-to-end-tests'].skip, null);
  for (const [id, st] of doneBefore) assert.strictEqual(s1.nodes[id].state, st, `${id} untouched`);
  assert.deepStrictEqual(b.json().workflowChanged, [{ step: 'end-to-end-tests', change: 'enabled in workflow.md during the run' }]);
  const log = flow.runs.log(d, s1.runId, { limit: 100 });
  assert.ok(log.some((e) => e.type === 'workflow-synced' && e.node === 'end-to-end-tests' && /enabled in workflow\.md during the run/.test(e.note)));
  // a second `next` with nothing new changes nothing and logs nothing more
  const n0 = log.length;
  await sf(d, ['next']);
  assert.strictEqual(flow.runs.log(d, s1.runId, { limit: 100 }).length, n0);
});

test('a step switched OFF before it starts leaves the run; a step that is running or done does not', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'add a CSV export', '--facts', 'size=standard,type=feature']);
  const s0 = stateOf(d);
  const running = s0.order.find((id) => s0.nodes[id].state === 'running');
  assert.ok(running, 'a step runs');
  const wf = path.join(d, '.spectoflow', 'workflow.md');
  let text = fs.readFileSync(wf, 'utf8');
  text = text.replace(/^- \[x\] Review\b/m, '- [ ] Review').replace(new RegExp(`^- \\[x\\] ${s0.nodes[running].name}\\b`, 'm'), `- [ ] ${s0.nodes[running].name}`);
  fs.writeFileSync(wf, text);
  await sf(d, ['next']);
  const s1 = stateOf(d);
  assert.strictEqual(s1.nodes.review.state, 'skipped');
  assert.match(s1.nodes.review.skip.reason, /switched off in workflow\.md/);
  assert.strictEqual(s1.nodes[running].state, 'running', 'a step in flight is never changed');
  assert.ok(flow.runs.log(d, s1.runId, { limit: 100 }).some((e) => e.type === 'workflow-synced' && e.node === 'review' && /switched off in workflow\.md during the run/.test(e.note)));
});

test('a finished run is not rewritten when workflow.md changes', async () => {
  const d = project();
  const s = flow.startRun(d, { request: 'x', facts: 'size=quick,type=bugfix', driver: 'agent' }).state;
  flow.abort(d, s.runId, 'test');
  await ops['workflow.toggle'](d, { name: E2E }, ctx());
  const view = flow.overview(d).run;
  assert.strictEqual(view.nodes['end-to-end-tests'].state, 'skipped');
});

// ---- 3. a re-plan prepares steps like a start -------------------------------------------------------------------------------

test('next --facts target=local after the run began (a re-plan): Deliver is prepared — devops installed, step switched on, in the run, and said', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'a budget app', '--facts', 'size=major,type=new']);
  assert.strictEqual(stateOf(d).nodes.deliver.state, 'skipped');
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('devops'));
  const r = await sf(d, ['next', '--facts', 'target=local', '--json']);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(r.json().switchedOn, { enabled: ['Deliver'], installed: ['devops'] });
  assert.ok(modules.selection(cfgOf(d)).modules.includes('devops'));
  assert.strictEqual(stepOn(d, 'Deliver'), true);
  const s = stateOf(d);
  assert.notStrictEqual(s.nodes.deliver.state, 'skipped', 'Deliver joined the run');
  const text = (await sf(d, ['next', '--facts', 'target=local'])).out;
  assert.ok(!/Off, but this request calls for it/.test(text));
});

test('a re-plan does not prepare anything when the owner chose to be asked (workflowAutoEnable off, review done)', async () => {
  const d = project({ workflowReview: 'done', workflowAutoEnable: false });
  await sf(d, ['next', '--request', 'x', '--facts', 'size=major,type=new']);
  const r = await sf(d, ['next', '--facts', 'target=local', '--json']);
  assert.strictEqual(r.json().switchedOn, undefined);
  assert.strictEqual(stepOn(d, 'Deliver'), false);
});

// ---- 4. `next "text"` ----------------------------------------------------------------------------------------------------------

test('spectoflow next "<text>" starts a run (the text is the request); --request still works; with a run in progress the text is not a new request', async () => {
  const d = project();
  const r = await sf(d, ['next', 'ajouter un export CSV', '--facts', 'size=standard,type=feature']);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(stateOf(d).request, 'ajouter un export CSV');
  const runId = stateOf(d).runId;
  const again = await sf(d, ['next', 'something else']);
  assert.strictEqual(stateOf(d).runId, runId, 'no second run');
  assert.match(again.out, /a run is already in progress — "something else" was not taken as a new request/);
});

test('no run and no text: the error names the positional form', async () => {
  const d = project();
  const lines = [];
  const code = await cli.main(['next'], { cwd: d, out: (l) => lines.push(l) });
  assert.notStrictEqual(code, 0);
  assert.match(lines.join('\n'), /spectoflow next "<what the user asked>"/);
});

// ---- 6. a new request after a finished run ------------------------------------------------------------------------------------

test('a project with code whose last run is done: next --request "<new feature>" starts a fresh run, type=feature, Brainstorm / Spec / Plan / Develop active', async () => {
  const d = project();
  fs.mkdirSync(path.join(d, 'src'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'app.js'), 'module.exports = () => 1;\n');
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node -e 0' } }));
  const first = flow.startRun(d, { request: 'first thing', facts: 'size=quick,type=bugfix', driver: 'agent' }).state;
  flow.abort(d, first.runId, 'the first run ended');
  assert.strictEqual(flow.active(d, 'agent'), null);
  const r = await sf(d, ['next', '--request', 'add a CSV export', '--json']);
  assert.strictEqual(r.code, 0, r.out);
  const j = r.json();
  assert.notStrictEqual(j.run.runId, first.runId, 'a fresh run');
  assert.strictEqual(j.run.facts.type, 'feature');
  assert.strictEqual(j.run.facts.size, 'standard');
  const by = Object.fromEntries(j.run.steps.map((s) => [s.id, s.state]));
  for (const id of ['brainstorm', 'spec', 'plan', 'develop']) assert.notStrictEqual(by[id], 'skipped', `${id} is part of the run`);
  assert.ok(j.assumed.some((x) => x.fact === 'type' && x.value === 'feature'));
});
