'use strict';
// What the real greenfield run showed (D89): an agent that says "it runs on the user's machine" must not have to know that Deliver is
// off, nor which module holds its skill. `spectoflow next --facts target=local` switches the step on (installing the module), while the
// project's first workflow review is pending — and asks the user instead once that review is done. `spectoflow workflow enable` is the
// same switch by hand. The test command of a hand-written project card line is found too.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const checks = require('../lib/flow/checks');
const modules = require('../lib/modules');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const TPL = path.resolve(__dirname, '..', 'templates');
const HOME = tmpDir('stf-prep-home-');
const ENV = { ...process.env, SPECTOFLOW_HOME: HOME, NO_COLOR: '1' };

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-prep-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--agent=claude'], { encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stderr);
  return BASE;
}
function project(cfg = {}) {
  const d = tmpDir('stf-prep-');
  fs.cpSync(base(), d, { recursive: true });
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

test('a core project: Deliver is off and the devops module is missing (what init leaves)', () => {
  const d = project();
  assert.strictEqual(stepOn(d, 'Deliver'), false);
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('devops'));
  assert.strictEqual(cfgOf(d).workflowReview, 'pending');
  // a new project: the build steps are on from the start
  for (const s of ['Develop', 'Unit tests', 'Review']) assert.strictEqual(stepOn(d, s), true, s);
});

test('next --facts target=local while the review is pending: installs devops, switches Deliver on, says so, and the run includes it', async () => {
  const d = project();
  const r = await sf(d, ['next', '--request', 'a budget app', '--facts', 'size=major,type=new,target=local']);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Switched on for this request — tell the user in one plain line .*no question/);
  assert.match(r.out, /installed the devops module/);
  assert.match(r.out, /Deliver — off in workflow\.md, but this request calls for it \(target!=none\)/);
  assert.ok(modules.selection(cfgOf(d)).modules.includes('devops'));
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'skills', 'deploy', 'SKILL.md')));
  assert.strictEqual(stepOn(d, 'Deliver'), true);
  const run = flow.view(d, flow.load(d, flow.active(d, 'agent').id));
  const deliver = run.steps.find((s) => s.id === 'deliver');
  assert.ok(deliver && deliver.state !== 'skipped', 'Deliver is part of this run');
  assert.strictEqual(deliver.skill, 'deploy');
  assert.strictEqual(deliver.gate, null, 'a local delivery is not behind a policy gate');
  // nothing about the light install is spent on the steps the facts do not call for
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('analysis'));
  assert.strictEqual(stepOn(d, 'Analysis'), false);
  assert.strictEqual(stepOn(d, 'Brainstorm'), true, 'Brainstorm is the core clarify step (D91): on in a light install');
  // …and they are said to have been skipped (D90), never put to the user as a question or switched on behind their back
  assert.match(r.out, /Skipping Analysis: optional, not installed in this project\./);
  assert.ok(!/ask the user/i.test(r.out.split('Analysis')[1].split('\n')[0]), 'not as "ask the user"');
  assert.doesNotMatch(r.out, /Off, but this request calls for it/);
});

test('--json says what was switched on', async () => {
  const d = project();
  const j = (await sf(d, ['next', '--request', 'x', '--facts', 'target=local', '--json'])).json();
  assert.deepStrictEqual(j.switchedOn, { enabled: ['Deliver'], installed: ['devops'] });
  assert.deepStrictEqual(j.offButWanted, []);
});

test('no target (or none): nothing is switched on, nothing installed', async () => {
  const d = project();
  const r = await sf(d, ['next', '--request', 'a small fix', '--facts', 'size=quick,type=bugfix']);
  assert.ok(!/Switched on/.test(r.out));
  assert.strictEqual(stepOn(d, 'Deliver'), false);
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('devops'));
});

test('once the review is done and workflowAutoEnable is off, next does not switch anything on: it tells the agent to ask the user', async () => {
  const d = project({ workflowReview: 'done', workflowAutoEnable: false });
  const r = await sf(d, ['next', '--request', 'x', '--facts', 'target=local']);
  assert.ok(!/Switched on/.test(r.out));
  assert.match(r.out, /Off, but this request calls for it — ask the user/);
  assert.match(r.out, /spectoflow workflow enable "Deliver"/);
  assert.strictEqual(stepOn(d, 'Deliver'), false);
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('devops'), 'no module without the user\'s say');
  const j = (await sf(project({ workflowReview: 'done', workflowAutoEnable: false }), ['next', '--request', 'x', '--facts', 'target=local', '--json'])).json();
  assert.deepStrictEqual(j.offButWanted, ['Deliver']);
  assert.strictEqual(j.switchedOn, undefined);
});

