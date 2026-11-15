'use strict';
// The workflow adapts to what is being done (D91): a whole new app, a feature on an existing app, a bug fix, a small tweak. Run through the
// real `spectoflow next`, on fixture projects; and the clarification of a new app is a VISIBLE step (Brainstorm, the core clarify skill).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const cli = require('../lib/flow/cli');
const flow = require('../lib/flow');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const HOME = tmpDir('stf-adapt-home-');

function initProject(withCode) {
  const d = tmpDir('stf-adapt-');
  if (withCode) {
    fs.mkdirSync(path.join(d, 'src')); fs.mkdirSync(path.join(d, 'test'));
    fs.writeFileSync(path.join(d, 'src', 'a.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(d, 'test', 'a.test.js'), '// t\n');
    fs.writeFileSync(path.join(d, 'package.json'), '{"name":"x","scripts":{"test":"node --test"}}');
  }
  const r = spawnSync(process.execPath, [BIN, 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: HOME } });
  assert.strictEqual(r.status, 0, r.stderr);
  return d;
}
const empty = (() => { let base; return () => { base = base || initProject(false); const d = tmpDir('stf-adapt-'); fs.cpSync(base, d, { recursive: true }); return d; }; })();
const app = (() => { let base; return () => { base = base || initProject(true); const d = tmpDir('stf-adapt-'); fs.cpSync(base, d, { recursive: true }); return d; }; })();

async function next(d, request, facts) {
  const lines = [];
  await cli.main(['next', '--request', request, ...(facts ? ['--facts', facts] : []), '--json'], { cwd: d, out: (l) => lines.push(l) });
  return JSON.parse(lines.join('\n'));
}
const ran = (j) => j.run.steps.filter((s) => s.state !== 'skipped').map((s) => s.name);
const skipped = (j) => j.run.steps.filter((s) => s.state === 'skipped').map((s) => s.name);

// ---- the clarification is a visible step -----------------------------------------------------------------------------------------

test('a fresh core project: Brainstorm is ON and runs the core clarify skill (it used to be off: its skill lives in a module)', () => {
  const d = empty();
  const wf = fs.readFileSync(path.join(d, '.spectoflow', 'workflow.md'), 'utf8');
  assert.match(wf, /- \[x\] Brainstorm \{cap:intake skill:clarify when:type=new\|feature&&size>=standard\}/);
  assert.match(wf, /- \[ \] Analysis /, 'Analysis stays an optional module');
  const wd = require('../lib/workflow-detect').detect(d);
  assert.strictEqual(wd.steps.Brainstorm.enabled, true);
  assert.strictEqual(wd.steps.Analysis.reason, 'module-missing');
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'skills', 'clarify', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'skills', 'brainstorm')), 'the brainstorm skill is still the analysis module\'s');
});

test('a new app: next hands out Brainstorm FIRST (persona + clarify skill), Spec waits for it, and the log shows it ran, not "switched off"', async () => {
  const d = empty();
  const j = await next(d, 'I want a budget app');
  assert.deepStrictEqual(j.ready, ['brainstorm']);
  const b = j.run.steps.find((s) => s.id === 'brainstorm');
  assert.deepStrictEqual([b.agent, b.skill, b.skillFile, b.state], ['product-manager', 'clarify', '.spectoflow/skills/clarify/SKILL.md', 'running']);
  assert.strictEqual(j.run.steps.find((s) => s.id === 'spec').state, 'pending', 'Spec waits for the clarification');
  const log = flow.runs.log(d, j.run.runId).map((e) => `${e.type}:${e.node || ''}:${e.note || ''}`);
  assert.ok(!log.some((l) => /skipped:brainstorm/.test(l)), log.join('\n'));
  assert.match(fs.readFileSync(path.join(d, '.spectoflow', 'skills', 'clarify', 'SKILL.md'), 'utf8'), /\*\*In a run\*\*[\s\S]*Brainstorm[\s\S]*spectoflow done brainstorm/);
  // done brainstorm → the Spec step is handed out
  const lines = [];
  await cli.main(['done', 'brainstorm', '--summary', 'budget app for a household, on their laptop; 3 decisions'], { cwd: d, out: (l) => lines.push(l) });
  const n = [];
  await cli.main(['next', '--json'], { cwd: d, out: (l) => n.push(l) });
  assert.deepStrictEqual(JSON.parse(n.join('\n')).ready, ['spec']);
});

