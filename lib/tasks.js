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
 * How many tasks are in progress at once is capped by `config.json → maxParallelTasks` (D95b, default 1): `start` refuses beyond it,
 * the engine's net starts only that many, and `next(…)` says which task to start after one is finished.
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

// `- note: depends on T-003, T-004` under a task → the ids it waits for (any note that says "depends on" / "after" followed by task ids).
function dependsOf(comments) {
  const ids = [];
  for (const c of comments || []) {
    const m = String(c).match(/\b(?:depends on|after|needs|blocked by)\b(.*)$/i);
    if (m) for (const x of m[1].match(/\bT-\d+\b/g) || []) if (!ids.includes(x)) ids.push(x);
  }
  return ids;
}

// Every task, in plan order → [{ id, title, status, file, phase, owner, after }]
function list(root) {
  const out = [];
  for (const pl of store.readPlans(root)) for (const ph of pl.phases) for (const t of ph.tasks) out.push({ id: t.id, title: t.title, status: t.status, file: pl.file, phase: ph.title, owner: t.owner || null, after: dependsOf(t.comments), history: t.history || [] });
  return out;
}

// ---- how many at once (D95b) -----------------------------------------------------------------------------------------
const MAX_PARALLEL_LIMIT = 50;
const validParallel = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_PARALLEL_LIMIT;
// config.json → maxParallelTasks: an integer >= 1; absent or anything else = 1 (one task at a time).
const maxParallel = (root) => { const v = (store.readConfig(root) || {}).maxParallelTasks; return validParallel(v) ? v : 1; };
const inProgress = (all) => all.filter((t) => t.status === 'in_progress');
// A task waits for another one until that one is implemented ("to validate" counts: waiting for the user's check would stall the plan).
const isOpen = (t) => t && !['done', 'to_validate'].includes(t.status);
// The tasks that could be started now, in plan order: to do, not the delivery's (owner ops), no unfinished dependency.
// opts: { files: [plan file names] (default every plan), ids: [restrict to these], deps: false (ignore "depends on" notes) }
function startable(root, { files, ids, all, deps = true } = {}) {
  all = all || list(root);
  const byId = new Map(all.map((t) => [t.id, t]));
  return all.filter((t) => t.status === 'todo' && t.owner !== 'ops'
    && (!files || files.includes(t.file)) && (!ids || ids.includes(t.id))
    && (!deps || !t.after.some((d) => isOpen(byId.get(d)))));
}
// What `task start` / `worktree.start` answer when it would go beyond the limit → null (fine) or { code: 'limit', message, limit, inProgress: [ids] }.
function limitProblem(root, ids, all) {
  all = all || list(root);
  const limit = maxParallel(root);
  const busy = inProgress(all).map((t) => t.id);
  const adding = (ids || []).filter((id) => !busy.includes(id));
  if (!adding.length || busy.length + adding.length <= limit) return null;
  const room = Math.max(0, limit - busy.length);
  const message = room === 0
    ? `${busy.length} task${busy.length > 1 ? 's' : ''} already in progress (limit ${limit}, config maxParallelTasks): finish one first — spectoflow task finish ${busy[0]}`
    : `${busy.length} task${busy.length > 1 ? 's' : ''} already in progress (limit ${limit}, config maxParallelTasks): start at most ${room} more, not ${adding.length}`;
  return { code: 'limit', message, limit, inProgress: busy };
}
// Tasks the user sent back from "to validate" (their comment is the last history line): the agent fixes them first.
function sentBack(root, all) {
  all = all || list(root);
  return all.filter((t) => t.status === 'todo' && t.history.length && t.history[t.history.length - 1].from === 'to_validate' && t.history[t.history.length - 1].to === 'todo')
    .map((t) => ({ id: t.id, title: t.title, note: t.history[t.history.length - 1].note || '', by: t.history[t.history.length - 1].by }));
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
// opts: { confirmed (the user said "it is done"), note (the one-line comment of the history entry), by (who: an agent id, "me", "spectoflow"), mode,
//         limit: false (skip the maxParallelTasks check — the engine's net does its own) }
// `start` beyond maxParallelTasks throws an Error with `code: 'limit'` and nothing is changed.
function apply(root, action, specs, opts = {}) {
  if (!ACTIONS.includes(action)) throw new Error(`unknown action "${action}" — one of: ${ACTIONS.join(', ')}`);
  const { ids, unknown } = expand(root, specs);
  const all = list(root);
  if (action === 'start' && opts.limit !== false) {
    const p = limitProblem(root, ids, all);
    if (p) throw Object.assign(new Error(p.message), { code: p.code, limit: p.limit, inProgress: p.inProgress });
  }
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

module.exports = { AUTONOMOUS, ACTIONS, LABEL, MAX_PARALLEL_LIMIT, modeOf, finishedStatus, list, expand, apply, dependsOf, maxParallel, validParallel, inProgress, startable, limitProblem, sentBack };
