'use strict';
/*
 * The agent sessions you ran in a terminal for THIS project (D97c) — read, never written, from the agents' own local transcripts.
 *
 * The Costs tab used to cover only the runs the dashboard started: on a real project that was 19% of the tokens (5.7M of 25.2M); the rest was
 * Claude Code open in a terminal, invisible. Both agents keep a transcript of every session on disk, with the usage of every API message:
 *
 *   Claude Code  <CLAUDE_CONFIG_DIR | ~/.claude>/projects/<cwd with every non-alphanumeric character turned into "-">/<session>.jsonl, a git
 *                worktree of the project in <slug>--claude-worktrees-<name>/, and a session's sub-agents in <session>/subagents/*.jsonl (their
 *                messages are NOT repeated in the main file — checked). One line per content block, so one API message appears several times with
 *                the same `message.id`: counted once (the largest value of each field — a streamed block carries a partial output count). Every line
 *                has its `cwd`, `entrypoint` (`cli` = a person at a terminal, `sdk-cli` = `claude -p`), `timestamp` and `message.usage`
 *                (input, output, cache read, cache creation split into 5-minute and 1-hour writes).
 *   Codex        <CODEX_HOME | ~/.codex>/sessions/YYYY/MM/DD/rollout-*.jsonl: the first line (`session_meta`) has the `cwd`, `turn_context` lines the
 *                model, `event_msg` `token_count` lines the cumulative `total_token_usage` of the session — counted as the growth since the last one.
 *                This format is not documented by OpenAI (read from real files, Codex 0.15x); a change of it makes the import see less, never more.
 *
 * What is NOT counted again: the sessions spectoflow itself started (the dashboard's runs, `claude -p`) are already in the runs' own figures.
 * Their ids are recorded by the runner as the run starts (`runtime.usage.sessionIds`, the run records), and a message of such a session whose
 * entrypoint is `sdk-cli` is left out — one a person typed after resuming it in a terminal (`cli`) is counted.
 *
 * Incremental and bounded: each transcript is read from the byte where it was left (a growing file) up to its last complete line; the work of one
 * pass is capped in time and in bytes and continues on the next pass (`complete: false` until everything has been seen); files of another project are
 * remembered and not read again. The bookkeeping lives in the dashboard workspace (projects/<id>/terminal-usage.json), never in the project. Nothing
 * leaves the machine except the aggregate this module returns (tokens per day, per model, per agent — no path, no session id, no text), which is
 * what `project.read` carries, online too. A cost is only ever an ESTIMATE here (lib/costs.js prices it at what the dashboard's own runs of that
 * model reported), and "not reported" when no run of the model ever did.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const prefs = require('./prefs');

const STATE_VERSION = 1;
const FIELDS = ['n', 'i', 'o', 'cr', 'cw', 'cw1']; // messages, input (uncached), output, cache read, cache write, of which 1-hour writes
const DEFAULTS = { budgetMs: 1500, maxBytes: 48 * 1024 * 1024, chunk: 8 * 1024 * 1024 };
const MAX_FILES = 4000;
const STALE_MS = 5 * 60 * 1000;

const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
const zero = () => ({ n: 0, i: 0, o: 0, cr: 0, cw: 0, cw1: 0 });
const sleepTick = () => new Promise((r) => setImmediate(r));

// ---- where things are -----------------------------------------------------------------------------------------------

// Claude Code's folder name for a working directory: every character that is not a letter or a digit becomes "-" (checked on real folders:
// "/home/u/a_b/c.d" → "-home-u-a-b-c-d", a worktree "/p/.claude/worktrees/x" → "-p--claude-worktrees-x").
const slugOf = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, '-');
const claudeHome = (o) => (o && o.claudeDir) || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const codexHome = (o) => (o && o.codexDir) || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
function stateFile(root, o) {
  if (o && o.stateFile) return o.stateFile;
  if (process.env.SPECTOFLOW_TERMINAL_USAGE_STATE) return process.env.SPECTOFLOW_TERMINAL_USAGE_STATE;
  return path.join(path.dirname(prefs.fileFor(root)), 'terminal-usage.json');
}
function roots(root) {
  const set = new Set([path.resolve(root)]);
  try { set.add(fs.realpathSync(root)); } catch { /* the folder is gone: only the path as given */ }
  return [...set];
}
const inside = (cwd, rs) => typeof cwd === 'string' && rs.some((r) => cwd === r || cwd.startsWith(r.endsWith(path.sep) ? r : r + path.sep));

