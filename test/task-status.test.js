'use strict';
// Task statuses stay true (D91): `spectoflow task`, and the engine's safety net at the edges of the implementation step.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const store = require('../lib/store');
const tasks = require('../lib/tasks');
const taskCli = require('../lib/task-cli');
const flowCli = require('../lib/flow/cli');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const HOME = tmpDir('stf-task-home-');
const PLAN = `# Plan

## Phase 1

- [ ] T-001 First @dev ~quick
- [ ] T-002 Second @dev
  - note: depends on T-001
- [ ] T-003 Third @dev

## Phase 2

- [ ] T-004 Deliver: container and health @ops
`;

function project(mode, { code = true, parallel } = {}) {
  const d = tmpDir('stf-task-');
  if (code) fs.writeFileSync(path.join(d, 'package.json'), '{"scripts":{"test":"node --test"}}');
  const r = spawnSync(process.execPath, [BIN, 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME } });
  assert.strictEqual(r.status, 0, r.stderr);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8'));
  cfg.mode = mode; cfg.workflowReview = 'done';
  if (parallel) cfg.maxParallelTasks = parallel;
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2));
  fs.writeFileSync(path.join(d, 'plans', 'app.md'), PLAN);
  return d;
}
const status = (d, id) => (tasks.list(d).find((t) => t.id === id) || {}).status;
const planText = (d) => fs.readFileSync(path.join(d, 'plans', 'app.md'), 'utf8');
async function sf(d, args) { const lines = []; const code = await flowCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; }
const task = (d, args) => { const lines = []; const code = taskCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };

// ---- the command ------------------------------------------------------------------------------------------------------------------

// What a task's history lines look like (D94) — local time, so the stamp is matched, not compared.
const LOG = (from, to, by, note) => `  - log: \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} ${from} → ${to} @${by}${note ? ' · ' + note : ''}\\n`;
const withoutLogs = (text) => text.split('\n').filter((l) => !/^\s+- log: /.test(l)).join('\n');

test('start moves a task to in progress with ONE line edit (+ its history line); the rest of the plan is byte for byte the same', () => {
  const d = project('semi', { parallel: 5 });
  const r = task(d, ['start', 'T-001', 'T-002', '--by', 'test-agent']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(status(d, 'T-001'), 'in_progress');
  assert.strictEqual(status(d, 'T-002'), 'in_progress');
  assert.strictEqual(withoutLogs(planText(d)), PLAN.replace('- [ ] T-001 First @dev ~quick', '- [ ] T-001 First @dev ~quick %in_progress').replace('- [ ] T-002 Second @dev', '- [ ] T-002 Second @dev %in_progress'));
  assert.match(planText(d), new RegExp('%in_progress\\n' + LOG('todo', 'in_progress', 'test-agent')));
  const hist = store.readPlans(d)[0].phases[0].tasks.find((t) => t.id === 'T-002');
  assert.strictEqual(hist.history.length, 1);
  assert.deepStrictEqual([hist.history[0].from, hist.history[0].to, hist.history[0].by], ['todo', 'in_progress', 'test-agent']);
  assert.deepStrictEqual(hist.comments, ['depends on T-001'], 'a history line is not a comment');
  assert.match(r.out, /T-001: to do → in progress/);
});

test('finish: "to validate" in manual / semi (the user validates), done in autopilot / yolo', () => {
  for (const [mode, want] of [['manual', 'to_validate'], ['semi', 'to_validate'], ['autopilot', 'done'], ['yolo', 'done']]) {
    const d = project(mode);
    task(d, ['start', 'T-001']);
    task(d, ['finish', 'T-001']);
    assert.strictEqual(status(d, 'T-001'), want, mode);
  }
  const d = project('semi');
  task(d, ['T-003', 'review']); // the id may come first; "review" is the same as finish
  assert.strictEqual(status(d, 'T-003'), 'to_validate');
});

test('done in a mode that needs the user\'s validation is NOT done — unless the user said so (--confirmed)', () => {
  const d = project('semi');
  const r = task(d, ['done', 'T-001']);
  assert.strictEqual(status(d, 'T-001'), 'to_validate');
  assert.match(r.out, /the user validates/);
  task(d, ['done', 'T-001', '--confirmed']);
  assert.strictEqual(status(d, 'T-001'), 'done');
  assert.match(planText(d), /- \[x\] T-001 First @dev ~quick\n/);
  const a = project('autopilot');
  task(a, ['done', 'T-002']);
  assert.strictEqual(status(a, 'T-002'), 'done');
});

test('ranges and lists, block with a note, todo, list --json, and the refusals', () => {
  const d = project('semi', { parallel: 5 });
  assert.strictEqual(task(d, ['start', 'T-001..T-003', '--by', 'test-agent']).code, 0);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(d, id)), ['in_progress', 'in_progress', 'in_progress', 'todo']);
  task(d, ['block', 'T-002', '--note', 'waiting for the API key', '--by', 'test-agent']);
  assert.strictEqual(status(d, 'T-002'), 'blocked');
  assert.match(planText(d), new RegExp('- \\[ \\] T-002 Second @dev %blocked\\n  - note: depends on T-001\\n' + LOG('todo', 'in_progress', 'test-agent') + LOG('in_progress', 'blocked', 'test-agent', 'waiting for the API key')));
  task(d, ['todo', 'T-002']);
  assert.strictEqual(status(d, 'T-002'), 'todo');
  const again = task(d, ['start', 'T-001']);
  assert.match(again.out, /already so: T-001/);
  const bad = task(d, ['start', 'T-999', 'T-001..T-004x']);
  assert.strictEqual(bad.code, 1);
  assert.match(bad.out, /no such task: T-999, T-001\.\.T-004x/);
  const j = JSON.parse(task(d, ['list', '--json']).out);
  assert.strictEqual(j.mode, 'semi');
  assert.deepStrictEqual(j.tasks.map((t) => t.id), ['T-001', 'T-002', 'T-003', 'T-004']);
  assert.strictEqual(task(d, ['start']).code, 1, 'which task?');
  assert.strictEqual(task(tmpDir('stf-task-none-'), ['list']).code, 1, 'no project');
});