test('an installed project whose workflow.md still says skill:brainstorm (module not installed) runs the step with clarify; an installed brainstorm skill is kept', () => {
  const resolve = require('../lib/flow/resolve');
  const d = empty();
  const old = { name: 'Brainstorm', cap: 'intake', skill: 'brainstorm' };
  assert.strictEqual(resolve.locate(d, old).skill, 'clarify');
  assert.strictEqual(resolve.locate(d, old).skillFile, '.spectoflow/skills/clarify/SKILL.md');
  assert.strictEqual(require('../lib/modules').stepResolves(d, old), true);
  require('../lib/modules').add(d, path.join(KIT, 'templates'), 'analysis');
  assert.strictEqual(resolve.locate(d, old).skill, 'brainstorm', 'with the analysis module the skill the file names is used as written');
});

test('a project installed BEFORE this release (Brainstorm off, skill:brainstorm, review pending) gets the step back on its next run — workflow.md is only edited the way `workflow enable` does', async () => {
  const d = empty();
  const wf = path.join(d, '.spectoflow', 'workflow.md');
  fs.writeFileSync(wf, fs.readFileSync(wf, 'utf8').replace('- [x] Brainstorm {cap:intake skill:clarify', '- [ ] Brainstorm {cap:intake skill:brainstorm'));
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), workflowReview: 'pending' }, null, 2));
  const j = await next(d, 'I want a budget app', 'type=new,size=standard');
  assert.deepStrictEqual(j.ready, ['brainstorm']);
  assert.deepStrictEqual(j.switchedOn.enabled, ['Brainstorm']);
  assert.deepStrictEqual(j.switchedOn.installed, [], 'no module: the step runs the core skill');
  assert.strictEqual(j.run.steps.find((s) => s.id === 'brainstorm').skill, 'clarify');
  assert.ok(fs.readFileSync(wf, 'utf8').includes('- [x] Brainstorm {cap:intake skill:brainstorm'), 'only the box changed');
  // review done: the agent is told to ask, like for any step the user switched off
  const e = empty();
  fs.writeFileSync(path.join(e, '.spectoflow', 'workflow.md'), fs.readFileSync(path.join(e, '.spectoflow', 'workflow.md'), 'utf8').replace('- [x] Brainstorm', '- [ ] Brainstorm'));
  fs.writeFileSync(path.join(e, '.spectoflow', 'config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(e, '.spectoflow', 'config.json'), 'utf8')), workflowReview: 'done', workflowAutoEnable: false }, null, 2));
  const k = await next(e, 'I want a budget app', 'type=new,size=standard');
  assert.deepStrictEqual(k.offButWanted, ['Brainstorm']);
});

// ---- the four cases ---------------------------------------------------------------------------------------------------------------

test('1 · a whole new app: type is INFERRED from the empty project, and the flow is the full one', async () => {
  const j = await next(empty(), 'I want a budget app');
  assert.strictEqual(j.run.facts.type, 'new');
  assert.deepStrictEqual(ran(j), ['Brainstorm', 'Spec', 'Plan', 'Develop', 'Unit tests', 'Review']);
  assert.ok(j.assumed.some((a) => a.fact === 'type' && a.value === 'new' && /no code/.test(a.why)));
  assert.ok(j.assumed.some((a) => a.fact === 'size') && j.assumed.some((a) => a.fact === 'target'), 'the other defaults are named too');
  assert.strictEqual(j.run.steps.find((s) => s.id === 'plan').gate, 'user');
});

test('1b · a new app that runs on the user\'s machine: target=local adds Deliver', async () => {
  const j = await next(empty(), 'I want a budget app', 'type=new,size=standard,target=local');
  assert.deepStrictEqual(ran(j), ['Brainstorm', 'Spec', 'Plan', 'Develop', 'Unit tests', 'Review', 'Deliver']);
  assert.deepStrictEqual(j.assumed.map((a) => a.fact), ['touches'], 'only what was not given is listed');
});

test('2 · a feature on an existing app: the same clarification and spec, no assumption that it is new', async () => {
  const j = await next(app(), 'add a CSV export', 'type=feature,size=standard');
  assert.strictEqual(j.run.facts.type, 'feature');
  assert.deepStrictEqual(ran(j), ['Brainstorm', 'Spec', 'Plan', 'Develop', 'Unit tests', 'Review']);
  const k = await next(app(), 'add a CSV export');
  assert.strictEqual(k.run.facts.type, 'feature', 'with code in the project the default stays a feature');
  assert.ok(k.assumed.some((a) => a.fact === 'type' && a.value === 'feature'));
});

