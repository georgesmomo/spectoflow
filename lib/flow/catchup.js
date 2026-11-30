'use strict';
/*
 * Catch-up (D97d): the owner switches a workflow step ON after the code was generated (end-to-end tests that were off), and it must be taken into
 * account — without anyone remembering to ask.
 *
 *   in a run that goes on   the engine does it (engine.syncEnabled / markCatchUp): a check / build step whose place has passed becomes a CATCH-UP
 *                           that runs next; a design step stays skipped (`enabled-late`) and waits for the next request
 *   after a finished run    nothing is stored: `pending(root)` derives it — the newest finished run, the workflow file as it reads now, and what
 *                           that run (and the catch-up runs after it) really did. `spectoflow next` with no request starts a catch-up RUN holding
 *                           only those steps (flow/index.js startCatchUp)
 *
 * Deliver is never repeated by a catch-up: when it already ran, `next` / `done` offer a new delivery and the agent chooses.
 */
const store = require('../store');
const engine = require('./engine');
const expr = require('./expr');
const runs = require('./runs');
const kind = require('./kind');

const UNFINISHED = ['running', 'awaiting_approval', 'awaiting_answer', 'paused', 'interrupted', 'failed', 'blocked'];

// The newest finished full run, and which steps that run or the catch-up runs after it did (or were declined). null when a run is still open
// (it follows the file itself), when the newest full run did not finish, or when there is none.
function baseline(root) {
  const covered = new Set();
  for (const r of runs.list(root, { limit: 30 })) {
    if (UNFINISHED.includes(r.status)) return null;
    const s = runs.load(root, r.id);
    if (!s) continue;
    if (s.catchUpRun) {
      for (const id of s.order) if (s.nodes[id].state === 'done' || s.status === 'cancelled') covered.add(id);
      continue;
    }
    return s.status === 'done' ? { state: s, covered } : null;
  }
  return null;
}

// The check / build steps that are ON in workflow.md now and that the last finished run did not do: it had them off (or its workflow did not have
// them), the facts of that run call for them, and their agent / skill is installed. → { baseline, steps: [graph nodes] } | null
function pending(root) {
  const b = baseline(root);
  if (!b) return null;
  const graph = store.readWorkflowGraph(root);
  if (graph.errors.length) return null;
  const modulesLib = require('../modules');
  const steps = graph.nodes.filter((n) => {
    if (!n.enabled || kind.kindOf(n) !== 'check' || b.covered.has(n.id)) return false;
    const was = b.state.nodes[n.id];
    if (was && !(was.state === 'skipped' && was.skip && was.skip.code === 'disabled')) return false;
    if (n.when && !b.state.strict && !expr.evaluate(n.when, b.state.facts).value) return false;
    try { return modulesLib.stepResolves(root, n); } catch { return false; }
  });
  return steps.length ? { baseline: b.state, steps } : null;
}

// What switching ONE step on does, for the toggle's answer and `spectoflow workflow enable` (the file has just been written).
// → { step, mode: 'in-run' | 'next-turn' | 'next-request', steps? } | null (nothing to say: the step simply joins the run, or nothing is
// affected yet).  in-run: an open run takes it as a catch-up · next-turn: a catch-up run starts at the next `spectoflow next` (an agent turn) ·
// next-request: a design step applies to the next request.
function info(root, name) {
  const graph = store.readWorkflowGraph(root);
  if (graph.errors.length) return null;
  const slug = require('./parse').slug;
  const node = graph.nodes.find((n) => n.name === name || n.id === slug(name));
  if (!node || !node.enabled) return null;
  const open = runs.latest(root, { statuses: UNFINISHED });
  if (open) {
    const s = runs.load(root, open.id);
    const n = s && engine.syncWorkflow(s, graph.nodes).state.nodes[node.id];
    if (!n) return null;
    if (n.catchUp) return { step: node.name, mode: 'in-run' };
    if (n.skip && n.skip.code === 'enabled-late') return { step: node.name, mode: 'next-request' };
    return null;
  }
  if (kind.kindOf(node) === 'design') return runs.latest(root) ? { step: node.name, mode: 'next-request' } : null;
  const p = pending(root);
  return p && p.steps.some((x) => x.id === node.id) ? { step: node.name, mode: 'next-turn', steps: p.steps.map((x) => x.name) } : null;
}

// Deliver steps that finished BEFORE a catch-up step they are stale for (all those catch-ups are done now): the agent may offer a new delivery.
// Either inside the run (a catch-up step of a live run) or, for a catch-up RUN, in the run it follows. → [{ step, name, because: [names] }]
function redeliver(root, state) {
  const out = [];
  const caught = state.order.filter((id) => state.nodes[id].catchUp);
  const finished = caught.length && caught.every((id) => state.nodes[id].state === 'done');
  for (const id of state.order) {
    const n = state.nodes[id];
    if (n.state !== 'done' || !kind.isDeliver(n) || !n.staleAfter || !n.staleAfter.length) continue;
    if (!n.staleAfter.every((x) => state.nodes[x] && state.nodes[x].state === 'done')) continue;
    out.push({ step: id, name: n.name, because: n.staleAfter.map((x) => state.nodes[x].name) });
  }
  if (state.catchUpRun && state.catchUpOf && finished) {
    let before = null;
    try { before = runs.load(root, state.catchUpOf); } catch { before = null; }
    if (before) for (const id of before.order) if (before.nodes[id].state === 'done' && kind.isDeliver(before.nodes[id])) out.push({ step: id, name: before.nodes[id].name, because: caught.map((x) => state.nodes[x].name) });
  }
  return out;
}

module.exports = { baseline, pending, info, redeliver };
