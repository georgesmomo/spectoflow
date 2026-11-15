'use strict';
/*
 * The safety net behind `spectoflow task` (D91). An agent that never calls it still leaves truthful statuses, because the engine moves the
 * tasks of the run's plan at the two edges of the implementation step (any step whose capability is `implementation`, whoever drives it —
 * `spectoflow next` / `done` or the dashboard's orchestrator):
 *
 *   the step starts   the plan's tasks that are still to do go "in progress" (the owner `ops` ones — delivery — wait for their own step);
 *                     a snapshot of every status is kept in the run's folder;
 *   the step is done  what the agent finished goes where the mode says (lib/tasks.js: "to validate" in manual / semi, done in autopilot /
 *                     yolo) — a `[x]` the agent ticked itself in a mode that needs the user's validation becomes "to validate"; a task
 *                     we started and the agent never touched goes back to "to do" (it was not implemented).
 *
 * Which tasks: `--task T-012` runs → that task; otherwise the plan file(s) the run's planning step named as its artifact. Nothing to
 * go on (a bug fix with no plan) → nothing is touched. Never throws, never fails a step.
 */
const fs = require('fs');
const path = require('path');
const store = require('../store');
const tasks = require('../tasks');
const runs = require('./runs');

const snapFile = (root, runId, nodeId) => path.join(root, '.spectoflow', 'runs', runId, `tasks-${String(nodeId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

// The ids of the tasks this run is about.
function scope(root, state) {
  const all = tasks.list(root);
  if (state.task) return all.filter((t) => t.id === state.task);
  const plansDir = store.resolvePlansDir(root, store.readConfig(root));
  const files = new Set();
  for (const id of state.order) {
    const n = state.nodes[id];
    if (!n || n.cap !== 'planning') continue;
    for (const a of n.artifacts || []) {
      const rel = String(a).replace(/\\/g, '/').replace(/^\.\//, '');
      if (rel.startsWith(plansDir + '/') && rel.endsWith('.md')) files.add(path.posix.basename(rel));
    }
  }
  return all.filter((t) => files.has(t.file));
}

function onBegin(root, state, nodeId) {
  const out = { started: [] };
  try {
    const mine = scope(root, state);
    if (!mine.length) return out;
    const snap = { v: 1, at: new Date().toISOString(), tasks: Object.fromEntries(mine.map((t) => [t.id, t.status])), auto: [] };
    const todo = mine.filter((t) => t.status === 'todo' && t.owner !== 'ops');
    if (todo.length) {
      const r = tasks.apply(root, 'start', todo.map((t) => t.id), { by: 'spectoflow', note: `the "${state.nodes[nodeId].name}" step started` });
      snap.auto = r.changed.map((x) => x.id);
      out.started = snap.auto;
    }
    fs.mkdirSync(path.dirname(snapFile(root, state.runId, nodeId)), { recursive: true });
    fs.writeFileSync(snapFile(root, state.runId, nodeId), JSON.stringify(snap), 'utf8');
  } catch { /* a status is a convenience: never fail the step */ }
  return out;
}

function onDone(root, state, nodeId) {
  const out = { moved: [], reverted: [] };
  try {
    let snap = null;
    try { snap = JSON.parse(fs.readFileSync(snapFile(root, state.runId, nodeId), 'utf8')); } catch { /* none: begin was not seen */ }
    if (!snap || snap.v !== 1) return out;
    const finished = tasks.finishedStatus(root);
    const now = new Map(tasks.list(root).map((t) => [t.id, t.status]));
    const finish = [], revert = [];
    for (const [id, before] of Object.entries(snap.tasks)) {
      const cur = now.get(id);
      if (!cur || before === 'done') continue; // gone, or finished before this step: not its business
      if (cur === 'done' || (cur === 'in_progress' && !snap.auto.includes(id))) { if (cur !== finished) finish.push(id); }
      else if (cur === 'in_progress' && snap.auto.includes(id)) revert.push(id);
    }
    // An agent that started a task itself and left it open still gets it closed: the implementation step is over.
    // The step's own hand-off note is the history's comment: "what was done" (the user reads it when it goes to "to validate").
    const said = String((state.nodes[nodeId] && state.nodes[nodeId].summary) || '').replace(/\s+/g, ' ').trim();
    const byWho = (state.by && state.by.agent) || 'spectoflow';
    if (finish.length) out.moved = tasks.apply(root, 'finish', finish, { by: byWho, note: said || `the "${state.nodes[nodeId].name}" step is done` }).changed;
    if (revert.length) out.reverted = tasks.apply(root, 'todo', revert, { by: 'spectoflow', note: 'not implemented in this step' }).changed;
    try { fs.rmSync(snapFile(root, state.runId, nodeId), { force: true }); } catch { /* best effort */ }
  } catch { /* never fail the step */ }
  return out;
}

const isImplementation = (state, nodeId) => !!(state && state.nodes[nodeId] && state.nodes[nodeId].cap === 'implementation');

module.exports = { onBegin, onDone, isImplementation, scope };