// ---- state ----------------------------------------------------------------------------------------------------------

function loadState(file, root) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && s.v === STATE_VERSION && s.root === path.resolve(root) && s.files && typeof s.files === 'object') return s;
  } catch { /* none yet, or unreadable: start again */ }
  return { v: STATE_VERSION, root: path.resolve(root), updatedAt: null, complete: false, files: {} };
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

// ---- reading a transcript from where it was left --------------------------------------------------------------------

// → { text, end } the complete lines of file[from…] (end = byte offset just after the last newline), up to `max` bytes; null when nothing new.
async function readNew(fp, from, size, max) {
  if (size <= from) return null;
  const fd = await fs.promises.open(fp, 'r');
  try {
    let len = Math.min(size - from, max);
    for (;;) {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fd.read(buf, 0, len, from);
      const cut = buf.lastIndexOf(0x0a, bytesRead - 1);
      if (cut >= 0) return { text: buf.toString('utf8', 0, cut + 1), end: from + cut + 1 };
      if (from + bytesRead >= size) return null; // a last line still being written
      if (len >= 64 * 1024 * 1024) return { text: '', end: from + bytesRead }; // a "line" this long is not a transcript line: skip it
      len = Math.min(size - from, len * 4);
    }
  } finally { await fd.close(); }
}

const cleanModel = (m) => (typeof m === 'string' ? m.replace(/\[[^\]]*\]$/, '').trim().slice(0, 100) : '');
const dayOf = (ts) => { const t = Date.parse(ts); return isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };
function add(groups, key, delta) { const g = groups[key] || (groups[key] = zero()); for (const f of FIELDS) g[f] += delta[f] || 0; }

// Claude Code: one API message = several lines → once, by id, the largest of each field. `st.tail` is the last message of the previous pass (more of its
// lines may come later): only its growth is added.
function parseClaude(text, st, rs) {
  const rows = new Map(); const order = [];
  for (const line of text.split('\n')) {
    if (line.indexOf('"type":"assistant"') < 0) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.type !== 'assistant' || !o.message || !o.message.usage) continue;
    if (st.own === null || st.own === undefined) st.own = inside(o.cwd, rs); // the first line with a folder tells whose session this is
    if (st.own === false) return false;
    if (!inside(o.cwd, rs)) continue;
    const m = o.message, u = m.usage, model = cleanModel(m.model), day = dayOf(o.timestamp);
    if (!model || model.startsWith('<') || !day) continue; // `<synthetic>` placeholders carry no usage
    const cc = u.cache_creation || {};
    const row = { n: 1, i: num(u.input_tokens), o: num(u.output_tokens), cr: num(u.cache_read_input_tokens), cw: num(u.cache_creation_input_tokens), cw1: Math.min(num(cc.ephemeral_1h_input_tokens), num(u.cache_creation_input_tokens)) };
    if (!row.i && !row.o && !row.cr && !row.cw) continue;
    const id = typeof m.id === 'string' && m.id ? m.id : 'u:' + (o.uuid || order.length);
    const prev = rows.get(id);
    if (!prev) { rows.set(id, { key: `${day}|${model}|${o.entrypoint || 'cli'}`, ...row }); order.push(id); }
    else for (const f of ['i', 'o', 'cr', 'cw', 'cw1']) prev[f] = Math.max(prev[f], row[f]);
  }
  let last = null;
  for (const id of order) {
    const r = rows.get(id), tail = st.tail && st.tail.id === id ? st.tail : null;
    const base = tail || zero();
    const d = { n: tail ? 0 : 1 }; for (const f of ['i', 'o', 'cr', 'cw', 'cw1']) d[f] = Math.max(0, r[f] - (base[f] || 0));
    add(st.groups, tail ? tail.key : r.key, d);
    last = { id, key: tail ? tail.key : r.key, i: Math.max(r.i, base.i || 0), o: Math.max(r.o, base.o || 0), cr: Math.max(r.cr, base.cr || 0), cw: Math.max(r.cw, base.cw || 0), cw1: Math.max(r.cw1, base.cw1 || 0) };
  }
  if (last) st.tail = last;
  return true;
}

