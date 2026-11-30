'use strict';
/*
 * Enforced budgets (D87). `.spectoflow/config.json → budgets` (writable on this machine only — never through the online
 * relay, like `remoteRuns`) puts a ceiling on what agent runs may spend:
 *
 *   "budgets": { "perRun": 0.5, "perDay": 5, "perTask": 2, "tokens": { "perRun": 400000, "perDay": 3000000, "perTask": 1000000 } }
 *
 * USD for the first three, a token count (everything that went through the model, cache included — the figure the Costs tab
 * shows) for `tokens`. All optional; a day is a UTC day, like the Costs tab's days. A team server can add its own ceilings to a
 * remote run (`remote`: { perRunUsd, remainingUsd, remainingTokens } on the op frame); the tighter one wins.
 *
 * What is enforced, and when:
 *   before a run   the room left is worked out from what the project already spent (today, on that task) — no room: the run
 *                  does not start (`budget-exceeded`); some room: it becomes the run's cap.
 *   during a run   the agent's usage events are fed to a meter (lib/agent-output.js `progress()`); crossing the cap stops the agent
 *                  (SIGTERM) and the run is recorded as stopped by `budget-exceeded`; a workflow run goes `blocked`.
 *
 * Honest by construction (docs/refonte-1.0-plan.md: "never pretend"):
 *   tokens   exact, read from the agent's own events.
 *   USD      Claude Code reports a cost only when a run ends, so mid-run the cost is ESTIMATED — from the tokens so far and the
 *            cost per token this project's earlier runs of the same model really reported (the price list is not guessed: the
 *            ratios between token kinds are learned from the runs' own cost breakdowns when there are enough of them, else
 *            fixed per model family — see lib/pricing.js — and only the unit price is learned from the totals). The estimate is only a stop signal and is marked as an estimate wherever it is recorded; the
 *            spend that counts is the reported one. No earlier report for the model: no mid-run USD stop yet, said once.
 *   no usage an agent that reports nothing (plain-text agents) cannot be metered at all: said once, never guessed.
 */
const store = require('./store');
const pricing = require('./pricing');

const LIMIT_KEYS = ['perRun', 'perDay', 'perTask'];
const MAX_USD = 1e6, MAX_TOKENS = 1e12;

const isNum = (v) => typeof v === 'number' && isFinite(v);
const money = (v) => (isNum(v) && v > 0 && v <= MAX_USD ? v : null);
const count = (v) => (isNum(v) && v >= 1 && v <= MAX_TOKENS ? Math.floor(v) : null);

// What a settings patch may carry → null when fine, else why not. `null` / `{}` clears the budgets.
function validate(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'budgets must be an object like { "perRun": 0.5, "perDay": 5 }.';
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'tokens') {
      if (v === null) continue;
      if (typeof v !== 'object' || Array.isArray(v)) return 'budgets.tokens must be an object like { "perRun": 400000 }.';
      for (const [tk, tv] of Object.entries(v)) {
        if (!LIMIT_KEYS.includes(tk)) return `budgets.tokens.${tk} is not a budget (perRun, perDay, perTask).`;
        if (tv !== null && !(Number.isInteger(tv) && count(tv) !== null)) return `budgets.tokens.${tk} must be a whole number of tokens, or null.`;
      }
    } else if (LIMIT_KEYS.includes(k)) {
      if (v !== null && money(v) === null) return `budgets.${k} must be a positive amount in USD, or null.`;
    } else return `budgets.${k} is not a budget (perRun, perDay, perTask, tokens).`;
  }
  return null;
}

// Config value → { usd:{perRun,perDay,perTask}, tokens:{…}, any } with only valid numbers kept (null elsewhere).
function normalize(raw) {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const t = b.tokens && typeof b.tokens === 'object' && !Array.isArray(b.tokens) ? b.tokens : {};
  const usd = {}, tokens = {};
  for (const k of LIMIT_KEYS) { usd[k] = money(b[k]); tokens[k] = count(t[k]); }
  return { usd, tokens, any: LIMIT_KEYS.some((k) => usd[k] !== null || tokens[k] !== null) };
}
const read = (root) => normalize((store.readConfig(root) || {}).budgets);

// ---- what has been spent ------------------------------------------------------------------------------------------

