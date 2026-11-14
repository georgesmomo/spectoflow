'use strict';
// `spectoflow next` hands the agent ONE plain sentence for the steps that will not run ("Skipping Brainstorm and Analysis: small
// change."), whatever the reason — a `when` that does not hold, a module that is not installed, a step switched off (D90).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('./helpers/allow-runners');
const cli = require('../lib/flow/cli');
const announce = require('../lib/flow/announce');
const flow = require('../lib/flow');
const expr = require('../lib/flow/expr');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const base = {};
function project(profile = 'full') {
  if (!base[profile]) {
    base[profile] = tmpDir(`stf-announce-${profile}-`);
    const r = spawnSync('node', [BIN, 'init', base[profile], `--profile=${profile}`, '--agent=claude'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    // a project with code: Develop, Unit tests and Review are on, like a real one
    fs.writeFileSync(path.join(base[profile], 'package.json'), '{"scripts":{"test":"node --test"}}');
  }
  const d = tmpDir(`stf-announce-${profile}-`);
  fs.cpSync(base[profile], d, { recursive: true });
  return d;
}
async function sf(d, args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const setSteps = (d, steps) => require('../lib/workflow-detect').applySteps(d, steps);

// ---- the sentence ---------------------------------------------------------------------------------------------------

test('a quick change: the optional steps that do not apply are named in one sentence with a plain reason', async () => {
  const d = project();
  setSteps(d, { Brainstorm: true, Analysis: true });
  const r = await sf(d, ['next', '--request', 'rename a button', '--facts', 'size=quick,type=feature']);
  assert.match(r.out, /Tell the user, in one line, before the first step:\n  "Skipping Brainstorm, Analysis, Spec and Plan: small change; /);
  const j = (await sf(d, ['next', '--json'])).json();
  assert.strictEqual(j.announcement, null, 'said once, at the start of the run');
  const e = project();
  setSteps(e, { Brainstorm: true, Analysis: true });
  const k = (await sf(e, ['next', '--request', 'rename a button', '--facts', 'size=quick,type=feature', '--json'])).json();
  assert.match(k.announcement, /^Skipping Brainstorm, Analysis(,| and) /);
  assert.ok(k.announcementItems.every((i) => typeof i.step === 'string' && typeof i.why === 'string'));
  assert.ok(Array.isArray(k.announce) && k.announce.length > 0, 'the older `announce` list is still there');
});

test('steps with different reasons are grouped by reason, in one sentence', async () => {
  const d = project();
  const j = (await sf(d, ['next', '--request', 'fix the redirect', '--facts', 'size=quick,type=bugfix', '--json'])).json();
  assert.strictEqual(j.announcement, 'Skipping Brainstorm and Analysis: small change, a bug fix; Spec and Plan: small change; Security review: nothing sensitive is touched; Deliver: nothing to deliver.');
});

test('a step that does not hold is explained by the facts that failed, not by the raw condition', () => {
  const f = (o) => expr.normalizeFacts(o).facts;
  assert.strictEqual(announce.whyWhenFailed('size>=standard&&type!=bugfix', f({ size: 'quick', type: 'bugfix' })), 'small change, a bug fix');
  assert.strictEqual(announce.whyWhenFailed('size>=standard||type=new', f({ size: 'quick', type: 'bugfix' })), 'small change');
  assert.strictEqual(announce.whyWhenFailed('type=new|feature&&size>=standard', f({ size: 'standard', type: 'refactor' })), 'a refactoring');
  assert.strictEqual(announce.whyWhenFailed('touches=auth|payment|secrets', f({ touches: [] })), 'nothing sensitive is touched');
  assert.strictEqual(announce.whyWhenFailed('target!=none', f({ target: 'none' })), 'nothing to deliver');
  assert.strictEqual(announce.whyWhenFailed('size>=major', f({ size: 'standard' })), 'not a major change');
  assert.strictEqual(announce.whyWhenFailed('rigor>=critical', f({ rigor: 'prototype' })), 'a prototype level of rigor');
  assert.strictEqual(announce.whyWhenFailed('not a condition', f({})), null, 'unreadable text: no clause, never a throw');
});

test('the light install: steps whose module is not installed are announced as skipped (optional, not installed) when the request would have used them', async () => {
  const d = project('core');
  // a new app: Brainstorm and Analysis would run if the analysis module were there
  const r = await sf(d, ['next', '--request', 'I want a budget app', '--facts', 'size=standard,type=new']);
  assert.match(r.out, /"Skipping Brainstorm and Analysis: optional, not installed in this project\."/);
  assert.doesNotMatch(r.out, /spectoflow add analysis/, 'no question about modules is put to the user');
  const e = project('core');
  const j = (await sf(e, ['next', '--request', 'I want a budget app', '--facts', 'size=standard,type=new', '--json'])).json();
  assert.deepStrictEqual(j.announcementItems.map((i) => [i.step, i.code]), [['brainstorm', 'module-missing'], ['analysis', 'module-missing']]);
});

test('the light install, a quick change: nothing the user could expect is missing, so nothing is said about the optional steps', async () => {
  const d = project('core');
  const j = (await sf(d, ['next', '--request', 'rename a button', '--facts', 'size=quick,type=feature', '--json'])).json();
  assert.ok(!/Brainstorm|Analysis/.test(j.announcement || ''), j.announcement);
});

test('a step switched off in workflow.md that the request would have used is announced; one it would not have used is not', async () => {
  const d = project();
  setSteps(d, { Analysis: false });
  const j = (await sf(d, ['next', '--request', 'a new feature', '--facts', 'size=standard,type=feature', '--json'])).json();
  assert.match(j.announcement, /Analysis: switched off in your workflow/);
  const e = project();
  setSteps(e, { 'Integration tests': false });
  const k = (await sf(e, ['next', '--request', 'a new feature', '--facts', 'size=standard,type=feature', '--json'])).json();
  assert.doesNotMatch(k.announcement || '', /Integration tests/, 'off by design, no condition: not noise on every run');
});

test('Deliver and Security review that are off but wanted keep their own message (the agent asks) and are not repeated in the sentence', async () => {
  const d = project('core');
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8')), workflowReview: 'done', workflowAutoEnable: false }, null, 2));
  const r = await sf(d, ['next', '--request', 'ship it', '--facts', 'size=standard,type=feature,target=local,touches=auth']);
  assert.match(r.out, /Off, but this request calls for it/);
  const line = (r.out.match(/"Skipping [^"]*"/) || [''])[0];
  assert.doesNotMatch(line, /Deliver|Security review/);
});

test('nothing skipped, nothing to say: no sentence, no "Tell the user" block', async () => {
  const d = project();
  setSteps(d, { 'Integration tests': true, 'End-to-end tests': true, 'Security review': true, Deliver: true, Brainstorm: true, Analysis: true });
  const r = await sf(d, ['next', '--request', 'a big thing', '--facts', 'size=major,type=new,touches=auth,target=local', '--json']);
  const j = r.json();
  assert.strictEqual(j.announcement, null);
  assert.deepStrictEqual(j.announcementItems, []);
});

test('a step the user turned down (flow skip) is theirs already: it is not announced again', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'a feature', '--facts', 'size=standard,type=feature']);
  await sf(d, ['flow', 'skip', 'spec', '--note', 'no spec please']);
  const run = flow.load(d, flow.active(d, 'agent').id);
  const a = announce.announcement(d, run, { factDriven: flow.FACT_DRIVEN });
  assert.ok(!a.items.some((i) => i.id === 'spec'));
});

// ---- the brain tells the agent to relay it ---------------------------------------------------------------------------------

test('the brain and the /sf command tell the agent to relay the sentence, and the brain stays within its cap', () => {
  const brain = fs.readFileSync(path.join(__dirname, '..', 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.match(brain, /Tell the user[^.]*line/i);
  assert.ok(Buffer.byteLength(brain) <= 12000, `SPECTOFLOW.md is ${Buffer.byteLength(brain)} bytes`);
  const sfCmd = fs.readFileSync(path.join(__dirname, '..', 'lib', 'commands', 'sf.md'), 'utf8');
  assert.match(sfCmd, /Tell the user/);
});