// Codex: the session's cumulative total, counted as growth; the model is the last `turn_context`'s.
function parseCodex(text, st, rs) {
  for (const line of text.split('\n')) {
    const meta = line.indexOf('"type":"session_meta"') >= 0, turn = line.indexOf('"type":"turn_context"') >= 0, tok = line.indexOf('"token_count"') >= 0;
    if (!meta && !turn && !tok) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const p = o && o.payload;
    if (!p) continue;
    if (o.type === 'session_meta') {
      if (st.own === null || st.own === undefined) { st.own = inside(p.cwd, rs); st.session = typeof p.id === 'string' ? p.id : st.session; st.entry = String(p.source || p.originator || 'cli').slice(0, 20); }
      if (st.own === false) return false;
    } else if (o.type === 'turn_context') {
      if (cleanModel(p.model)) st.model = cleanModel(p.model);
    } else if (o.type === 'event_msg' && p.type === 'token_count' && p.info && p.info.total_token_usage) {
      if (st.own === false) return false;
      const t = p.info.total_token_usage, day = dayOf(o.timestamp);
      const cur = { in: num(t.input_tokens), cached: num(t.cached_input_tokens), cw: num(t.cache_write_input_tokens), out: num(t.output_tokens) };
      const last = st.last || { in: 0, cached: 0, cw: 0, out: 0 };
      const d = { in: Math.max(0, cur.in - last.in), cached: Math.max(0, cur.cached - last.cached), cw: Math.max(0, cur.cw - last.cw), out: Math.max(0, cur.out - last.out) };
      st.last = cur;
      if (!day || !(d.in || d.out || d.cached || d.cw)) continue;
      add(st.groups, `${day}|${st.model || 'unknown'}|${st.entry || 'cli'}`, { n: 1, i: Math.max(0, d.in - d.cached), o: d.out, cr: d.cached, cw: d.cw, cw1: 0 });
    }
  }
  return true;
}

// ---- finding the transcripts ----------------------------------------------------------------------------------------

async function ls(dir) { try { return await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return []; } }

// Claude Code: this project's folder, its git worktrees and any folder below it ("<slug>-…": checked line by line against the real cwd afterwards),
// each with the sub-agents' transcripts of its sessions.
async function claudeFiles(root, o) {
  const base = path.join(claudeHome(o), 'projects');
  const slugs = roots(root).map(slugOf);
  const out = [];
  for (const d of await ls(base)) {
    if (!d.isDirectory() || !slugs.some((s) => d.name === s || d.name.startsWith(s + '-'))) continue;
    const dir = path.join(base, d.name);
    for (const e of await ls(dir)) {
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ fp: path.join(dir, e.name), agent: 'claude', session: e.name.slice(0, -6) });
      else if (e.isDirectory() && /^[A-Za-z0-9-]{8,64}$/.test(e.name)) {
        for (const s of await ls(path.join(dir, e.name, 'subagents'))) if (s.isFile() && s.name.endsWith('.jsonl')) out.push({ fp: path.join(dir, e.name, 'subagents', s.name), agent: 'claude', session: e.name });
      }
    }
  }
  return out;
}
async function codexFiles(o) {
  const base = path.join(codexHome(o), 'sessions');
  const out = [];
  async function walk(dir, depth) {
    for (const e of await ls(dir)) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) await walk(fp, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) out.push({ fp, agent: 'codex', session: null });
    }
  }
  await walk(base, 0);
  return out;
}