const tokensOf = (t) => (Number(t && t.inputTokens) || 0) + (Number(t && t.outputTokens) || 0) + (Number(t && t.cacheReadTokens) || 0) + (Number(t && t.cacheCreationTokens) || 0);
const dayKey = (at) => new Date(at === undefined ? Date.now() : at).toISOString().slice(0, 10);
// Reported cost plus the estimated cost of runs that were stopped before they could report (`estUsd`).
const spendOf = (t) => ({ usd: (Number(t && t.costUsd) || 0) + (Number(t && t.estUsd) || 0), tokens: tokensOf(t), runs: Number(t && t.runs) || 0 });
const spentToday = (rt, now) => spendOf(rt && rt.usage && rt.usage.byDay && rt.usage.byDay[dayKey(now)]);
const spentTask = (rt, task) => spendOf(task && rt && rt.usage && rt.usage.byTask && rt.usage.byTask[task]);

// ---- cost per token, learned ----------------------------------------------------------------------------------------

// The relative price of each kind of token comes from lib/pricing.js (D97c): learned from the cost breakdowns this project's own runs reported
// (Claude Code's per-model cost), else the model family's constants, else Anthropic's published multipliers (output 5×, cache read 0.1×,
// cache write 1.25× / 2×). One ratio for every model was wrong: for claude-fable-5-2 the real cache-read price was 0.025× — 4× less.
// cost = unit × (input + 5·output + r·cacheRead + 1.25·cache5mWrite + 2·cache1hWrite)
const weighted = (t, ratios) => pricing.weighted(t, ratios || pricing.DEFAULT_RATIOS);
const ratiosFor = (rt, model) => pricing.ratiosFor(rt, model);
// → USD per weighted token for `model`, from what this project's earlier runs of it reported, or null (never reported / mixed).
function rateFor(rt, model) {
  const t = model && rt && rt.usage && rt.usage.byModel && rt.usage.byModel[model];
  if (!t || !(t.costRuns > 0) || t.costRuns !== t.runs) return null; // a run with no cost in the total would skew the unit price
  const w = weighted(t, ratiosFor(rt, model));
  return w > 0 && isNum(t.costUsd) && t.costUsd > 0 ? t.costUsd / w : null;
}
// `ratios`: lib/pricing.js ratiosFor(runtime, model) — the default ones when omitted.
const estimateUsd = (progress, rate, ratios) => (rate && progress ? rate * weighted(progress, ratios) : null);

// ---- the room a run has --------------------------------------------------------------------------------------------

