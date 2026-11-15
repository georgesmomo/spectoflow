'use strict';
// D95b: how many tasks are in progress at once (maxParallelTasks), and "your turn" — what a person needs to validate a task.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync, execFileSync } = require('node:child_process');
const { allowRunners } = require('./helpers/allow-runners');
const { tmpDir } = require('./helpers/tmp');
const store = require('../lib/store');
const tasks = require('../lib/tasks');
const taskCli = require('../lib/task-cli');
const flowCli = require('../lib/flow/cli');
const validate = require('../lib/validate');
const { ops, OpError } = require('../lib/dashboard/ops');
const { ROUTES } = require('../lib/dashboard/routes');
const isolation = require('../lib/dashboard/isolation');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const HOME = process.env.SPECTOFLOW_HOME || tmpDir('stf-tlv-home-');
const PLAN = `# Plan

Spec: specs/app.md

## Phase 1

- [ ] T-001 First REQ-001 @dev ~quick
- [ ] T-002 Second REQ-002 @dev
  - note: depends on T-001
- [ ] T-003 Third @dev
- [ ] T-004 Fourth @dev

## Phase 2

- [ ] T-005 Deliver: container and health @ops
`;
const SPEC = `# App

## Requirements
- **REQ-001** The app MUST let a user add a todo.
- **REQ-002** The app SHOULD keep todos after a reload.

## Scenarios
### REQ-001 — add
- Given an empty list
- When I type "milk" and press Enter
- Then "milk" appears in the list

### REQ-002 — persist
- Given a todo exists
- When I reload the page
- Then the todo is still there
`;

function project(mode = 'semi', cfgPatch = {}) {
  const d = tmpDir('stf-tlv-');
  fs.writeFileSync(path.join(d, 'package.json'), '{"scripts":{"test":"node --test","start":"node server.js"}}');
  const r = spawnSync(process.execPath, [BIN, 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME } });
  assert.strictEqual(r.status, 0, r.stderr);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const cfg = { ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode, workflowReview: 'done', ...cfgPatch };
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2));
  fs.mkdirSync(path.join(d, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(d, 'plans', 'app.md'), PLAN);
  fs.writeFileSync(path.join(d, 'specs', 'app.md'), SPEC);
  return d;
}
const status = (d, id) => (tasks.list(d).find((t) => t.id === id) || {}).status;
const task = (d, args) => { const lines = []; const code = taskCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };
async function sf(d, args) { const lines = []; const code = await flowCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; }
const ctx = (extra) => { const events = []; return { emit: (e) => events.push(e), events, ...extra }; };

// ---- the limit ----------------------------------------------------------------------------------------------------------------

test('maxParallelTasks: absent, invalid or zero = 1; an integer >= 1 is kept; settings.save validates it (local and remote alike)', async () => {
  const d = project();
  assert.strictEqual(tasks.maxParallel(d), 1);
  for (const bad of [0, -2, 1.5, '3', null, 999]) { fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ ...store.readConfig(d), maxParallelTasks: bad })); assert.strictEqual(tasks.maxParallel(d), 1, String(bad)); }
  await ops['settings.save'](d, { maxParallelTasks: 3 }, ctx());
  assert.strictEqual(store.readConfig(d).maxParallelTasks, 3);
  assert.strictEqual(tasks.maxParallel(d), 3);
  await ops['settings.save'](d, { maxParallelTasks: 0 }, ctx());
  await ops['settings.save'](d, { maxParallelTasks: 2.5 }, ctx());
  await ops['settings.save'](d, { maxParallelTasks: '4' }, ctx());
  assert.strictEqual(store.readConfig(d).maxParallelTasks, 3, 'an invalid value changes nothing');
  await ops['settings.save'](d, { maxParallelTasks: 2 }, ctx({ remote: true }));
  assert.strictEqual(store.readConfig(d).maxParallelTasks, 2, 'a throttle, not governance: a member with settings rights may set it');
  const p = await ops['project.read'](d, {}, ctx());
  assert.strictEqual(p.maxParallelTasks, 2);
});

