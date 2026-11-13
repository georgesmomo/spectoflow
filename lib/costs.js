'use strict';
/*
 * The Costs tab's numbers (D84), from what runtime.json already keeps: runtime.usage (totals per agent, per day, per
 * model, per workflow step) and the run records (runtime.agents, the last 100). Pure — no I/O — so the tab, the online
 * relay's cached snapshot and the tests all see the same arithmetic.
 *
 * Honest by construction: a figure is only ever what an agent REPORTED. Claude Code reports tokens and a cost; Codex
 * reports tokens only; the other agents print plain text and report nothing. A total therefore says how many of its runs
 * reported a cost (`costRuns` of `runs`), runs without usage are counted apart (`unreported`) and shown as "not
 * reported" — never as zero, never estimated from a price list that would be out of date the day it was written.
 */

const FIELDS = ['runs', 'costRuns', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'costUsd', 'durationMs'];
const empty = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
function plus(a, b) { const t = a || empty(); for (const f of FIELDS) t[f] += num(b && b[f]); return t; }
const row = (key, t, extra) => ({ key, ...FIELDS.reduce((o, f) => { o[f] = num(t && t[f]); return o; }, {}), ...(extra || {}) });
// What went through the model, whatever the cache did: the figure people compare.
const tokens = (t) => num(t.inputTokens) + num(t.outputTokens) + num(t.cacheReadTokens) + num(t.cacheCreationTokens);

// → { total, byDay[], byAgent[], byModel[], byStep[], outside, runs[], unreported, hasData }
function summarize(runtime, { runLimit = 40 } = {}) {
  const rt = runtime && typeof runtime === 'object' ? runtime : {};
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  const unreported = u.unreported && typeof u.unreported === 'object' ? u.unreported : {};
  const table = (o) => (o && typeof o === 'object' ? o : {});

  const byAgent = Object.entries(table(u.byAgent)).map(([k, t]) => row(k, t, { unreportedRuns: num(unreported[k]) }));
  for (const k of Object.keys(unreported)) if (!byAgent.some((a) => a.key === k)) byAgent.push(row(k, empty(), { unreportedRuns: num(unreported[k]) }));
  byAgent.sort((a, b) => b.costUsd - a.costUsd || tokens(b) - tokens(a) || a.key.localeCompare(b.key));

  const total = byAgent.reduce((t, a) => plus(t, a), empty());
  const byDay = Object.entries(table(u.byDay)).sort(([a], [b]) => a.localeCompare(b)).map(([k, t]) => row(k, t));
  const byModel = Object.entries(table(u.byModel)).map(([k, t]) => row(k, t)).sort((a, b) => b.costUsd - a.costUsd || tokens(b) - tokens(a));
  const byStep = Object.entries(table(u.byStep)).map(([k, t]) => row(k, t)).sort((a, b) => b.costUsd - a.costUsd || tokens(b) - tokens(a));
  // What no workflow step accounts for: chat messages, summaries, daily notes, customisation runs.
  const stepSum = byStep.reduce((t, s) => plus(t, s), empty());
  const outside = {};
  for (const f of FIELDS) outside[f] = Math.max(0, num(total[f]) - num(stepSum[f]));

  const runs = (Array.isArray(rt.agents) ? rt.agents : []).slice(-runLimit).reverse().map((r) => ({
    id: r.id, at: r.endedAt || r.startedAt || null, agent: r.tool || null, model: r.model || (r.usage && r.usage.model) || null,
    step: (r.flow && r.flow.step) || null, status: r.status || null, profile: r.profile || null, resumed: !!r.resumed,
    task: r.task || null, durationMs: r.usage ? num(r.usage.durationMs) : (r.startedAt && r.endedAt ? Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)) : 0),
    usage: r.usage ? {
      inputTokens: num(r.usage.inputTokens), outputTokens: num(r.usage.outputTokens), cacheReadTokens: num(r.usage.cacheReadTokens),
      cacheCreationTokens: num(r.usage.cacheCreationTokens), costUsd: typeof r.usage.costUsd === 'number' ? r.usage.costUsd : null,
    } : null,
  }));

  return {
    total: { ...total, tokens: tokens(total) },
    byDay, byAgent, byModel, byStep, outside: { ...outside, tokens: tokens(outside) }, runs,
    unreported: Object.values(unreported).reduce((n, v) => n + num(v), 0),
    hasData: total.runs > 0 || Object.keys(unreported).length > 0,
  };
}

module.exports = { summarize, tokens, FIELDS };