// ---- one pass -------------------------------------------------------------------------------------------------------

const running = new Map();
const empties = new Map(); // state file → time of a pass that found no transcript of this project at all (nothing is written for those)
// Read what is new in the transcripts of this project's sessions. → { complete, files, bytes } — `complete: false` when the time / byte cap stopped it
// (the next pass goes on). opts: { budgetMs, maxBytes, claudeDir, codexDir, stateFile, now }.
function refresh(root, opts = {}) {
  const file = stateFile(root, opts);
  if (running.has(file)) return running.get(file);
  const p = pass(root, opts, file).finally(() => running.delete(file));
  running.set(file, p);
  return p;
}
async function pass(root, opts, file) {
  const cfg = { ...DEFAULTS, ...opts };
  const started = Date.now();
  const rs = roots(root);
  const state = loadState(file, root);
  const found = [...await claudeFiles(root, opts), ...await codexFiles(opts)];
  const stats = [];
  for (const f of found) { try { const s = await fs.promises.stat(f.fp); stats.push({ ...f, size: s.size, mtimeMs: s.mtimeMs }); } catch { /* gone */ } }
  stats.sort((a, b) => b.mtimeMs - a.mtimeMs); // the recent sessions first: a cap never hides what you did today
  let bytes = 0, complete = true, touched = 0;
  const present = new Set(stats.map((f) => f.fp));
  for (const k of Object.keys(state.files)) if (!present.has(k)) delete state.files[k]; // a deleted transcript's usage goes with it
  for (const f of stats.slice(0, MAX_FILES)) {
    let st = state.files[f.fp];
    if (st && st.size > f.size) st = null; // a file that shrank was rewritten: read it again from the top
    if (!st) st = state.files[f.fp] = { agent: f.agent, session: f.session, size: 0, offset: 0, own: null, tail: null, groups: {} };
    st.size = f.size; st.mtimeMs = f.mtimeMs;
    if (st.own === false || st.offset >= f.size) continue;
    // A file is read in chunks until it is done or the pass's cap is reached; the first chunk of a file whose owner is not yet known stays small — most
    // files that are not this project's are recognised by their first assistant line.
    while (st.offset < f.size) {
      if (Date.now() - started > cfg.budgetMs || bytes >= cfg.maxBytes) { complete = false; break; }
      const chunk = await readNew(f.fp, st.offset, f.size, Math.min(st.own === null ? 1 << 20 : cfg.chunk, cfg.maxBytes - bytes));
      if (!chunk) break;
      bytes += chunk.end - st.offset; touched++;
      const ok = st.agent === 'claude' ? parseClaude(chunk.text, st, rs) : parseCodex(chunk.text, st, rs);
      if (ok === false) { st.groups = {}; st.tail = null; st.last = null; st.offset = f.size; break; }
      st.offset = chunk.end;
      await sleepTick();
    }
  }
  if (stats.length > MAX_FILES) complete = false;
  state.updatedAt = new Date(opts.now || Date.now()).toISOString();
  state.complete = complete;
  state.claudeSeen = stats.some((f) => f.agent === 'claude'); state.codexSeen = stats.some((f) => f.agent === 'codex');
  // A project with no transcript at all (most projects, every test folder) writes nothing into the workspace: only the time of the look is kept.
  if (!stats.length && !Object.keys(state.files).length && !fs.existsSync(file)) empties.set(file, Date.now());
  else { empties.delete(file); try { saveState(file, state); } catch { /* the workspace is not writable: the figures stay for this pass only */ } }
  memo.delete(file);
  return { complete, files: touched, bytes, updatedAt: state.updatedAt };
}

// ---- what the Costs tab reads ---------------------------------------------------------------------------------------

