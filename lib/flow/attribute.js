'use strict';
/*
 * Which workflow step did an agent run serve? (D97c)
 *
 * A run the dashboard starts for a workflow step carries its step (`flow.step`). A chat run does not — yet when the agent drives the flow itself
 * (`spectoflow next` / `done` inside the run) it did the Spec, the Plan, the Develop: all of it used to land in "Outside workflow runs". This looks
 * at the project's agent-driven flow run, at the time the run was alive, and says which steps were running meanwhile: the step with the longest
 * overlap is the run's step (`step`), the others are kept as `steps`. Pure but for reading the flow run's state file.
 */
const runs = require('./runs');

const ms = (iso) => { const t = Date.parse(iso); return isFinite(t) ? t : null; };

// from / to: ISO times (the run's start and end; `to` defaults to now). → { run, step, steps[] } or null (no agent-driven flow run overlapped it).
function attribute(root, { from, to } = {}) {
  const a = ms(from), b = ms(to || new Date().toISOString());
  if (a === null || b === null) return null;
  let list = [];
  try { list = runs.list(root, { limit: 6 }); } catch { return null; }
  for (const summary of list) {
    if (summary.driver !== 'agent') continue;
    const created = ms(summary.createdAt), updated = ms(summary.updatedAt);
    // A run still going has not been written for a while when its step simply keeps running: only a finished one that ended before this run is out.
    if ((created !== null && created > b) || (updated !== null && updated < a && !['running', 'awaiting_approval', 'awaiting_answer'].includes(summary.status))) continue;
    const state = runs.load(root, summary.id);
    if (!state || !state.nodes) continue;
    const overlaps = [];
    for (const id of state.order || Object.keys(state.nodes)) {
      const n = state.nodes[id];
      if (!n || !n.startedAt || n.state === 'skipped') continue;
      const s = ms(n.startedAt), e = n.endedAt ? ms(n.endedAt) : b; // a step still running ends when the run does
      if (s === null || e === null) continue;
      const o = Math.min(e, b) - Math.max(s, a);
      if (o > 0 || (s >= a && s <= b)) overlaps.push({ name: String(n.name || id), overlap: Math.max(0, o), startedAt: s });
    }
    if (!overlaps.length) continue;
    overlaps.sort((x, y) => y.overlap - x.overlap || y.startedAt - x.startedAt);
    return { run: summary.id, step: overlaps[0].name, steps: overlaps.map((o) => o.name).slice(0, 8) };
  }
  return null;
}

// The step running right now in the project's agent-driven flow run → { run, step } or null. (What a run that starts now is serving.)
function current(root) {
  let list = [];
  try { list = runs.list(root, { limit: 4 }); } catch { return null; }
  for (const summary of list) {
    if (summary.driver !== 'agent' || !['running', 'awaiting_approval', 'awaiting_answer'].includes(summary.status)) continue;
    const state = runs.load(root, summary.id);
    if (!state || !state.nodes) continue;
    const id = (state.order || Object.keys(state.nodes)).find((i) => state.nodes[i] && state.nodes[i].state === 'running');
    if (id) return { run: summary.id, step: String(state.nodes[id].name || id) };
  }
  return null;
}

// The highest permission profile the project's agent-driven flow run still needs ('deliver' when a `profile:deliver` step — Deliver — is enabled and
// not finished) or null. A chat run is ONE process with ONE profile for its whole life, and the agent runs the whole flow inside it: with 'build'
// the agent reached the Deliver step and was refused `docker`, `spectoflow env` and `spectoflow deliver` (found in the owner's real test, rc.6),
// then asked the person to type the commands. The grant is no wider than the step's own (resolveProfile still caps a remote caller and yolo,
// a policy gate still holds the step back in `next`, and `spectoflow deliver` still asks a person for a gated target).
function profileAhead(root) {
  let list = [];
  try { list = runs.list(root, { limit: 4 }); } catch { return null; }
  for (const summary of list) {
    if (summary.driver !== 'agent' || !['running', 'awaiting_approval', 'awaiting_answer'].includes(summary.status)) continue;
    const state = runs.load(root, summary.id);
    if (!state || !state.nodes) continue;
    const ahead = Object.keys(state.nodes).some((id) => { const n = state.nodes[id]; return n && n.profile === 'deliver' && ['pending', 'running', 'awaiting_approval', 'awaiting_answer', 'blocked'].includes(n.state); });
    return ahead ? 'deliver' : null;
  }
  return null;
}

module.exports = { attribute, current, profileAhead };
