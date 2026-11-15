'use strict';
/*
 * Task statuses kept truthful (D91). A plan task line says where it is: `- [ ] T-012 Title` (to do), `%in_progress`, `%to_validate`,
 * `%blocked`, `%to_analyze`, `- [x]` (done). A real run showed an agent ticking tasks straight from `[ ]` to `[x]`: the dashboard's
 * "In progress" and "To validate" stayed at 0 and the user never got to validate anything. One command moves a task — a line edit, nothing
 * else — and what it means depends on the autonomy mode, the same rule everywhere (the engine's Develop hook, the CLI, the brain):
 *
 *   start    → in progress
 *   finish   → "to validate" in guided / assisted modes (manual, semi: the user validates in the dashboard);
 *              done directly in autonomous / yolo (autopilot, yolo: nobody is waiting to validate)
 *   done     → the same as finish, unless the user said so themselves (`confirmed`)
 *   block    → blocked        todo → back to to do
 *
 * Every change leaves a trace under the task in the plan (D94): `- log: 2026-11-15 13:31 in_progress → to_validate @claude-code · what was done; what to check`
 * (store.setTaskStatus) — who, from → to, when, one line. `note` is that line; `by` who did it.
 */
const store = require('./store');

const AUTONOMOUS = new Set(['autopilot', 'yolo']);
const ACTIONS = ['start', 'finish', 'review', 'done', 'block', 'todo'];
const LABEL = { todo: 'to do', in_progress: 'in progress', to_validate: 'to validate', to_analyze: 'to analyze', blocked: 'blocked', done: 'done' };

const modeOf = (root) => { const m = String((store.readConfig(root) || {}).mode || 'semi'); return m; };
// What "I finished implementing it" means in this project's mode.
const finishedStatus = (root) => (AUTONOMOUS.has(modeOf(root)) ? 'done' : 'to_validate');

// Every task, in plan order → [{ id, title, status, file, phase, owner }]
function list(root) {
  const out = [];
  for (const pl of store.readPlans(root)) for (const ph of pl.phases) for (const t of ph.tasks) out.push({ id: t.id, title: t.title, status: t.status, file: pl.file, phase: ph.title, owner: t.owner || null });
  return out;
}

// "T-001 T-003", "T-001,T-003", "T-001..T-005" (every task from one to the other, in plan order) → { ids, unknown }
function expand(root, specs) {
  const all = list(root);
  const ids = [], unknown = [];
  const push = (id) => { if (!ids.includes(id)) ids.push(id); };
  for (const raw of (Array.isArray(specs) ? specs : [specs]).flatMap((s) => String(s || '').split(/[,\s]+/)).filter(Boolean)) {
    const range = raw.match(/^(.+?)\.\.(.+)$/);
    if (range) {
      const a = all.findIndex((t) => t.id === range[1]), b = all.findIndex((t) => t.id === range[2]);
      if (a < 0 || b < 0 || all[a].file !== all[b].file) { unknown.push(raw); continue; }
      all.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((t) => push(t.id));
    } else if (all.some((t) => t.id === raw)) push(raw);
    else unknown.push(raw);
  }
  return { ids, unknown };
}

// action on ids → { changed: [{ id, from, to }], unchanged: [id], unknown: [string], note }
// opts: { confirmed (the user said "it is done"), note (the one-line comment of the history entry), by (who: an agent id, "me", "spectoflow"), mode }
function apply(root, action, specs, opts = {}) {
  if (!ACTIONS.includes(action)) throw new Error(`unknown action "${action}" — one of: ${ACTIONS.join(', ')}`);
  const { ids, unknown } = expand(root, specs);
  const all = list(root);
  const autonomous = AUTONOMOUS.has(opts.mode || modeOf(root));
  let to = { start: 'in_progress', finish: autonomous ? 'done' : 'to_validate', review: autonomous ? 'done' : 'to_validate', done: (autonomous || opts.confirmed) ? 'done' : 'to_validate', block: 'blocked', todo: 'todo' }[action];
  const out = { changed: [], unchanged: [], unknown, mode: opts.mode || modeOf(root), note: null };
  if (action === 'done' && !autonomous && !opts.confirmed) out.note = `mode ${out.mode}: the user validates — set to validate, not done (they confirm it in the dashboard, or say so and re-run with --confirmed)`;
  for (const id of ids) {
    const t = all.find((x) => x.id === id);
    if (t.status === to) { out.unchanged.push(id); continue; }
    store.setTaskStatus(root, t.file, id, to, { by: opts.by || null, note: opts.note || null });
    out.changed.push({ id, from: t.status, to });
  }
  return out;
}

module.exports = { AUTONOMOUS, ACTIONS, LABEL, modeOf, finishedStatus, list, expand, apply };
