'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { addUsage, MAX_DAYS } = require('../lib/usage');

const U = (o) => ({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4, costUsd: 0.5, durationMs: 100, numTurns: 1, sessionId: 's', ...o });

test('addUsage totals per agent and per day', () => {
  const rt = {};
  addUsage(rt, 'claude', U(), '2026-11-12T10:00:00Z');
  addUsage(rt, 'claude', U({ costUsd: 0.25 }), '2026-11-12T11:00:00Z');
  addUsage(rt, 'codex', U({ costUsd: null }), '2026-11-13T09:00:00Z');
  assert.deepStrictEqual(rt.usage.byAgent.claude, { runs: 2, costRuns: 2, inputTokens: 2, outputTokens: 4, cacheReadTokens: 6, cacheCreationTokens: 8, costUsd: 0.75, durationMs: 200 });
  assert.strictEqual(rt.usage.byAgent.codex.costUsd, 0, 'a run without a cost adds none');
  assert.strictEqual(rt.usage.byDay['2026-11-12'].runs, 2);
  assert.strictEqual(rt.usage.byDay['2026-11-13'].runs, 1);
});

test('addUsage ignores a missing usage and bounds byDay', () => {
  const rt = { usage: { byAgent: {}, byDay: {} } };
  addUsage(rt, 'claude', null);
  assert.deepStrictEqual(rt.usage, { byAgent: {}, byDay: {} });
  for (let i = 0; i < MAX_DAYS + 10; i++) addUsage(rt, 'claude', U(), new Date(Date.UTC(2026, 0, 1 + i)).toISOString());
  const days = Object.keys(rt.usage.byDay).sort();
  assert.strictEqual(days.length, MAX_DAYS);
  assert.strictEqual(days[0], new Date(Date.UTC(2026, 0, 11)).toISOString().slice(0, 10), 'oldest days dropped');
  assert.strictEqual(rt.usage.byAgent.claude.runs, MAX_DAYS + 10, 'agent totals are never trimmed');
});
