'use strict';
/*
 * Per-project usage totals kept in runtime.json (volatile, gitignored): what the agents really consumed,
 * captured from their machine-readable output (lib/agent-output.js).
 *
 *   runtime.usage = { byAgent: { claude: Totals }, byDay: { '2026-11-12': Totals } }
 *   Totals = { runs, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, costUsd, durationMs }
 *
 * `costUsd` only sums the runs that reported a cost (Codex reports none). byDay is bounded to the last
 * MAX_DAYS days so the file never grows without limit; byAgent has one key per agent.
 */
const store = require('./store');

const MAX_DAYS = 90;
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs'];
const emptyTotals = () => ({ runs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, durationMs: 0 });

function addTo(totals, usage) {
  const t = totals || emptyTotals();
  t.runs = (t.runs || 0) + 1;
  for (const f of FIELDS) t[f] = (t[f] || 0) + (Number(usage[f]) || 0);
  if (typeof usage.costUsd === 'number') t.costUsd = (t.costUsd || 0) + usage.costUsd;
  return t;
}

// Pure: add one run's usage into `rt.usage` (mutates and returns rt). `at` is the run's end time.
function addUsage(rt, agent, usage, at) {
  if (!usage || typeof usage !== 'object') return rt;
  const day = new Date(at || Date.now()).toISOString().slice(0, 10);
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  u.byAgent = u.byAgent || {}; u.byDay = u.byDay || {};
  u.byAgent[agent] = addTo(u.byAgent[agent], usage);
  u.byDay[day] = addTo(u.byDay[day], usage);
  const days = Object.keys(u.byDay).sort();
  if (days.length > MAX_DAYS) for (const d of days.slice(0, days.length - MAX_DAYS)) delete u.byDay[d];
  rt.usage = u;
  return rt;
}

// Read-modify-write of runtime.json: `fn(rt)` mutates and returns the runtime. Goes through store.updateRuntime (which holds the runtime lock) when the
// store has it, so two writers can't lose each other's update; falls back to a plain read/write otherwise.
function mutateRuntime(root, fn) {
  if (typeof store.updateRuntime === 'function') return store.updateRuntime(root, fn);
  const rt = store.readRuntime(root); return store.writeRuntime(root, fn(rt) || rt);
}

// For runs that don't go through runner.js's run record (summaries, meeting notes).
function recordUsage(root, agent, usage, at) {
  if (!usage) return;
  mutateRuntime(root, (rt) => addUsage(rt, agent, usage, at));
}

module.exports = { addUsage, recordUsage, mutateRuntime, MAX_DAYS, emptyTotals };