test('3 · a bug fix: no brainstorm, no spec, no plan gate — even at standard size', async () => {
  const q = await next(app(), 'fix the crash on an empty list', 'type=bugfix,size=quick');
  assert.deepStrictEqual(ran(q), ['Develop', 'Unit tests', 'Review']);
  const s = await next(app(), 'fix the crash, cause unclear', 'type=bugfix,size=standard');
  assert.deepStrictEqual(ran(s), ['Develop', 'Unit tests', 'Review']);
  assert.ok(['Brainstorm', 'Spec', 'Plan'].every((n) => skipped(s).includes(n)));
  assert.match(s.announcement, /Skipping Brainstorm, Spec and Plan: a bug fix/);
});

test('4 · a small tweak: develop, test, review — nothing else', async () => {
  const j = await next(app(), 'rename a button', 'type=feature,size=quick');
  assert.deepStrictEqual(ran(j), ['Develop', 'Unit tests', 'Review']);
  assert.match(j.announcement, /Skipping Brainstorm, Spec and Plan: small change/);
});

test('what touches auth adds the security review; a major rewrite of an existing app is still a feature with a spec', async () => {
  const a = await next(app(), 'add login', 'type=feature,size=standard,touches=auth');
  assert.ok(ran(a).includes('Security review'));
  const m = await next(app(), 'move to a new database', 'type=refactor,size=major');
  assert.deepStrictEqual(ran(m), ['Spec', 'Plan', 'Develop', 'Unit tests', 'Review']);
});

// ---- the agent is told which facts were defaults, and what the request hints at -------------------------------------------------

test('next names the facts it assumed and hints at what the words of the request suggest — it never changes a fact by itself', async () => {
  const d = app();
  const lines = [];
  await cli.main(['next', '--request', 'fix the login that fails after a password reset'], { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  assert.match(out, /assumed \(not given\): type=feature \(no type given\), size=standard/);
  assert.match(out, /hint: the request reads like a bug fix: if it is, type=bugfix/);
  assert.match(out, /hint: the request mentions auth: if the work touches auth, say so with touches=auth/);
  const j = flow.load(d, flow.active(d, 'agent').id);
  assert.strictEqual(j.facts.type, 'feature', 'a hint is only a hint');
  assert.deepStrictEqual(j.facts.touches, []);
  // the agent corrects: next --facts re-plans the same run
  const l2 = [];
  await cli.main(['next', '--facts', 'type=bugfix,size=quick,touches=auth', '--json'], { cwd: d, out: (l) => l2.push(l) });
  const k = JSON.parse(l2.join('\n'));
  assert.deepStrictEqual([k.run.facts.type, k.run.facts.size, k.run.facts.touches], ['bugfix', 'quick', ['auth']]);
  assert.ok(!ran(k).includes('Spec'));
});

test('the hints know the words of other languages, accents included; nothing is hinted when the facts were given', () => {
  const { infer } = require('../lib/flow/infer');
  const d = app();
  assert.ok(infer(d, 'corrige le bug du paiement', {}).hints.some((h) => /bug fix/.test(h) && true));
  assert.ok(infer(d, 'corrige le bug du paiement', {}).hints.some((h) => /payment/.test(h)));
  assert.ok(infer(d, "c'est cassé depuis hier", {}).hints.some((h) => /bug fix/.test(h)));
  assert.deepStrictEqual(infer(d, 'fix the login', { type: 'bugfix', touches: 'auth', size: 'quick', target: 'none' }).hints, []);
  assert.deepStrictEqual(infer(d, 'fix the login', { type: 'bugfix', touches: 'auth', size: 'quick', target: 'none' }).assumed, []);
  assert.deepStrictEqual(infer(d, 'add a chart', {}).hints, [], 'nothing in the words: no hint');
});

test('the brain says how to choose the facts and keeps within its cap', () => {
  const brain = fs.readFileSync(path.join(KIT, 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.ok(Buffer.byteLength(brain) <= 12000, `SPECTOFLOW.md is ${Buffer.byteLength(brain)} bytes`);
  assert.match(brain, /\*\*new\*\* \(nothing built yet\)[\s\S]*\*\*feature\*\*[\s\S]*\*\*bugfix\*\*/);
  assert.match(brain, /`next` says which\s+facts it assumed/);
  assert.match(brain, /Brainstorm step is where you ask/);
});
