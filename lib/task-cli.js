'use strict';
/*
 * `spectoflow task` — one line edit moves a plan task, so the dashboard's statuses are the truth (lib/tasks.js, D91).
 *
 *   spectoflow task start T-001 T-002        in progress           (several ids, or T-001..T-005, in ONE call: cheap in tokens)
 *   spectoflow task finish T-001             implemented and tested → "to validate" (manual / semi) or done (autopilot / yolo)
 *   spectoflow task T-001 finish             (the id may come first)
 *   spectoflow task done T-001 [--confirmed] done — only when the mode needs no validation, or the user said it is
 *   spectoflow task block T-001 --note "why" · todo T-001
 *   --note "<one line>"  goes into the task's history in the plan (what was done when finishing; what to check when it goes to validate);
 *   --by <agent>         who did it (default: the agent the run was told about, else the one this shell runs under)
 *   spectoflow task [list] [--json]          the tasks and their statuses
 *
 * `start` refuses beyond `config.json → maxParallelTasks` (default 1: one task at a time; exit 1, `--json` code `limit`). After a `finish` the
 * next task to start is named ("Next: spectoflow task start T-004 — <title>"): work task by task, start → build → finish → next.
 *
 * Exit 0 when something changed or was already so, 1 for an unknown task or action, or a refused start.
 */
const fs = require('fs');
const path = require('path');
const tasks = require('./tasks');
const who = require('./flow/who');

const VALUE_FLAGS = new Set(['note', 'by']);

function parse(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      flags[name] = VALUE_FLAGS.has(name) ? (eq > 0 ? a.slice(eq + 1) : (argv[++i] || '')) : true;
    } else pos.push(a);
  }
  return { flags, pos };
}

function main(argv, { cwd = process.cwd(), c, out = console.log } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String };
  if (!fs.existsSync(path.join(cwd, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const { flags, pos } = parse(argv);
  const json = !!flags.json;
  const actionAt = pos.findIndex((p) => tasks.ACTIONS.includes(p) || p === 'list');
  const action = actionAt >= 0 ? pos[actionAt] : 'list';
  const ids = pos.filter((_, i) => i !== actionAt);
  if (action === 'list') {
    const all = tasks.list(cwd);
    if (json) { out(JSON.stringify({ mode: tasks.modeOf(cwd), maxParallelTasks: tasks.maxParallel(cwd), tasks: all.map(({ history, ...t }) => t) }, null, 2)); return 0; }
    if (!all.length) { out('No tasks yet (plans/*.md).'); return 0; }
    for (const t of all) out(`  ${t.status === 'done' ? color.g('✓') : '○'} ${color.bold(t.id)}  ${tasks.LABEL[t.status] || t.status}  ${color.dim(t.title)}`);
    return 0;
  }
  if (!ids.length) { out(`Which task? spectoflow task ${action} T-001 [T-002 | T-001..T-005]   (spectoflow task list shows them)`); return 1; }
  let r;
  const by = who.slug(flags.by) || ((who.ofRun(cwd) || {}).agent) || who.detect().agent || 'agent';
  try { r = tasks.apply(cwd, action, ids, { confirmed: !!flags.confirmed, note: flags.note || null, by }); } catch (e) {
    if (json) out(JSON.stringify({ ok: false, code: e.code || 'error', message: e.message, ...(e.code === 'limit' ? { limit: e.limit, inProgress: e.inProgress } : {}) }, null, 2));
    else out(`${color.y('!')} ${e.message}`);
    return 1;
  }
  // The next task to start, once one is implemented: the same plan, in order, respecting "depends on" notes and the limit.
  let nextTask = null;
  if (['finish', 'done', 'review'].includes(action) && r.changed.length) {
    const all = tasks.list(cwd);
    const files = [...new Set(r.changed.map((x) => (all.find((t) => t.id === x.id) || {}).file).filter(Boolean))];
    if (tasks.inProgress(all).length < tasks.maxParallel(cwd)) nextTask = tasks.startable(cwd, { files, all })[0] || null;
  }
  if (json) { out(JSON.stringify({ ...r, ...(nextTask ? { next: { id: nextTask.id, title: nextTask.title } } : {}) }, null, 2)); return r.unknown.length ? 1 : 0; }
  for (const x of r.changed) out(`${color.g('✓')} ${x.id}: ${tasks.LABEL[x.from] || x.from} → ${color.bold(tasks.LABEL[x.to] || x.to)}`);
  if (r.unchanged.length) out(color.dim(`  already so: ${r.unchanged.join(', ')}`));
  if (r.note) out(`  ${color.y('!')} ${r.note}`);
  if (nextTask) out(`  Next: ${color.bold(`spectoflow task start ${nextTask.id}`)} — ${nextTask.title}`);
  if (r.unknown.length) out(`${color.y('!')} no such task: ${r.unknown.join(', ')} (spectoflow task list)`);
  return r.unknown.length ? 1 : 0;
}

module.exports = { main };
