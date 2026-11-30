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
 *
 * D97c: a run that ended without its final report (a kill, exit 143, Stop) is counted too — `partialRuns`, its tokens what its events showed, its cost
 * an estimate (`estUsd`) — so a total never says "all reported" with one missing. The sessions you ran in a terminal come from the agents' own
 * transcripts (lib/terminal-usage.js) and are summarised apart (`terminal`), with an estimated cost only for a model the dashboard's own runs priced
 * (`rateFor`); `grand` adds both and says what it includes. Tokens are split: input (uncached), output, cache read, cache write — "processed" is all
 * four, "new" leaves out the cache re-reads. The cost is the API LIST price of that usage: with a subscription login the person pays their plan, not this.
 */

const budgetLib = require('./budget');

// `estUsd` = the estimated cost of runs stopped before they could report one (a budget stop, D87): shown apart, never added to costUsd.
const FIELDS = ['runs', 'costRuns', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'costUsd', 'estUsd', 'durationMs', 'partialRuns'];
const empty = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
function plus(a, b) { const t = a || empty(); for (const f of FIELDS) t[f] += num(b && b[f]); return t; }
const row = (key, t, extra) => ({ key, ...FIELDS.reduce((o, f) => { o[f] = num(t && t[f]); return o; }, {}), ...(extra || {}) });
// What went through the model, whatever the cache did: the figure people compare.
const tokens = (t) => num(t.inputTokens) + num(t.outputTokens) + num(t.cacheReadTokens) + num(t.cacheCreationTokens);
// What the model had to produce or newly read: input that was not cached, the output, and what was written to the cache. Re-reading the cache
// (96% of an agent's tokens) is "processed", not "new" — D97c.
const newTokens = (t) => num(t.inputTokens) + num(t.outputTokens) + num(t.cacheCreationTokens);

// The budgets (D87) next to what was spent → { hasLimits, limits, bars[], last, warnings[] } — bars: one per ceiling that can be shown as
// "spent of limit" (today, the busiest tasks, the latest run); `last` = the last time a budget stopped or refused a run.
function budgetView(rt, L, now) {
  const u = rt.usage && typeof rt.usage === 'object' ? rt.usage : {};
  const b = rt.budget && typeof rt.budget === 'object' ? rt.budget : {};
  const bars = [];
  const bar = (id, label, metric, spent, limit) => ({ id, label, metric, spent, limit, pct: limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0, over: spent >= limit });
  const day = budgetLib.spentToday(rt, now);
  if (L.usd.perDay !== null) bars.push(bar('day-usd', 'Today', 'usd', day.usd, L.usd.perDay));
  if (L.tokens.perDay !== null) bars.push(bar('day-tokens', 'Today', 'tokens', day.tokens, L.tokens.perDay));
  if (L.usd.perTask !== null || L.tokens.perTask !== null) {
    const tasks = Object.entries(u.byTask && typeof u.byTask === 'object' ? u.byTask : {}).map(([k, t]) => ({ key: k, ...budgetLib.spendOf(t) })).sort((a, c) => c.usd - a.usd || c.tokens - a.tokens).slice(0, 5);
    for (const t of tasks) {
      if (L.usd.perTask !== null) bars.push(bar(`task-usd:${t.key}`, `Task ${t.key}`, 'usd', t.usd, L.usd.perTask));
      if (L.tokens.perTask !== null) bars.push(bar(`task-tokens:${t.key}`, `Task ${t.key}`, 'tokens', t.tokens, L.tokens.perTask));
    }
  }
  const lastRun = (Array.isArray(rt.agents) ? rt.agents : []).slice().reverse().find((r) => r.usage);
  if (lastRun && L.usd.perRun !== null && typeof lastRun.usage.costUsd === 'number') bars.push(bar('run-usd', 'Latest run', 'usd', lastRun.usage.costUsd, L.usd.perRun));
  if (lastRun && L.tokens.perRun !== null) bars.push(bar('run-tokens', 'Latest run', 'tokens', budgetLib.tokensOf(lastRun.usage), L.tokens.perRun));
  return {
    hasLimits: !!L.any, limits: { usd: L.usd, tokens: L.tokens }, bars,
    last: b.last && typeof b.last === 'object' ? b.last : null,
    // "No earlier run of <model> reported its cost" is said once, at the model's first run; it stops being true as soon as one run did (rc.6 test:
    // the Costs tab kept saying it after ten priced runs).
    warnings: Object.entries(b.warned && typeof b.warned === 'object' ? b.warned : {})
      .filter(([k]) => { const m = /^rate:(.+)$/.exec(k); const bm = m && u.byModel && u.byModel[m[1]]; return !(bm && num(bm.costRuns) > 0); })
      .map(([, w]) => String(w && w.text || '')).filter(Boolean).slice(-6),
  };
}

