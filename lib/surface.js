'use strict';
/*
 * Which surface is an agent working on (D93)? The words it should produce depend on it:
 *   dashboard  the dashboard started this run (lib/dashboard/runner.js sets SPECTOFLOW_DASHBOARD_RUN=1 for every agent it spawns): its
 *              output is read by the dashboard — `::spectoflow` progress lines and `::spectoflow ask` questions are for it.
 *   terminal   anything else: a person reads the agent's own terminal. A `::spectoflow …` line there is noise (the first real terminal
 *              test printed one) — progress goes through `spectoflow done --summary`, questions through the agent's own tool and
 *              `spectoflow ask`, which also shows them in the dashboard.
 * Robust by default: no variable = terminal. The variable is set by us and removed from a user's own environment, never inferred from output.
 */
const adapters = require('./adapters');

const ENV = 'SPECTOFLOW_DASHBOARD_RUN';
const isDashboardRun = (env = process.env) => !!env && env[ENV] === '1';
const of = (env = process.env) => (isDashboardRun(env) ? 'dashboard' : 'terminal');

// The agent whose shell this is, from the variables its CLI puts in the environment of the commands it runs (registry `shellEnv`).
// null when none is known: spectoflow then says the same thing for every agent.
function detectAgent(env = process.env) {
  for (const a of adapters.REGISTRY) {
    if ((a.shellEnv || []).some((k) => env && env[k] !== undefined && env[k] !== '')) return a.id;
  }
  return null;
}

// The reporting rule `next` prints with the steps it hands out.
function line(env = process.env) {
  if (isDashboardRun(env)) return 'Surface: dashboard run. Report with `::spectoflow` lines as the skill says; questions are ONE `::spectoflow ask {…}` line, then stop. A sign-off of a finished step while a gate waits for that same approval: add `"kind":"approval"`, the approving option first — their pick opens the gate (no second Approve card; never `flow approve`). Trying the app: `npm start` with the run_in_background option of your shell tool option (never a trailing `&`), `curl -s http://localhost:<port>/…` (no `-o`), then stop it.';
  const id = detectAgent(env), h = id && adapters.askHint(id);
  return 'Surface: terminal. Do NOT print `::spectoflow …` lines (the skills mention them for runs the dashboard starts; here they only clutter the screen): your `spectoflow done --summary` is the report. '
    + 'Ask the user with a selectable question — `spectoflow ask "<question>" --option "Label|why" …` first (the dashboard shows it), then '
    + (h ? `your own tool, ${h.tool}: ${h.how}` : 'your own selectable-question tool (spectoflow ask --how), or numbered options if you have none')
    + ' — and `spectoflow ask --answer "<their choice>"` after.';
}

module.exports = { ENV, isDashboardRun, of, detectAgent, line };
