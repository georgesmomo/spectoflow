'use strict';
/*
 * Governance for an agent that drives the flow itself (`spectoflow next` / `done`, D88). Under the dashboard, a supervising process
 * (lib/dashboard/runner.js) spawns the agent, meters it and watches what it writes. In the simple local mode nobody does: the agent
 * runs its own commands. What spectoflow CAN do there, at the two moments it is called:
 *
 *   next   refuse to hand out work when the day / task budget is already spent (from the usage recorded so far), and — when a step
 *          starts — take a snapshot of the folder (lib/run-guard.js: the base commit, the files the forbid rules match, the files that
 *          were already modified), kept in the run's folder.
 *   done   look again and compare with that snapshot: a forbidden path written, or more files changed than `limit files:` allows,
 *          and `done` refuses — the step stays running until the change is undone.
 *
 * What it cannot do, and says so: stop an agent in the middle of a step (only the dashboard's runner owns the process), meter a
 * session it does not run (usage is whatever was recorded: a dashboard run, or `spectoflow done --tokens/--usd` reported by the agent
 * or a hook), or hold back an agent that deliberately cheats (it can abort the run and start another one, which moves the base; it can
 * run `spectoflow flow approve` through a terminal it fakes). The refusals protect against the honest mistake and leave a trace in
 * the run's log; a hard guarantee needs the dashboard runner, the sandbox, or a git hook / CI on the repository.
 */
const fs = require('fs');
const path = require('path');
const runs = require('./runs');
const runGuard = require('../run-guard');
const policyLib = require('../policy');
const budgetLib = require('../budget');
const store = require('../store');

const fileOf = (root, runId, nodeId) => {
  if (!runs.validId(runId)) throw new Error('not a run id');
  return path.join(root, '.spectoflow', 'runs', runId, `guard-${String(nodeId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
};

// The folder as it is now, kept for the step `nodeId` of the run → true when a snapshot was written. Never throws.
function takeBase(root, state, nodeId) {
  try {
    const rules = (state.policy && state.policy.rules) || [];
    const g = runGuard.begin({ cwd: root, rules, facts: state.facts });
    const snap = g.snapshot();
    if (!snap) return false;
    const fp = fileOf(root, state.runId, nodeId);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snap), 'utf8');
    fs.renameSync(tmp, fp);
    return true;
  } catch { return false; }
}

// What the step changed since its snapshot → { checked, violations, unchecked, changed, filesChanged }.
// checked:false = there is no snapshot (the step was not started with `next`): nothing can be said about what it did.
function check(root, state, nodeId) {
  let snap = null;
  try { snap = JSON.parse(fs.readFileSync(fileOf(root, state.runId, nodeId), 'utf8')); } catch { /* none */ }
  if (!snap || snap.v !== 1) return { checked: false, violations: [], changed: [], unchecked: ['no snapshot of the folder was taken when this step started (it was not started with `spectoflow next`), so what it changed cannot be told apart from what was already there'] };
  try {
    const rules = (state.policy && state.policy.rules) || [];
    const g = runGuard.begin({ cwd: root, rules, facts: state.facts, base: snap });
    const r = g.finish();
    return { checked: true, violations: r.violations, changed: r.changed, filesChanged: r.filesChanged, unchecked: r.unchecked };
  } catch (e) { return { checked: false, violations: [], changed: [], unchecked: [`policy check failed: ${e.message}`] }; }
}

function clear(root, runId, nodeId) {
  try { fs.rmSync(fileOf(root, runId, nodeId), { force: true }); } catch { /* best effort */ }
}

// The day / task ceiling already reached by what was recorded → null when there is room, else { code, message, scope, metric }.
// (A per-run ceiling cannot be applied: nothing here meters a run.)
function budgetBlock(root, { task, now } = {}) {
  try {
    const g = budgetLib.gate(root, { task: task || null, now, runtime: store.readRuntime(root), reportsUsage: false });
    if (g.ok) return null;
    const b = g.blocked;
    return { code: 'budget-exceeded', scope: b.scope, metric: b.metric, message: b.message, limit: b.limit, spent: b.spent };
  } catch { return null; }
}

// `spectoflow done --tokens N --usd X`: what the agent (or a hook that knows) says the step cost — recorded as the `agent-session`
// agent, so the Costs tab and the budgets count it, and it is never mistaken for a metered run.
function recordSelfReported(root, { tokens, usd, task, step, at } = {}) {
  const t = Number(tokens), u = Number(usd);
  const hasT = isFinite(t) && t > 0, hasU = isFinite(u) && u > 0;
  if (!hasT && !hasU) return false;
  const usage = { inputTokens: hasT ? Math.floor(t) : 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, durationMs: 0, ...(hasU ? { costUsd: u } : {}) };
  require('../usage').mutateRuntime(root, (rt) => require('../usage').addUsage(rt, 'agent-session', usage, at, { task, step }));
  return true;
}

module.exports = { takeBase, check, clear, budgetBlock, recordSelfReported, fileOf, summarize: policyLib.summarize };
