'use strict';
/*
 * Budgets and the usage ledger (D87, migration 0013). The relay decides from these whether a run may start; the numbers it hands
 * the machine are what is LEFT, so the machine can stop the agent mid-run (lib/budget.js on the machine's side).
 *
 *   scope 'project'          what the whole project may spend
 *   scope 'account:<id>'     what the project may spend through one shared agent account (a run that used that account counts)
 *   limits                   perRunUsd · perDayUsd · perMonthUsd · perDayTokens · perMonthTokens — all optional; days and months are UTC
 *   tokens                   everything that went through the model, cache included (the same figure the Costs tab shows)
 */
const LIMITS = ['perRunUsd', 'perDayUsd', 'perMonthUsd', 'perDayTokens', 'perMonthTokens'];
const COLS = { perRunUsd: 'per_run_usd', perDayUsd: 'per_day_usd', perMonthUsd: 'per_month_usd', perDayTokens: 'per_day_tokens', perMonthTokens: 'per_month_tokens' };
const USD = new Set(['perRunUsd', 'perDayUsd', 'perMonthUsd']);
const MAX_USD = 1e6, MAX_TOKENS = 1e12;

const isNum = (v) => typeof v === 'number' && isFinite(v);
const dayOf = (at) => new Date(at === undefined ? Date.now() : at).toISOString().slice(0, 10);
const monthOf = (at) => dayOf(at).slice(0, 7);
const scopeKey = (accountId) => (accountId ? `account:${accountId}` : 'project');

// → null when fine, else why not. `null` as a value clears that ceiling.
function validateLimits(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'Send an object like { "perDayUsd": 20 }.';
  for (const [k, v] of Object.entries(body)) {
    if (['scope', 'accountId'].includes(k)) continue;
    if (!LIMITS.includes(k)) return `"${k}" is not a budget (${LIMITS.join(', ')}).`;
    if (v === null) continue;
    if (!isNum(v) || v <= 0) return `${k} must be a positive number, or null to remove it.`;
    if (USD.has(k) ? v > MAX_USD : (v > MAX_TOKENS || !Number.isInteger(v))) return `${k} is out of range${USD.has(k) ? '' : ' (a whole number of tokens)'}.`;
  }
  return null;
}

function createBudgetsModel(knex) {
  const toLimits = (row) => (row ? Object.fromEntries(LIMITS.map((k) => [k, row[COLS[k]] === null || row[COLS[k]] === undefined ? null : Number(row[COLS[k]])])) : null);

  // → { project: limits|null, accounts: { [accountId]: limits } }
  async function getBudgets(projectId) {
    const rows = await knex('project_budgets').where({ project_id: projectId });
    const out = { project: null, accounts: {} };
    for (const r of rows) { if (r.scope_key === 'project') out.project = toLimits(r); else if (r.account_id) out.accounts[r.account_id] = toLimits(r); }
    return out;
  }
  // Merge `body` into the scope's row (a null value removes that ceiling; a row with no ceiling left is deleted). → the limits now in force, or null.
  async function setBudget(projectId, accountId, body, userId) {
    const key = scopeKey(accountId);
    const existing = await knex('project_budgets').where({ project_id: projectId, scope_key: key }).first();
    const merged = { ...(toLimits(existing) || Object.fromEntries(LIMITS.map((k) => [k, null]))) };
    for (const k of LIMITS) if (body[k] !== undefined) merged[k] = body[k];
    if (LIMITS.every((k) => merged[k] === null)) { await knex('project_budgets').where({ project_id: projectId, scope_key: key }).delete(); return null; }
    const row = { account_id: accountId || null, updated_by: userId || null, updated_at: knex.fn.now(), ...Object.fromEntries(LIMITS.map((k) => [COLS[k], merged[k]])) };
    if (existing) await knex('project_budgets').where({ project_id: projectId, scope_key: key }).update(row);
    else await knex('project_budgets').insert({ project_id: projectId, scope_key: key, ...row });
    return merged;
  }
  async function deleteBudget(projectId, accountId) { return (await knex('project_budgets').where({ project_id: projectId, scope_key: scopeKey(accountId) }).delete()) > 0; }

  // One finished run, as a machine reported it. Idempotent on (project, run): the same run reported by its event and again by a snapshot counts once.
  async function recordUsage({ projectId, runId, at, actorUserId, accountId, agent, model, costUsd, costEstimated, tokens, status }) {
    if (!projectId || typeof runId !== 'string' || !runId || runId.length > 60) return false;
    const t = isNum(tokens) && tokens >= 0 ? Math.round(tokens) : 0;
    const c = isNum(costUsd) && costUsd >= 0 ? costUsd : null;
    if (!t && c === null) return false; // nothing was reported: nothing to count
    const when = Number.isFinite(Date.parse(at)) ? Date.parse(at) : Date.now();
    const res = await knex('usage_ledger').insert({
      project_id: projectId, run_id: runId, at: new Date(when), day: dayOf(when), month: monthOf(when), actor_user_id: actorUserId || null, account_id: accountId || null,
      agent: agent ? String(agent).slice(0, 30) : null, model: model ? String(model).slice(0, 100) : null, cost_usd: c, cost_estimated: !!costEstimated, tokens: t, status: status ? String(status).slice(0, 20) : null,
    }).onConflict(['project_id', 'run_id']).ignore();
    return !!res;
  }

  // What a project (or one account of it) spent on a UTC day / month → { usd, tokens, runs, unreported } (`unreported`: runs that said no cost).
  async function sumUsage(projectId, { day, month, accountId } = {}) {
    const q = knex('usage_ledger').where({ project_id: projectId });
    if (day) q.where({ day });
    if (month) q.where({ month });
    if (accountId) q.where({ account_id: accountId });
    const r = await q.select(knex.raw('COALESCE(SUM(cost_usd), 0) as usd'), knex.raw('COALESCE(SUM(tokens), 0) as tokens'), knex.raw('COUNT(*) as runs'), knex.raw('COALESCE(SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END), 0) as unreported')).first();
    return { usd: Number(r.usd) || 0, tokens: Number(r.tokens) || 0, runs: Number(r.runs) || 0, unreported: Number(r.unreported) || 0 };
  }

  return { getBudgets, setBudget, deleteBudget, recordUsage, sumUsage };
}

module.exports = { createBudgetsModel, validateLimits, LIMITS, dayOf, monthOf, scopeKey };