const memo = new Map();
function cachedState(file, root) {
  let st = null; try { st = fs.statSync(file); } catch { return null; }
  const m = memo.get(file);
  if (m && m.mtimeMs === st.mtimeMs && m.size === st.size) return m.state;
  const state = loadState(file, root);
  if (!state.updatedAt) return null;
  memo.set(file, { mtimeMs: st.mtimeMs, size: st.size, state });
  return state;
}

// The sessions spectoflow started for this project: the run records' and the recorded ids.
function ownSessions(runtime) {
  const ids = new Set();
  const u = runtime && runtime.usage;
  if (u && Array.isArray(u.sessionIds)) for (const id of u.sessionIds) if (typeof id === 'string') ids.add(id);
  for (const a of (runtime && Array.isArray(runtime.agents) ? runtime.agents : [])) if (a && typeof a.sessionId === 'string') ids.add(a.sessionId);
  return ids;
}

// → null (never read) or the aggregate of the imported sessions:
//   { updatedAt, complete, stale, sources: [{ agent, files, sessions }], groups: [{ agent, day, model, entry, n, i, o, cr, cw, cw1 }],
//     excluded: { sessions, n, tokens } }   — `excluded`: sessions the dashboard itself ran (already counted in its runs, left out here).
// opts: { runtime (to know the dashboard's own sessions), now, stateFile }.
function read(root, opts = {}) {
  const file = stateFile(root, opts);
  const state = cachedState(file, root);
  if (!state) {
    const at = empties.get(file);
    if (at === undefined) return null;
    return { updatedAt: new Date(at).toISOString(), complete: true, stale: Date.now() - at > (opts.staleMs || STALE_MS), sources: [], groups: [], excluded: null, seen: { claude: false, codex: false } };
  }
  const own = ownSessions(opts.runtime);
  const agg = new Map(), srcFiles = {}, srcSessions = {}, exSessions = new Set();
  const excluded = { sessions: 0, n: 0, tokens: 0 };
  for (const st of Object.values(state.files)) {
    if (st.own !== true) continue;
    const ownSession = st.session && own.has(st.session);
    let counted = false;
    for (const [key, g] of Object.entries(st.groups || {})) {
      const [day, model, entry] = key.split('|');
      if (ownSession && (st.agent === 'codex' || entry === 'sdk-cli')) { excluded.n += g.n; excluded.tokens += g.i + g.o + g.cr + g.cw; exSessions.add(st.session); continue; }
      const k = `${st.agent}|${day}|${model}|${entry}`;
      const a = agg.get(k) || { agent: st.agent, day, model, entry, ...zero() };
      for (const f of FIELDS) a[f] += g[f] || 0;
      agg.set(k, a); counted = true;
    }
    if (counted) { srcFiles[st.agent] = (srcFiles[st.agent] || 0) + 1; (srcSessions[st.agent] = srcSessions[st.agent] || new Set()).add(st.session || 'x'); }
  }
  excluded.sessions = exSessions.size;
  const age = Date.now() - Date.parse(state.updatedAt);
  return {
    updatedAt: state.updatedAt, complete: !!state.complete, stale: !isFinite(age) || age > (opts.staleMs || STALE_MS),
    sources: Object.keys(srcFiles).map((agent) => ({ agent, files: srcFiles[agent], sessions: srcSessions[agent].size })),
    groups: [...agg.values()].sort((a, b) => a.day.localeCompare(b.day) || a.model.localeCompare(b.model)),
    excluded,
    seen: { claude: !!state.claudeSeen, codex: !!state.codexSeen },
  };
}

// Is a new pass worth starting? (never read, stale, or interrupted by its cap)
function wantsRefresh(root, opts = {}) {
  const file = stateFile(root, opts);
  if (running.has(file)) return false;
  const r = read(root, opts);
  return !r || r.stale || !r.complete;
}

module.exports = { refresh, read, wantsRefresh, stateFile, slugOf, ownSessions, STALE_MS, FIELDS };