test('workflowAutoEnable is on by default (D93): the review being done, a step the facts call for is switched on and said', async () => {
  const d = project({ workflowReview: 'done' });
  assert.notStrictEqual(cfgOf(d).workflowAutoEnable, false);
  const r = await sf(d, ['next', '--request', 'x', '--facts', 'target=local']);
  assert.match(r.out, /Switched on for this request/);
  assert.strictEqual(stepOn(d, 'Deliver'), true);
});

test('workflowAutoEnable: true switches it on whatever the review says', async () => {
  const d = project({ workflowReview: 'done', workflowAutoEnable: true });
  const r = await sf(d, ['next', '--request', 'x', '--facts', 'target=local']);
  assert.match(r.out, /Switched on for this request/);
  assert.strictEqual(stepOn(d, 'Deliver'), true);
});

test('a security review is switched on by touches=auth (the security module comes with it); Brainstorm and Analysis never are', async () => {
  const d = project();
  const r = await sf(d, ['next', '--request', 'add a login', '--facts', 'size=standard,type=feature,touches=auth']);
  assert.match(r.out, /installed the security module/);
  assert.match(r.out, /Security review — off in workflow\.md, but this request calls for it/);
  assert.strictEqual(stepOn(d, 'Security review'), true);
  assert.ok(!modules.selection(cfgOf(d)).modules.includes('analysis'));
});

test('a dashboard-driven run is not prepared this way (its orchestrator owns the workflow)', () => {
  const d = project();
  const r = flow.startRun(d, { request: 'x', facts: 'target=local', driver: 'dashboard' });
  assert.strictEqual(r.prepared, null);
  assert.strictEqual(stepOn(d, 'Deliver'), false);
});

test('spectoflow workflow enable: by name in any spelling, installs the module a step needs, idempotent, unknown names reported, never switches off', () => {
  const d = project();
  const run = (...a) => spawnSync('node', [BIN, 'workflow', 'enable', ...a], { cwd: d, encoding: 'utf8', env: ENV });
  let r = run('deliver', 'unit-tests', 'Nope');
  assert.strictEqual(r.status, 1, 'an unknown step is an error');
  assert.match(r.stdout, /installed the devops module/);
  assert.match(r.stdout, /switched on Deliver/);
  assert.match(r.stdout, /Unit tests was already on/);
  assert.match(r.stdout, /no step called "Nope" — the steps: Brainstorm, Analysis, Spec/);
  assert.strictEqual(stepOn(d, 'Deliver'), true);
  r = run('Deliver');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /Deliver was already on/);
  assert.ok(!/installed/.test(r.stdout));
  r = spawnSync('node', [BIN, 'workflow', 'enable'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /Usage: spectoflow workflow enable/);
});

test('enableSteps: the report, a step that only needs switching on, and a user-made step', () => {
  const d = project();
  const a = modules.enableSteps(d, TPL, ['Security review']);
  assert.deepStrictEqual(a, { enabled: ['Security review'], already: [], unknown: [], installed: ['security'] });
  fs.appendFileSync(path.join(d, '.spectoflow', 'workflow.md'), '\n- [ ] My own step {cap:quality}\n');
  const b = modules.enableSteps(d, TPL, ['my own step', 'Security review']);
  assert.deepStrictEqual(b, { enabled: ['My own step'], already: ['Security review'], unknown: [], installed: [] });
  assert.deepStrictEqual(modules.enableSteps(d, TPL, []), { enabled: [], already: [], unknown: [], installed: [] });
});

test('init into an empty folder, then adding the devops module, leaves Deliver on (the module is the wish to deliver)', () => {
  const d = project();
  const r = spawnSync('node', [BIN, 'add', 'devops'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /workflow step\(s\) switched on: Deliver/);
  assert.strictEqual(stepOn(d, 'Deliver'), true);
});

test('the test command of the card: a hand-written line may carry it after another command ("Run: …; test: …")', () => {
  const d = tmpDir('stf-prep-card-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  const memory = (line) => fs.writeFileSync(path.join(d, '.spectoflow', 'memory.md'), `# Project memory\n\n## Project\n${line}\n\n## Conventions\n`);
  memory('- Run: `python3 manage.py run` (create accounts with `create-user NAME`); test: `python3 -m unittest discover -s tests -t .`.');
  assert.strictEqual(checks.testCommand(d), 'python3 -m unittest discover -s tests -t .');
  memory('- Test: npm test');
  assert.strictEqual(checks.testCommand(d), 'npm test');
  memory('- Run: `npm start`; Test: `npm run test:unit`; Build: `npm run build`');
  assert.strictEqual(checks.testCommand(d), 'npm run test:unit');
  memory('- Run: `npm start`; latest: all fine');
  assert.strictEqual(checks.testCommand(d), null, 'no test command anywhere: nothing to run');
  memory('- The attestation: passes');
  assert.strictEqual(checks.testCommand(d), null, '"test:" must be a word of its own');
});