// The imported terminal sessions (lib/terminal-usage.js `read`) → the aggregate with tokens split four ways and a cost ESTIMATE only where the dashboard's
// own runs of that model reported a price. null when the import was not asked for. { available:false, pending } while nothing has been read yet.
function terminalView(rt, terminal) {
  if (!terminal || typeof terminal !== 'object') return null;
  if (!Array.isArray(terminal.groups)) return { available: false, pending: !!terminal.pending, total: null, byModel: [], byDay: [], byAgent: [], sources: [], excluded: null };
  const byModel = new Map(), byDay = new Map(), byAgent = new Map();
  const total = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cacheCreation1hTokens: 0, messages: 0, pricedTokens: 0, unpricedTokens: 0, estUsd: 0 };
  const bump = (map, key, t) => { const r = map.get(key) || { key, messages: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, estUsd: 0, pricedTokens: 0, unpricedTokens: 0 }; for (const f of ['messages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'estUsd', 'pricedTokens', 'unpricedTokens']) r[f] += t[f] || 0; map.set(key, r); };
  for (const g of terminal.groups) {
    const t = { messages: num(g.n), inputTokens: num(g.i), outputTokens: num(g.o), cacheReadTokens: num(g.cr), cacheCreationTokens: num(g.cw), cacheCreation1hTokens: num(g.cw1) };
    const all = tokens(t);
    const rate = g.agent === 'claude' ? budgetLib.rateFor(rt, g.model) : null; // a price learned from this project's own reports of THAT model, else none
    const est = rate ? rate * budgetLib.weighted(t, budgetLib.ratiosFor(rt, g.model)) : null;
    const priced = { ...t, estUsd: est === null ? 0 : est, pricedTokens: est === null ? 0 : all, unpricedTokens: est === null ? all : 0 };
    for (const f of ['messages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'cacheCreation1hTokens', 'estUsd', 'pricedTokens', 'unpricedTokens']) total[f] += priced[f] || 0;
    bump(byModel, g.model, priced); bump(byDay, g.day, priced); bump(byAgent, g.agent, priced);
  }
  const fin = (r) => ({ ...r, tokens: tokens(r), newTokens: newTokens(r), estUsd: r.pricedTokens > 0 ? r.estUsd : null, costComplete: r.unpricedTokens === 0 });
  const sort = (arr) => arr.sort((a, b) => b.tokens - a.tokens || String(a.key).localeCompare(String(b.key)));
  return {
    available: true, pending: false, updatedAt: terminal.updatedAt || null, complete: !!terminal.complete, stale: !!terminal.stale,
    sources: (terminal.sources || []).map((x) => ({ agent: x.agent, files: num(x.files), sessions: num(x.sessions) })),
    total: fin({ ...total, key: 'total' }),
    byModel: sort([...byModel.values()].map(fin)), byAgent: sort([...byAgent.values()].map(fin)),
    byDay: [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key)).map(fin),
    excluded: terminal.excluded ? { sessions: num(terminal.excluded.sessions), messages: num(terminal.excluded.n), tokens: num(terminal.excluded.tokens) } : null,
    seen: terminal.seen || null,
  };
}

// The run history is read a page at a time (D99b): newest first, `offset` runs skipped. project.read carries the first page (RUNS_PAGE) and the
// total; `costs.runs` fetches the others, so a long history never makes the payload grow. The runtime keeps the last 100 runs.
const RUNS_PAGE = 20, RUNS_PAGE_MAX = 50;
const clampInt = (v, lo, hi, dflt) => { const n = Math.floor(Number(v)); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
function runRow(r) {
  return {
    id: r.id, at: r.endedAt || r.startedAt || null, agent: r.tool || null, model: r.model || (r.usage && r.usage.model) || null,
    ...(r.usage && Array.isArray(r.usage.models) && r.usage.models.length ? { models: r.usage.models.slice(0, 8) } : {}), ...(r.modelAsked ? { modelAsked: String(r.modelAsked).slice(0, 100) } : {}),
    step: (r.flow && r.flow.step) || (r.flowAt && r.flowAt.step) || null, ...(r.flowAt && Array.isArray(r.flowAt.steps) && r.flowAt.steps.length > 1 ? { steps: r.flowAt.steps.slice(0, 8) } : {}), status: r.status || null, profile: r.profile || null, resumed: !!r.resumed,
    task: r.task || null, stopReason: r.stopReason || null, policyViolations: Array.isArray(r.policy) ? r.policy.length : 0, sandbox: r.sandbox ? r.sandbox.kind : null, durationMs: r.usage ? num(r.usage.durationMs) : (r.startedAt && r.endedAt ? Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)) : 0),
    usage: r.usage ? {
      inputTokens: num(r.usage.inputTokens), outputTokens: num(r.usage.outputTokens), cacheReadTokens: num(r.usage.cacheReadTokens),
      cacheCreationTokens: num(r.usage.cacheCreationTokens), costUsd: typeof r.usage.costUsd === 'number' ? r.usage.costUsd : null,
      ...(r.usage.costEstimated ? { estimated: true } : {}), ...(r.usage.partial ? { partial: true } : {}),
    } : null,
  };
}
// → { runs[], total, offset, limit, hasMore } — one page of the history, newest first.
function runsPage(runtime, { offset = 0, limit = RUNS_PAGE } = {}) {
  const all = runtime && Array.isArray(runtime.agents) ? runtime.agents.filter((r) => r && typeof r === 'object') : [];
  const lim = clampInt(limit, 1, RUNS_PAGE_MAX, RUNS_PAGE), off = clampInt(offset, 0, Math.max(0, all.length), 0);
  const end = all.length - off, start = Math.max(0, end - lim);
  return { runs: all.slice(start, Math.max(start, end)).reverse().map(runRow), total: all.length, offset: off, limit: lim, hasMore: start > 0 };
}

// → { total, byDay[], byAgent[], byModel[], byStep[], outside, runs[], runsTotal, runsPage, unreported, hasData, budget, terminal, grand }
function summarize(runtime, { runLimit = RUNS_PAGE, budgets, now, terminal } = {}) {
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

  const first = runsPage(rt, { offset: 0, limit: runLimit });
  const runs = first.runs;

  const term = terminalView(rt, terminal);
  const unrep = Object.values(unreported).reduce((n, v) => n + num(v), 0);
  const dash = { ...total, tokens: tokens(total), newTokens: newTokens(total) };
  // Everything this machine knows about: the dashboard's runs (reported costs, estimates apart) plus the terminal sessions found on disk.
  const tt = term && term.available ? term.total : null;
  const grand = {
    tokens: dash.tokens + (tt ? tt.tokens : 0), newTokens: dash.newTokens + (tt ? tt.newTokens : 0),
    inputTokens: dash.inputTokens + (tt ? tt.inputTokens : 0), outputTokens: dash.outputTokens + (tt ? tt.outputTokens : 0),
    cacheReadTokens: dash.cacheReadTokens + (tt ? tt.cacheReadTokens : 0), cacheCreationTokens: dash.cacheCreationTokens + (tt ? tt.cacheCreationTokens : 0),
    costUsd: dash.costUsd, estUsd: dash.estUsd + (tt && tt.estUsd ? tt.estUsd : 0),
    // Is every part priced? — the dashboard's runs that reported, plus the terminal tokens of models the dashboard priced.
    costComplete: dash.costRuns >= dash.runs + unrep && dash.estUsd === 0 && (!tt || tt.unpricedTokens === 0),
    includes: ['dashboard', ...(tt ? ['terminal'] : [])], terminalComplete: term ? !!(term.available && term.complete) : null,
  };
  return {
    total: dash,
    byDay, byAgent, byModel, byStep, outside: { ...outside, tokens: tokens(outside) }, runs, runsTotal: first.total, runsPage: first.limit,
    unreported: unrep,
    hasData: total.runs > 0 || Object.keys(unreported).length > 0 || !!(tt && tt.tokens > 0),
    dashboardHasData: total.runs > 0 || Object.keys(unreported).length > 0,
    budget: budgets ? budgetView(rt, budgets, now) : null,
    terminal: term, grand,
  };
}

module.exports = { summarize, runsPage, tokens, newTokens, FIELDS, RUNS_PAGE };