test('the real binary: spectoflow task, and it is in the help', () => {
  const d = project('semi');
  const r = spawnSync(process.execPath, [BIN, 'task', 'start', 'T-001'], { cwd: d, encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(status(d, 'T-001'), 'in_progress');
  const h = spawnSync(process.execPath, [BIN, 'help'], { encoding: 'utf8' });
  assert.match(h.stdout, /task[\s\S]*start\|finish\|done/);
});

// ---- the safety net: the implementation step moves the plan's tasks by itself --------------------------------------------------

async function toDevelop(d, request = 'build the app') {
  await sf(d, ['next', '--request', request, '--facts', 'type=new,size=standard']);
  await sf(d, ['done', 'brainstorm', '--summary', 'clear']);
  await sf(d, ['next']); await sf(d, ['done', 'spec', '--summary', 'spec']);
  await sf(d, ['next']); // plan: a user gate
  await sf(d, ['flow', 'approve', 'plan']);
  await sf(d, ['next']);
  const r = await sf(d, ['done', 'plan', '--summary', 'plan', '--artifact', 'plans/app.md']);
  assert.strictEqual(r.code, 0, r.out);
  return sf(d, ['next']); // Develop begins
}

test('Develop starts: only the first maxParallelTasks (default 1) to-do tasks go in progress, a dependency and the ops delivery wait, and next says so', async () => {
  const d = project('semi');
  const r = await toDevelop(d);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(d, id)), ['in_progress', 'todo', 'todo', 'todo']);
  assert.match(r.out, /task T-001 is now "in progress"[^\n]*at most 1 at a time[\s\S]*still to do: T-002, T-003/);
  const e = project('semi', { parallel: 3 });
  const r3 = await toDevelop(e);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(e, id)), ['in_progress', 'todo', 'in_progress', 'todo'], 'T-002 depends on the unfinished T-001: it waits, T-003 takes its place');
  assert.match(r3.out, /tasks T-001, T-003 are now "in progress"/);
});

