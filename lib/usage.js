'use strict';
/*
 * Per-project usage totals kept in runtime.json (volatile, gitignored): what the agents really consumed,
 * captured from their machine-readable output (lib/agent-output.js).
 *
 *   runtime.usage = { byAgent: { claude: Totals }, byDay: { '2026-11-12': Totals }, byModel: { 'claude-x': Totals },
 *                     byStep: { 'Develop': Totals }, byTask: { 'T-012': Totals }, unreported: { opencode: 3 } }
 *   Totals = { runs, costRuns, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreation1hTokens, costUsd,
 *              estUsd?, durationMs }
 * `estUsd` is the ESTIMATED cost of runs that were stopped before they could report (a budget stop, D87) — kept apart from the
 * reported `costUsd`. byTask is what the per-task budget counts (a task's isolated runs and the workflow runs started for it).
 *
 * `costUsd` only sums the runs that reported a cost (Codex reports none) — `costRuns` says how many did, so a total can
 * be shown for what it is. `unreported` counts the runs that finished without any usage (agents that print plain text).
 * byDay is bounded to the last MAX_DAYS days, byModel and byStep to MAX_KEYS keys, so the file never grows without
 * limit; byAgent has one key per agent. byStep is the workflow step a run served (D84, the Costs tab).
 *
 * D97c adds: `fit[model]` = the least-squares statistics the price ratios are learned from (lib/pricing.js), fed by the cost breakdown
 * a run reports per model (`usage.modelBreakdown`, never stored on the run record); `sessionIds` = the agent sessions this project's runs
 * ran in (bounded), what the terminal-session import (lib/terminal-usage.js) leaves out so nothing is counted twice; `unreported` also counts
 * a run that ended badly (a kill, exit 143, a crash) with no usage seen at all. A run that ended without its final report but whose events
 * showed tokens is a `partial` run: counted in the totals, its cost an estimate kept apart (`estUsd`) — never "all reported" with one missing.
 */
const store = require('./store');
const pricing = require('./pricing');

const MAX_DAYS = 90;
const MAX_KEYS = 60;
const MAX_SESSIONS = 400;
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs'];
// Only present once a run reported it (Claude Code splits its cache writes by price) — a total never carries a field nothing ever filled.
const OPTIONAL_FIELDS = ['cacheCreation1hTokens'];
// partialRuns (only present once one happened) = runs cut short before their final report; their tokens are partial figures.
const emptyTotals = () => ({ runs: 0, costRuns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, durationMs: 0 });

function addTo(totals, usage) {
  const t = totals || emptyTotals();
  t.runs = (t.runs || 0) + 1;
  for (const f of FIELDS) t[f] = (t[f] || 0) + (Number(usage[f]) || 0);
  for (const f of OPTIONAL_FIELDS) if (Number(usage[f])) t[f] = (t[f] || 0) + Number(usage[f]);
  if (usage.partial) t.partialRuns = (t.partialRuns || 0) + 1; // ended without its final report: its tokens are what the events showed
  if (typeof usage.costUsd === 'number') {
    // A run stopped before it could report (a budget stop) carries a cost ESTIMATED from its tokens: kept apart (`estUsd`), never
    // mixed into the reported total, but counted by the budgets (lib/budget.js).
    if (usage.costEstimated) t.estUsd = (t.estUsd || 0) + usage.costUsd;
    else { t.costUsd = (t.costUsd || 0) + usage.costUsd; t.costRuns = (t.costRuns || 0) + 1; }
  }
  return t;
}
// Keep a keyed table small: past MAX_KEYS the key with the fewest runs goes (never the one just updated).
function bound(table, keep) {
  const keys = Object.keys(table);
  if (keys.length <= MAX_KEYS) return;
  keys.filter((k) => k !== keep).sort((a, b) => (table[a].runs || 0) - (table[b].runs || 0)).slice(0, keys.length - MAX_KEYS).forEach((k) => { delete table[k]; });
}
const keyOf = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);

// Pure: add one run's usage into `rt.usage` (mutates and returns rt). `at` is the run's end time; `extra.step` the
// workflow step the run served, if any.
function addUsage(rt, agent, usage, at, extra) {
  if (!usage || typeof usage !== 'object') return rt;
  const day = new Date(at || Date.now()).toISOString().slice(0, 10);
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  u.byAgent = u.byAgent || {}; u.byDay = u.byDay || {};
  u.byAgent[agent] = addTo(u.byAgent[agent], usage);
  u.byDay[day] = addTo(u.byDay[day], usage);
  const model = keyOf(usage.model), step = keyOf(extra && extra.step), task = keyOf(extra && extra.task);
  // A run stopped before it reported (`partial`) is left out of byModel: that table is what the budgets learn the cost per token
  // from (lib/budget.js rateFor), and a run with no reported cost would skew it.
  if (model && !usage.partial) { u.byModel = u.byModel || {}; u.byModel[model] = addTo(u.byModel[model], usage); bound(u.byModel, model); }
  if (Array.isArray(usage.modelBreakdown) && !usage.partial) {
    u.fit = u.fit && typeof u.fit === 'object' ? u.fit : {};
    for (const b of usage.modelBreakdown) { const k = keyOf(b && b.model); if (k) { const f = pricing.fitAdd(u.fit[k], b); if (f) u.fit[k] = f; pricing.boundFits(u.fit, k); } }
  }
  if (step) { u.byStep = u.byStep || {}; u.byStep[step] = addTo(u.byStep[step], usage); bound(u.byStep, step); }
  if (task) { u.byTask = u.byTask || {}; u.byTask[task] = addTo(u.byTask[task], usage); bound(u.byTask, task); }
  const days = Object.keys(u.byDay).sort();
  if (days.length > MAX_DAYS) for (const d of days.slice(0, days.length - MAX_DAYS)) delete u.byDay[d];
  rt.usage = u;
  return rt;
}

// The agent sessions this project's runs used (kept apart from the run records, which roll off after 100 runs).
function addSession(rt, id) {
  if (typeof id !== 'string' || !id) return rt;
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  const ids = Array.isArray(u.sessionIds) ? u.sessionIds : [];
  if (!ids.includes(id)) { ids.push(id.slice(0, 128)); if (ids.length > MAX_SESSIONS) ids.splice(0, ids.length - MAX_SESSIONS); }
  u.sessionIds = ids; rt.usage = u;
  return rt;
}

// A run that finished but whose agent reported nothing (plain-text agents) or ended without a report: counted, never guessed.
function addUnreported(rt, agent, at) {
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  u.unreported = u.unreported || {};
  const k = keyOf(agent) || 'agent';
  u.unreported[k] = (u.unreported[k] || 0) + 1;
  rt.usage = u;
  return rt;
}

// Read-modify-write of runtime.json under the runtime lock: `fn(rt)` mutates and returns the runtime.
function mutateRuntime(root, fn) {
  return store.updateRuntime(root, fn);
}

// For runs that don't go through runner.js's run record (summaries, meeting notes).
function recordUsage(root, agent, usage, at) {
  if (!usage) return;
  mutateRuntime(root, (rt) => addUsage(rt, agent, usage, at));
}

module.exports = { addUsage, addUnreported, addSession, recordUsage, mutateRuntime, MAX_DAYS, MAX_KEYS, emptyTotals, MAX_SESSIONS };