test('task start refuses beyond the limit: a clear message, exit 1, --json code "limit" — and changes nothing', () => {
  const d = project();
  assert.strictEqual(task(d, ['start', 'T-001']).code, 0);
  const r = task(d, ['start', 'T-003']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /1 task already in progress \(limit 1, config maxParallelTasks\): finish one first — spectoflow task finish T-001/);
  assert.strictEqual(status(d, 'T-003'), 'todo');
  const j = JSON.parse(task(d, ['start', 'T-003', '--json']).out);
  assert.deepStrictEqual([j.ok, j.code, j.limit, j.inProgress], [false, 'limit', 1, ['T-001']]);
  assert.strictEqual(task(d, ['start', 'T-001', '--json']).code, 0, 'a task already in progress is not "one more"');
  // several ids in one call: all or nothing
  const e = project('semi', { maxParallelTasks: 2 });
  const many = task(e, ['start', 'T-001', 'T-003', 'T-004']);
  assert.strictEqual(many.code, 1);
  assert.match(many.out, /start at most 2 more, not 3/);
  assert.deepStrictEqual(['T-001', 'T-003', 'T-004'].map((id) => status(e, id)), ['todo', 'todo', 'todo']);
  assert.strictEqual(task(e, ['start', 'T-001', 'T-003']).code, 0);
  assert.strictEqual(task(e, ['start', 'T-004']).code, 1);
});

test('task finish names the next task to start: plan order, a dependency waits, the delivery (owner ops) never, nothing when the limit is reached', () => {
  const d = project();
  task(d, ['start', 'T-001']);
  const r = task(d, ['finish', 'T-001', '--note', 'done; check the add form']);
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /Next: spectoflow task start T-002 — Second REQ-002/, 'T-001 is implemented ("to validate" counts): T-002 may start');
  assert.strictEqual(JSON.parse(task(d, ['finish', 'T-001', '--json']).out).unchanged[0], 'T-001');
  // T-002 waits for an unfinished T-001
  const e = project();
  task(e, ['start', 'T-003']);
  const f = task(e, ['finish', 'T-003']);
  assert.match(f.out, /Next: spectoflow task start T-001 — First/, 'plan order');
  const e2 = project('semi', { maxParallelTasks: 2 });
  task(e2, ['start', 'T-003']); task(e2, ['start', 'T-004']);
  assert.match(task(e2, ['finish', 'T-003']).out, /Next: spectoflow task start T-001/);
  const full = project();
  task(full, ['start', 'T-001', '--json']);
  task(full, ['start', 'T-001']);
  // finishing something else while another one is in progress (limit 1): no suggestion, the limit is reached
  assert.doesNotMatch(task(full, ['finish', 'T-004']).out, /Next:/);
  // only the delivery is left → nothing to suggest
  const ops1 = project();
  fs.writeFileSync(path.join(ops1, 'plans', 'app.md'), '# P\n\n- [ ] T-001 A @dev\n- [ ] T-002 Deliver @ops\n');
  task(ops1, ['start', 'T-001']);
  assert.doesNotMatch(task(ops1, ['finish', 'T-001']).out, /Next:/);
  const j = JSON.parse(task(project(), ['finish', 'T-001', '--json']).out);
  assert.deepStrictEqual(j.next, { id: 'T-002', title: 'Second REQ-002' }, 'T-001 was never started but finish works; T-002 comes next');
});

test('startable: "depends on" counts only an unfinished task; an unknown id does not block', () => {
  const d = project();
  assert.deepStrictEqual(tasks.startable(d).map((t) => t.id), ['T-001', 'T-003', 'T-004'], 'T-002 waits, T-005 is the delivery');
  task(d, ['finish', 'T-001']);
  assert.deepStrictEqual(tasks.startable(d).map((t) => t.id), ['T-002', 'T-003', 'T-004']);
  fs.writeFileSync(path.join(d, 'plans', 'app.md'), '# P\n- [ ] T-001 A\n  - note: after T-077, and T-002\n- [ ] T-002 B\n');
  assert.deepStrictEqual(tasks.list(d).find((t) => t.id === 'T-001').after, ['T-077', 'T-002']);
  assert.deepStrictEqual(tasks.startable(d).map((t) => t.id), ['T-002']);
});