test('Develop done in semi: what the agent ticked by hand becomes "to validate"; a task it never touched goes back to to do', async () => {
  const d = project('semi', { parallel: 3 });
  await toDevelop(d);
  // the agent does what it used to: ticks [x] straight from the in-progress line
  fs.writeFileSync(path.join(d, 'plans', 'app.md'), planText(d).replace('- [ ] T-001 First @dev ~quick %in_progress', '- [x] T-001 First @dev ~quick'));
  const r = await sf(d, ['done', 'develop', '--summary', 'built T-001']);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(d, id)), ['to_validate', 'todo', 'todo', 'todo']);
  assert.match(r.out, /tasks T-001 → to validate \(the user validates them in the dashboard\)/);
  assert.match(r.out, /tasks T-003 were not implemented: back to to do/);
  assert.match(r.out, /2 plan tasks are still to do: T-002, T-003/, 'a reminder, not a refusal');
  assert.match(r.out, /1 task is waiting for your check in the dashboard \(Board → Validate \/ Send back\), or say 'validate T-001'/);
  // the engine's net writes the history too (D94): "@spectoflow" when it starts the step, the step's own hand-off note when it closes it
  const t1 = store.readPlans(d)[0].phases[0].tasks.find((t) => t.id === 'T-001');
  assert.deepStrictEqual(t1.history.map((h) => [h.from, h.to]), [['todo', 'in_progress'], ['done', 'to_validate']], 'the hand-ticked [x] is what the net moved on to "to validate"');
  assert.strictEqual(t1.history[0].by, 'spectoflow');
  assert.ok(t1.history[1].by, 'the second entry says who (the agent the run was told about, else spectoflow)');
  assert.match(t1.history[0].note, /the "Develop" step started/);
  assert.strictEqual(t1.history[1].note, 'built T-001');
  const t3 = store.readPlans(d)[0].phases[0].tasks.find((t) => t.id === 'T-003');
  assert.strictEqual(t3.history[t3.history.length - 1].note, 'not implemented in this step');
});

test('Develop done in autopilot: finished tasks are done directly', async () => {
  const d = project('autopilot', { parallel: 5 });
  await toDevelop(d);
  await sf(d, ['next']);
  task(d, ['finish', 'T-001..T-003']);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003'].map((id) => status(d, id)), ['done', 'done', 'done']);
  const r = await sf(d, ['done', 'develop', '--summary', 'built']);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(d, id)), ['done', 'done', 'done', 'todo']);
});

test('an agent that used `task finish` itself in semi: nothing is moved twice, and a task it started and left open is closed', async () => {
  const d = project('semi');
  await toDevelop(d);
  task(d, ['finish', 'T-001']);
  task(d, ['start', 'T-002']); // the agent starts the next one itself and leaves it open
  const r = await sf(d, ['done', 'develop', '--summary', 'built']);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(status(d, 'T-001'), 'to_validate');
  assert.strictEqual(status(d, 'T-002'), 'to_validate', 'started by the agent and left open: the step is over, it is closed');
  const e = project('semi');
  await toDevelop(e);
  const r2 = await sf(e, ['done', 'develop', '--summary', 'built']);
  assert.strictEqual(status(e, 'T-001'), 'todo', 'started by us, never touched by the agent: back to to do');
  assert.match(r2.out, /still to do: T-001/);
});

test('--task T-002: only that task moves; a run with no plan (a bug fix) touches no statuses', async () => {
  const d = project('semi');
  await sf(d, ['next', '--task', 'T-002', '--facts', 'type=feature,size=quick']);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003'].map((id) => status(d, id)), ['todo', 'in_progress', 'todo']);
  await sf(d, ['done', 'develop', '--summary', 'x']);
  assert.strictEqual(status(d, 'T-001'), 'todo');
  const e = project('semi');
  await sf(e, ['next', '--request', 'fix a crash', '--facts', 'type=bugfix,size=quick']);
  assert.deepStrictEqual(['T-001', 'T-002', 'T-003', 'T-004'].map((id) => status(e, id)), ['todo', 'todo', 'todo', 'todo']);
});

test('the brain, the implement skill and the shims say it, and the brain stays within its cap', () => {
  const brain = fs.readFileSync(path.join(KIT, 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.ok(Buffer.byteLength(brain) <= 12000);
  assert.match(brain, /never tick `\[x\]` by hand[\s\S]*spectoflow task start[\s\S]*spectoflow task finish/);
  assert.match(fs.readFileSync(path.join(KIT, 'templates', 'skills', 'implement', 'SKILL.md'), 'utf8'), /spectoflow task start[\s\S]*spectoflow task finish/);
  assert.match(require('../lib/adapters').REGISTRY ? JSON.stringify(require('../lib/adapters').REGISTRY.map((a) => a.entries)) : '', /spectoflow task start/);
});

test('the permission profiles let a headless agent run the spectoflow commands an extension or a status update needs', () => {
  const perm = fs.readFileSync(path.join(KIT, 'lib', 'permissions.js'), 'utf8');
  for (const c of ['spectoflow dashboard validate', 'spectoflow tab', 'spectoflow task', 'spectoflow skills', 'spectoflow agents']) assert.ok(perm.includes(`'${c}'`), c);
});