const fmt = (usd) => (usd >= 1 ? `$${usd.toFixed(2)}` : usd >= 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(4)}`);
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M tokens` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k tokens` : `${n} tokens`);
const SCOPES = { run: 'per-run', day: 'daily', task: 'per-task', server: 'team server' };

// opts: { limits (normalize()), runtime, task, now, remote }. → { active, usd, tokens, bindingUsd, bindingTokens, blocked }
//   usd / tokens   the cap for THIS run (null = none); bindingX = { scope, limit, spent } of the ceiling that sets it
//   blocked        { scope, metric, message, limit, spent } when a ceiling is already reached → the run must not start
function room({ limits, runtime, task, now, remote } = {}) {
  const L = limits || normalize(null);
  const day = spentToday(runtime, now), tk = spentTask(runtime, task);
  const rem = remote && typeof remote === 'object' ? remote : {};
  const out = { active: false, usd: null, tokens: null, bindingUsd: null, bindingTokens: null, blocked: null };
  const consider = (metric, scope, limit, spent) => {
    if (limit === null || limit === undefined || !isNum(limit)) return;
    out.active = true;
    const left = limit - spent;
    if (left <= 0 && !out.blocked) {
      const show = metric === 'usd' ? fmt : fmtTokens;
      out.blocked = { scope, metric, limit, spent, message: `${SCOPES[scope]} ${metric === 'usd' ? 'budget' : 'token budget'} reached (${show(spent)} of ${show(limit)})` };
    }
    const key = metric === 'usd' ? 'usd' : 'tokens', bind = metric === 'usd' ? 'bindingUsd' : 'bindingTokens';
    if (out[key] === null || left < out[key]) { out[key] = Math.max(0, left); out[bind] = { scope, limit, spent }; }
  };
  consider('usd', 'run', L.usd.perRun, 0); consider('usd', 'day', L.usd.perDay, day.usd); consider('usd', 'task', L.usd.perTask, tk.usd);
  consider('tokens', 'run', L.tokens.perRun, 0); consider('tokens', 'day', L.tokens.perDay, day.tokens); consider('tokens', 'task', L.tokens.perTask, tk.tokens);
  if (isNum(rem.perRunUsd)) consider('usd', 'server', rem.perRunUsd, 0);
  if (isNum(rem.remainingUsd)) consider('usd', 'server', rem.remainingUsd, 0);
  if (isNum(rem.remainingTokens)) consider('tokens', 'server', rem.remainingTokens, 0);
  return out;
}

// Watches ONE run. `progress` = lib/agent-output.js parser.progress(): { inputTokens, …, model, costUsd } or null.
// check(progress) → null while within the cap, else { reason:'budget-exceeded', scope, metric, message, usd?, tokens?, estimated }.
function createMeter(r, { runtime } = {}) {
  const rates = new Map(); // per model: a run can involve several (sub-agents)
  const rateOf = (model) => { if (!rates.has(model)) rates.set(model, rateFor(runtime, model)); return rates.get(model); };
  return {
    active: !!(r && (r.usd !== null || r.tokens !== null)),
    check(progress) {
      if (!progress) return null;
      const t = tokensOf(progress);
      if (r.tokens !== null && t >= r.tokens) {
        const b = r.bindingTokens;
        return { reason: 'budget-exceeded', scope: b.scope, metric: 'tokens', tokens: t, limit: b.limit, estimated: false, message: `${SCOPES[b.scope]} token budget reached (${fmtTokens(b.spent + t)} of ${fmtTokens(b.limit)})` };
      }
      if (r.usd !== null) {
        let usd = isNum(progress.costUsd) ? progress.costUsd : null, estimated = false;
        if (usd === null && progress.model) { usd = estimateUsd(progress, rateOf(progress.model), ratiosFor(runtime, progress.model)); estimated = usd !== null; }
        if (usd !== null && usd >= r.usd) {
          const b = r.bindingUsd;
          return { reason: 'budget-exceeded', scope: b.scope, metric: 'usd', usd, limit: b.limit, estimated, message: `${SCOPES[b.scope]} budget reached (${estimated ? '≈ ' : ''}${fmt(b.spent + usd)} of ${fmt(b.limit)}${estimated ? ', estimated from the tokens so far' : ''})` };
        }
      }
      return null;
    },
    // Can the USD cap be watched mid-run for this model? false = only checked when the run reports its cost.
    canWatchUsd: (model) => r.usd === null || rateOf(model) !== null,
  };
}

// Before a run → { ok:true, room, meter } | { ok:false, blocked }. `reportsUsage`: whether the agent says what it used.
function gate(root, { task, now, remote, runtime, reportsUsage } = {}) {
  const limits = read(root);
  const rm = room({ limits, runtime: runtime || store.readRuntime(root), task, now, remote });
  if (rm.blocked) return { ok: false, blocked: rm.blocked, room: rm };
  return { ok: true, room: rm, meter: rm.active && reportsUsage !== false ? createMeter(rm, { runtime: runtime || store.readRuntime(root) }) : null, limits };
}

// What a relay op frame adds for a run ({ budget: { perRunUsd, remainingUsd, remainingTokens } } — the team server's own ceilings,
// D87) → the same shape, numbers only (anything else is dropped), or undefined.
function fromOpFrame(meta) {
  const b = meta && meta.budget && typeof meta.budget === 'object' ? meta.budget : null;
  if (!b) return undefined;
  const out = {};
  for (const k of ['perRunUsd', 'remainingUsd', 'remainingTokens']) if (isNum(b[k]) && b[k] >= 0 && b[k] <= MAX_TOKENS) out[k] = b[k];
  return Object.keys(out).length ? out : undefined;
}

// A settings patch's `budgets` → what config.json keeps: only valid numbers, no empty tables → an object, or null (nothing left).
function clean(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const n = normalize(raw);
  const out = {};
  for (const k of LIMIT_KEYS) if (n.usd[k] !== null) out[k] = n.usd[k];
  const tokens = {};
  for (const k of LIMIT_KEYS) if (n.tokens[k] !== null) tokens[k] = n.tokens[k];
  if (Object.keys(tokens).length) out.tokens = tokens;
  return Object.keys(out).length ? out : null;
}

module.exports = {
  fromOpFrame, clean,
  LIMIT_KEYS, validate, normalize, read, room, createMeter, gate, rateFor, ratiosFor, estimateUsd, weighted, tokensOf, spentToday, spentTask, dayKey, spendOf, fmt, fmtTokens, SCOPES,
};
