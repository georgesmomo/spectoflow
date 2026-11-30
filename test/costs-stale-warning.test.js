'use strict';
// rc.6 real test: the Costs tab kept saying "No earlier run of <model> reported its cost, so the USD budget cannot be watched during a run yet"
// after ten runs of that model had reported theirs.
const { test } = require('node:test');
const assert = require('node:assert');
const costs = require('../lib/costs');

const budgets = { usd: { perRun: null, perDay: 6, perTask: null }, tokens: { perRun: null, perDay: null, perTask: null }, any: true };
const warned = {
  'rate:claude-sonnet-5-5': { at: '2026-11-30T13:26:00Z', text: '⚠ No earlier run of claude-sonnet-5-5 reported its cost …' },
  'rate:other-model': { at: '2026-11-30T13:26:00Z', text: '⚠ No earlier run of other-model reported its cost …' },
  'other-key': { at: '2026-11-30T13:26:00Z', text: 'Some other warning' },
};

test('the "no earlier run reported its cost" warning goes away once a run of that model has reported one — other warnings stay', () => {
  const rt = { usage: { byModel: { 'claude-sonnet-5-5': { runs: 3, costRuns: 3, costUsd: 0.2 }, 'other-model': { runs: 1, costRuns: 0 } } }, budget: { warned } };
  const w = costs.summarize(rt, { budgets }).budget.warnings;
  assert.ok(!w.some((t) => /claude-sonnet-5-5/.test(t)));
  assert.ok(w.some((t) => /other-model/.test(t)), 'still true for a model that never reported');
  assert.ok(w.includes('Some other warning'));
  const before = costs.summarize({ usage: { byModel: {} }, budget: { warned } }, { budgets }).budget.warnings;
  assert.strictEqual(before.length, 3, 'nothing priced yet: all three');
});
