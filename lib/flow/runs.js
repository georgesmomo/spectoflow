'use strict';
/*
 * Where a flow run lives (docs/refonte-1.0-plan.md, phase 3): one folder per run under `.spectoflow/runs/<runId>/` —
 *   state.json   the engine's state (lib/flow/engine.js), rewritten at every transition (write-then-rename)
 *   log.jsonl    one line per transition, appended: { at, type, node?, note?, … } — the run's history
 * Both are volatile and machine-local like runtime.json: the folder is gitignored (`.spectoflow/runs/`), and old
 * runs are pruned. Several processes touch the same run (the agent's `spectoflow done`, the hub's orchestrator): every
 * change goes through `update`, which takes a lock, re-reads the state, applies the engine transition and writes.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { withLock } = require('../lock');

const REL = '.spectoflow/runs';
const IGNORE_LINE = '.spectoflow/runs/';
const KEEP = 50;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const baseDir = (root) => path.join(root, '.spectoflow', 'runs');
const validId = (id) => typeof id === 'string' && ID_RE.test(id);
function dirOf(root, id) {
  if (!validId(id)) throw Object.assign(new Error(`not a run id: ${String(id).slice(0, 40)}`), { status: 400 });
  return path.join(baseDir(root), id);
}
const newId = () => 'f' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');

function writeAtomic(fp, text) {
  const tmp = `${fp}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, fp);
}
const lockFor = (root, id) => path.join(os.tmpdir(), 'spectoflow-locks', 'run-' + crypto.createHash('sha1').update(path.resolve(dirOf(root, id))).digest('hex') + '.lock');

// The runs folder is not for git: add it to .gitignore once (idempotent; an existing file keeps its other lines).
function ensureIgnored(root) {
  const gi = path.join(root, '.gitignore');
  try {
    const text = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    if (text.split(/\r?\n/).some((l) => l.trim() === IGNORE_LINE || l.trim() === '.spectoflow/runs' || l.trim() === '.spectoflow/')) return false;
    fs.appendFileSync(gi, (text && !text.endsWith('\n') ? '\n' : '') + IGNORE_LINE + '\n');
    return true;
  } catch { return false; }
}

function load(root, id) {
  try { return JSON.parse(fs.readFileSync(path.join(dirOf(root, id), 'state.json'), 'utf8')); } catch { return null; }
}
function save(root, state) {
  const dir = dirOf(root, state.runId);
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  return state;
}
function append(root, id, events) {
  if (!events || !events.length) return;
  const dir = dirOf(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  fs.appendFileSync(path.join(dir, 'log.jsonl'), events.map((e) => JSON.stringify({ at, ...e })).join('\n') + '\n');
}

// A new run: gets its id, is written with its first events, and the folder is kept out of git.
function create(root, state, events) {
  const s = { ...state, runId: state.runId || newId() };
  ensureIgnored(root);
  fs.mkdirSync(baseDir(root), { recursive: true });
  save(root, s);
  append(root, s.runId, events);
  prune(root);
  return s;
}

// Apply `fn(state) → { state, events, …extra }` to a run under its lock; persist; return { state, events, …extra }.
// A throw from fn leaves the run exactly as it was.
function update(root, id, fn) {
  return withLock(lockFor(root, id), () => {
    const cur = load(root, id);
    if (!cur) throw Object.assign(new Error(`no such run: ${id}`), { status: 404 });
    const r = fn(cur);
    if (!r || !r.state) return { state: cur, events: [] };
    save(root, r.state);
    append(root, id, r.events);
    return r;
  }, 'the run is busy, try again.');
}

const summary = (s) => ({ id: s.runId, status: s.status, driver: s.driver, task: s.task, request: s.request, createdAt: s.createdAt, updatedAt: s.updatedAt });

// Run ids start with a base-36 timestamp, so the id order is the chronological order: newest first, reading only
// as many state files as asked for (the folder is read on every dashboard refresh).
function names(root) { try { return fs.readdirSync(baseDir(root)).filter(validId).sort().reverse(); } catch { return []; } }
function list(root, { limit = 50 } = {}) {
  const out = [];
  for (const id of names(root)) {
    const s = load(root, id);
    if (s) out.push(summary(s));
    if (out.length >= limit) break;
  }
  return out;
}
// The newest run matching { driver, statuses, task }.
function latest(root, { driver, statuses, task } = {}) {
  for (const id of names(root).slice(0, 100)) {
    const s = load(root, id);
    if (!s) continue;
    const r = summary(s);
    if ((!driver || r.driver === driver) && (!statuses || statuses.includes(r.status)) && (task === undefined || (r.task || null) === (task || null))) return r;
  }
  return null;
}
function log(root, id, { limit = 200 } = {}) {
  let text = '';
  try { text = fs.readFileSync(path.join(dirOf(root, id), 'log.jsonl'), 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* a torn last line */ } }
  return out.slice(-limit);
}

// Keep the newest KEEP runs; the unfinished ones are never removed.
function prune(root, keep = KEEP) {
  const all = list(root, { limit: 10000 });
  const drop = all.slice(keep).filter((r) => ['done', 'cancelled'].includes(r.status));
  for (const r of drop) { try { fs.rmSync(dirOf(root, r.id), { recursive: true, force: true }); } catch { /* best effort */ } }
  return drop.length;
}

module.exports = { REL, IGNORE_LINE, KEEP, validId, newId, ensureIgnored, create, load, save, update, append, list, latest, log, prune };
