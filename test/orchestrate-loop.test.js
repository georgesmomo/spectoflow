'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const store = require('../lib/store');
const { runOrchestration } = require('../lib/dashboard/orchestrator');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
// A project with code: init keeps the full default pipeline (an empty folder is fitted to the design phase, D75).
function project() {
  const d = tmpDir('stf-loop-');
  fs.mkdirSync(path.join(d, 'src')); fs.writeFileSync(path.join(d, 'src', 'index.js'), '');
  execFileSync('node', [BIN, 'init', d, '--profile=full'], { stdio: 'pipe' });
  // `Unit tests` is verified by running the project's tests (check:test, the card in memory.md): here, one that passes.
  fs.writeFileSync(path.join(d, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node -e 0\n');
  return d;
}
const okStep = () => Promise.resolve(0);          // every step succeeds
const approve = () => Promise.resolve({ decision: 'approve' });

test('autopilot runs every enabled step in order and finishes done', async () => {
  const d = project();
  const calls = [];
  const runStep = ({ step }) => { calls.push(step.name); return Promise.resolve(0); };
  const o = await runOrchestration({ root: d, request: 'add login', mode: 'autopilot', runStep, confirm: approve }, () => {});
  assert.strictEqual(o.status, 'done');
  // enabled default steps, in order (optional integration/e2e are disabled)
  assert.deepStrictEqual(calls, ['Brainstorm', 'Analysis', 'Spec', 'Plan', 'Develop', 'Unit tests', 'Review']);
  assert.ok(o.steps.every((s) => s.status === 'done'));
});

test('autopilot does not call confirm for ordinary steps — only for the brief-validation gate (Plan)', async () => {
  const d = project();
  const confirmed = [];
  const confirm = (step) => { confirmed.push(step.name); return Promise.resolve({ decision: 'approve' }); };
  await runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: okStep, confirm }, () => {});
  assert.deepStrictEqual(confirmed, ['Plan']);
});

test('yolo asks nothing at all (a user gate is not asked), semi asks for the brief', async () => {
  const d = project();
  for (const [mode, want] of [['yolo', []], ['semi', ['Plan']]]) {
    const confirmed = [];
    const confirm = (step) => { confirmed.push(step.name); return Promise.resolve({ decision: 'approve' }); };
    await runOrchestration({ root: d, request: 'x', mode, runStep: okStep, confirm }, () => {});
    assert.deepStrictEqual(confirmed, want, mode);
  }
});

test('the orchestration state is persisted to runtime.orchestration', async () => {
  const d = project();
  await runOrchestration({ root: d, request: 'add login', mode: 'autopilot', runStep: okStep, confirm: approve }, () => {});
  const o = store.readRuntime(d).orchestration;
  assert.strictEqual(o.status, 'done');
  assert.strictEqual(o.request, 'add login');
});