// ---- the dashboard's isolated runs share the limit -----------------------------------------------------------------------------

test('worktree.start refuses beyond the limit with a 409 and the same words', async () => {
  const top = fs.realpathSync(tmpDir('stf-tlv-wt-'));
  fs.mkdirSync(path.join(top, '.spectoflow'), { recursive: true });
  fs.mkdirSync(path.join(top, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(top, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude' }) + '\n');
  fs.writeFileSync(path.join(top, 'plans', 'plan.md'), '# Plan\n\n## Build\n- [ ] T-001 One %in_progress\n- [ ] T-002 Two\n');
  fs.writeFileSync(path.join(top, 'README.md'), 'x\n');
  const git = (...a) => execFileSync('git', a, { cwd: top, stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'd@e.x'); git('config', 'user.name', 'D'); git('add', '-A'); git('commit', '-q', '-m', 'init');
  allowRunners(top);
  await assert.rejects(() => ops['worktree.start'](top, { id: 'T-002' }, ctx()), (e) => e.status === 409 && /1 task already in progress \(limit 1, config maxParallelTasks\): finish or validate one first/.test(e.message));
  assert.ok(!fs.existsSync(path.join(top, '.git', 'worktrees')) || !fs.readdirSync(path.join(top, '.git', 'worktrees')).length, 'nothing was created');
  assert.strictEqual(typeof isolation.start, 'function');
});

// ---- "your turn" ---------------------------------------------------------------------------------------------------------------

test('validate.forTask: why, what was done, the REQ ids resolved to the spec, how (the project card)', async () => {
  const d = project('semi');
  task(d, ['start', 'T-001', '--by', 'claude-code']);
  task(d, ['finish', 'T-001', '--note', 'the add form works; check Enter submits', '--by', 'claude-code']);
  require('../lib/project-card').write(d);
  const p = await ops['project.read'](d, {}, ctx());
  assert.deepStrictEqual(Object.keys(p.validation), ['T-001'], 'only the tasks that wait for validation');
  const v = p.validation['T-001'];
  assert.deepStrictEqual(v.why, { code: 'mode', mode: 'semi' });
  assert.strictEqual(v.done.note, 'the add form works; check Enter submits');
  assert.strictEqual(v.done.by, 'claude-code');
  assert.strictEqual(v.spec, 'specs/app.md');
  assert.strictEqual(v.check.length, 1);
  assert.strictEqual(v.check[0].id, 'REQ-001');
  assert.strictEqual(v.check[0].requirement, 'The app MUST let a user add a todo.');
  assert.match(v.check[0].scenarios[0], /Given an empty list.*When I type "milk".*Then "milk" appears/);
  assert.match(v.how.test, /npm test|node --test/);
  assert.ok(v.how.run, 'the card has a Run line');
});

test('validate: no REQ in the title = nothing resolved (the UI falls back to the title); no spec, no card = still an answer; a spec outside the project is never read', () => {
  const d = project();
  const plan = store.readPlans(d)[0];
  const t3 = plan.phases[0].tasks.find((t) => t.id === 'T-003');
  const r = validate.forTask(d, plan, { ...t3, status: 'to_validate', history: [] });
  assert.deepStrictEqual(r.check, []);
  assert.strictEqual(r.done, null);
  const d2 = project();
  fs.rmSync(path.join(d2, 'specs', 'app.md'));
  const plan2 = store.readPlans(d2)[0];
  assert.deepStrictEqual(validate.forTask(d2, plan2, { ...plan2.phases[0].tasks[0], status: 'to_validate', history: [] }).check, []);
  assert.strictEqual(validate.headerSpec('# P\nSpec: ../../etc/passwd.md\n## x'), '../../etc/passwd.md');
  fs.writeFileSync(path.join(d2, 'plans', 'app.md'), '# P\nSpec: ../outside.md\n\n## x\n- [ ] T-001 A REQ-001\n');
  fs.writeFileSync(path.join(d2, '..', 'outside.md'), '- REQ-001 secret from outside the project');
  const p3 = store.readPlans(d2)[0];
  try { assert.deepStrictEqual(validate.forTask(d2, p3, { ...p3.phases[0].tasks[0], status: 'to_validate', history: [] }).check, []); }
  finally { fs.rmSync(path.join(d2, '..', 'outside.md'), { force: true }); }
  assert.deepStrictEqual(validate.reqIds('Add login (req-001, REQ-002 and REQ-001)'), ['REQ-001', 'REQ-002']);
});

test('task.validate: Validate → done (@me, "validated"); Send back needs a comment → to do with it as the history note and a task note; a task not waiting is a 409', async () => {
  const d = project('semi');
  task(d, ['finish', 'T-001', '--note', 'built it']);
  task(d, ['finish', 'T-003']);
  await assert.rejects(() => ops['task.validate'](d, { id: 'T-004', decision: 'validate' }, ctx()), (e) => e instanceof OpError && e.status === 409);
  await assert.rejects(() => ops['task.validate'](d, { id: 'T-999', decision: 'validate' }, ctx()), (e) => e.status === 404);
  await assert.rejects(() => ops['task.validate'](d, { id: 'T-001', decision: 'maybe' }, ctx()), (e) => e.status === 400);
  await assert.rejects(() => ops['task.validate'](d, { id: 'T-001', decision: 'reject', comment: '   ' }, ctx()), (e) => e.status === 400 && /comment is required/.test(e.message));
  assert.strictEqual(status(d, 'T-001'), 'to_validate', 'a refusal changes nothing');
  const c = ctx();
  await ops['task.validate'](d, { id: 'T-001', decision: 'validate' }, c);
  assert.deepStrictEqual(c.events, [{ type: 'change' }]);
  const t1 = tasks.list(d).find((t) => t.id === 'T-001');
  assert.strictEqual(t1.status, 'done');
  assert.deepStrictEqual([t1.history[t1.history.length - 1].from, t1.history[t1.history.length - 1].to, t1.history[t1.history.length - 1].by, t1.history[t1.history.length - 1].note], ['to_validate', 'done', 'me', 'validated']);
  await ops['task.validate'](d, { id: 'T-003', decision: 'reject', comment: 'Enter does not submit' }, ctx({ remote: true }));
  const plan = store.readPlans(d)[0].phases[0].tasks.find((t) => t.id === 'T-003');
  assert.strictEqual(plan.status, 'todo');
  assert.strictEqual(plan.history[plan.history.length - 1].note, 'Enter does not submit');
  assert.strictEqual(plan.history[plan.history.length - 1].by, 'me');
  assert.ok(plan.comments.some((x) => /sent back: Enter does not submit/.test(x)), 'the note stays on the task (an isolated run reads it)');
});

test('a task sent back is mentioned by the next `next` (with the comment), and not once the agent starts it again', async () => {
  const d = project('semi');
  task(d, ['finish', 'T-003', '--note', 'built']);
  await ops['task.validate'](d, { id: 'T-003', decision: 'reject', comment: 'Enter does not submit' }, ctx());
  assert.deepStrictEqual(tasks.sentBack(d).map((x) => [x.id, x.note]), [['T-003', 'Enter does not submit']]);
  const r = await sf(d, ['next', '--request', 'build the app', '--facts', 'type=new,size=standard']);
  assert.match(r.out, /The user sent a task back — fix it first/);
  assert.match(r.out, /↩ T-003 Third @?[^\n]*"Enter does not submit"/);
  const json = JSON.parse((await sf(d, ['next', '--json'])).out);
  assert.deepStrictEqual(json.sentBack.map((x) => [x.id, x.note]), [['T-003', 'Enter does not submit']]);
  task(d, ['start', 'T-003']);
  assert.deepStrictEqual(tasks.sentBack(d), []);
  assert.doesNotMatch((await sf(d, ['next'])).out, /sent .* back/);
});

test('next and done tell the agent to say that tasks wait for the user\'s check — where, and the terminal way', async () => {
  const d = project('semi');
  task(d, ['finish', 'T-001', '--note', 'built']);
  const r = await sf(d, ['next', '--request', 'build the app', '--facts', 'type=new,size=standard']);
  assert.match(r.out, /1 task is waiting for your check in the dashboard \(Board → Validate \/ Send back\), or say 'validate T-001'/);
  assert.match(r.out, /spectoflow task done T-001 --confirmed --by user/);
  assert.deepStrictEqual(JSON.parse((await sf(d, ['next', '--json'])).out).toValidate, ['T-001']);
  // the terminal way: the user said so, the agent records it
  assert.strictEqual(task(d, ['done', 'T-001', '--confirmed', '--by', 'user']).code, 0);
  assert.strictEqual(status(d, 'T-001'), 'done');
  const h = tasks.list(d).find((t) => t.id === 'T-001').history;
  assert.strictEqual(h[h.length - 1].by, 'user');
  assert.doesNotMatch((await sf(d, ['next'])).out, /waiting for your check/);
});

// ---- wiring ---------------------------------------------------------------------------------------------------------------------

test('the route and the relay: task.validate is a route, relayed with project.write (no agent is started)', () => {
  const route = ROUTES.find((r) => r[2] === 'task.validate');
  assert.ok(route && route[0] === 'POST');
  assert.deepStrictEqual(route[3]('', { decision: 'reject', comment: 'x' }, '/api/task/T-001/validate'), { id: 'T-001', decision: 'reject', comment: 'x' });
  const relay = fs.readFileSync(path.join(KIT, 'server', 'src', 'relay.js'), 'utf8');
  assert.match(relay, /'task\.validate':\s*'project\.write'/);
});

test('the six languages carry every string of "your turn" and the setting, with the same {placeholders}', () => {
  const ctxv = {}; vm.createContext(ctxv);
  vm.runInContext(fs.readFileSync(path.join(KIT, 'lib', 'dashboard', 'public', 'i18n.js'), 'utf8').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctxv);
  const dict = ctxv.I18N;
  const keys = Object.keys(dict.en).filter((k) => /^(val\.|settings\.maxParallel)/.test(k));
  assert.ok(keys.length >= 25);
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const lang of ['fr', 'es', 'de', 'pt', 'it']) for (const k of keys) {
    assert.ok(dict[lang][k], `${lang}: ${k}`);
    assert.strictEqual(ph(dict[lang][k]), ph(dict.en[k]), `${lang}: ${k} placeholders`);
  }
  const app = fs.readFileSync(path.join(KIT, 'lib', 'dashboard', 'public', 'app.js'), 'utf8');
  for (const m of app.matchAll(/\bt\(\s*(?:[^'"()]*\?\s*)?'((?:val|settings\.maxParallel)[\w.]*)'/g)) assert.ok(m[1] in dict.en, `app.js uses t('${m[1]}')`);
  const html = fs.readFileSync(path.join(KIT, 'lib', 'dashboard', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="validateBar"/);
  assert.match(html, /id="setMaxParallel"/);
});

test('the brain and the implement skill say: task by task, start → build → finish with a note → next; caps hold', () => {
  const brain = fs.readFileSync(path.join(KIT, 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.ok(Buffer.byteLength(brain) <= 12000, `the brain is ${Buffer.byteLength(brain)} bytes`);
  assert.match(brain, /work task by task[\s\S]*spectoflow task start T-001[\s\S]*spectoflow task finish T-001 --note[\s\S]*maxParallelTasks/);
  const skill = fs.readFileSync(path.join(KIT, 'templates', 'skills', 'implement', 'SKILL.md'), 'utf8');
  assert.match(skill, /Work task by task[\s\S]*maxParallelTasks[\s\S]*--note[\s\S]*next task to\s+start/);
  const core = require('../lib/modules').installSize(path.join(KIT, 'templates'), []);
  assert.ok(core.bytes <= 80000, `core install is ${core.bytes} bytes`);
});
