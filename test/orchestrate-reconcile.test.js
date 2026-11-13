'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../lib/store');
const { reconcileOnBoot } = require('../lib/dashboard/orchestrator');
const { tmpDir } = require('./helpers/tmp');

function project() {
  const d = tmpDir('stf-reconcile-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  return d;
}

test('reconcileOnBoot marks a stale awaiting_approval orchestration interrupted (resumable) and puts its in-flight step back to pending', () => {
  const d = project();
  store.writeRuntime(d, {
    orchestration: {
      id: 'o1', status: 'awaiting_approval', currentStep: 1,
      steps: [
        { name: 'A', status: 'done' },
        { name: 'B', status: 'awaiting_approval' },
      ],
    },
  });

  const changed = reconcileOnBoot(d);
  assert.strictEqual(changed, true);

  const rt = store.readRuntime(d);
  assert.strictEqual(rt.orchestration.status, 'interrupted');
  assert.strictEqual(rt.orchestration.steps[1].status, 'pending');
  assert.strictEqual(rt.orchestration.steps[0].status, 'done');
});

test('reconcileOnBoot leaves a terminal orchestration untouched', () => {
  const d = project();
  store.writeRuntime(d, {
    orchestration: { id: 'o2', status: 'done', steps: [{ name: 'A', status: 'done' }] },
  });

  const changed = reconcileOnBoot(d);
  assert.strictEqual(changed, false);

  const rt = store.readRuntime(d);
  assert.strictEqual(rt.orchestration.status, 'done');
});

test('reconcileOnBoot is a no-op and does not throw when there is no orchestration', () => {
  const d = project();
  store.writeRuntime(d, {});

  assert.doesNotThrow(() => {
    const changed = reconcileOnBoot(d);
    assert.strictEqual(changed, false);
  });
});
