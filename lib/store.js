'use strict';
/*
 * spectoflow storage engine (zero dependency).
 *
 * Artifacts are MARKDOWN (human source of truth, versioned):
 *   plans/<name>.md   — tasks as checkbox lines:
 *       ## Phase title
 *       - [ ] T-012 Add login form @dev ~standard %in_progress
 *         - note: some comment            (indented sub-bullets = comments)
 *   specs/<name>.md   — free-form spec markdown (listed, not parsed into tasks)
 *
 * Volatile execution state is JSON (gitignored, never read by humans):
 *   .spectoflow/runtime.json  — running agents, heartbeats, test results
 *
 * Writes are GRANULAR: we locate a task's line by id and rewrite only that line (or insert a
 * sub-bullet), leaving the rest of the file byte-for-byte intact.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { withLock } = require('./lock');
const { validateSpec } = require('./custom-dashboard');
const { normalizeStatus } = require('./dashboard/public/stats');

// ---- task line parsing -------------------------------------------------------
// - [ ] T-012 Title here @owner ~level %status
const LINE_RE = /^(\s*)- \[( |x|X)\]\s+(\S+)\s*(.*)$/;

function parseTaskLine(line) {
  const m = line.match(LINE_RE);
  if (!m) return null;
  const [, indent, check, id, rest0] = m;
  let rest = rest0;
  const owner = (rest.match(/(?:^|\s)@([\w-]+)/) || [])[1] || null;
  const level = (rest.match(/(?:^|\s)~([\w-]+)/) || [])[1] || null;
  const statusTag = (rest.match(/(?:^|\s)%([\w-]+)/) || [])[1] || null;
  const title = rest.replace(/(?:^|\s)[@~%][\w-]+/g, '').replace(/\s+/g, ' ').trim();
  // `%in-progress`, `%review`, `%doing`… → the status the dashboard knows (the same map as public/stats.js, its one home); `%done` closes the task too.
  const tagged = statusTag ? normalizeStatus(statusTag) : null;
  const done = check.toLowerCase() === 'x' || tagged === 'done';
  const status = done ? 'done' : (tagged || 'todo');
  return { indent, id, title, owner, level: level || 'standard', status, done };
}

function buildTaskLine(t) {
  const parts = [`${t.indent || ''}- [${t.status === 'done' ? 'x' : ' '}] ${t.id} ${t.title}`];
  if (t.owner) parts.push(`@${t.owner}`);
  if (t.level && t.level !== 'standard') parts.push(`~${t.level}`);
  if (t.status !== 'done' && t.status !== 'todo') parts.push(`%${t.status}`);
  return parts.join(' ');
}

// ---- a task's history (D94) -----------------------------------------------------------------------------------
// One sub-bullet per transition, under the task, next to its `- note:` comments — markdown a person can read and git can diff:
//   - log: 2026-11-15 13:31 in_progress → to_validate @claude-code · implemented X; check Y
// local time to the minute · from → to (status ids) · who (`@claude-code`, `@me` for a click in the dashboard, `@spectoflow` for the engine's net) · a one-line comment.
const LOG_RE = /^\s+- log:\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?\s+(\S+)\s*(?:→|->)\s*(\S+)(?:\s+@([\w.-]+))?(?:\s*·\s*(.*))?\s*$/;
function parseLogLine(line) {
  const m = String(line).match(LOG_RE);
  if (!m) return null;
  return { at: m[1] + (m[2] ? ' ' + m[2] : ''), from: m[3], to: m[4], by: m[5] || null, note: (m[6] || '').trim() };
}
const pad2 = (n) => String(n).padStart(2, '0');
const localStamp = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
function buildLogLine(indent, { from, to, by, note, at }) {
  const who = by ? ` @${String(by).replace(/[^\w.-]/g, '-').slice(0, 40)}` : '';
  const n = oneLine(note, 300);
  return `${indent}- log: ${at || localStamp()} ${from || 'todo'} → ${to}${who}${n ? ' · ' + n : ''}`;
}

// ---- plan file model ---------------------------------------------------------
function parsePlan(text) {
  const lines = text.split('\n');
  const phases = [];
  let cur = { id: 'P0', title: 'Tasks', goal: '', tasks: [] };
  let lastTask = null;
  const pushPhase = () => { if (cur.tasks.length || cur.title !== 'Tasks') phases.push(cur); };
  lines.forEach((line) => {
    const h = line.match(/^##\s+(.*)$/);
    if (h) { pushPhase(); cur = { id: 'P' + phases.length, title: h[1].trim(), goal: '', tasks: [] }; lastTask = null; return; }
    const t = parseTaskLine(line);
    if (t) { t.comments = []; t.history = []; cur.tasks.push(t); lastTask = t; return; }
    // `- log: 2026-11-15 13:31 in_progress → to_validate @claude-code · what was done` is the task's history (D94), not a comment.
    const lg = lastTask && parseLogLine(line);
    if (lg) { lastTask.history.push(lg); return; }
    const c = line.match(/^\s+- (?:note:|comment:)?\s*(.*)$/);
    if (c && lastTask && c[1].trim()) lastTask.comments.push(c[1].trim());
  });
  pushPhase();
  return phases;
}

// ---- directory resolution (plans/specs may live under a differently-named folder) --------------
// Pure: no writes, cheap fs.existsSync probes only. Returns a directory NAME (not a full path):
// an explicit config override wins if that folder actually exists under root; otherwise the first
// existing candidate wins (so a project using the singular `plan/` just works); otherwise the
// conventional default (candidates[0]) is returned even if it doesn't exist yet — callers that
// need existence keep checking it themselves, same as before.
function resolveDir(root, config, key, candidates) {
  const override = config && config[key];
  if (override && fs.existsSync(path.join(root, override))) return override;
  for (const c of candidates) {
    if (fs.existsSync(path.join(root, c))) return c;
  }
  return candidates[0];
}
function resolvePlansDir(root, config) { return resolveDir(root, config || {}, 'plansDir', ['plans', 'plan']); }
function resolveSpecsDir(root, config) { return resolveDir(root, config || {}, 'specsDir', ['specs', 'spec']); }

function readPlans(projectRoot) {
  const dirName = resolvePlansDir(projectRoot, readConfig(projectRoot));
  const dir = path.join(projectRoot, dirName);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    out.push({ file: f, phases: parsePlan(text) });
  }
  return out;
}

function readSpecs(projectRoot) {
  const dirName = resolveSpecsDir(projectRoot, readConfig(projectRoot));
  const d = path.join(projectRoot, dirName);
  return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.endsWith('.md')) : [];
}

// ---- granular writes ---------------------------------------------------------
// Rewrite only the line whose task id matches, preserving everything else.
function updateTaskLine(projectRoot, file, id, patch) {
  const dirName = resolvePlansDir(projectRoot, readConfig(projectRoot));
  const fp = path.join(projectRoot, dirName, file);
  const lines = fs.readFileSync(fp, 'utf8').split('\n');
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const t = parseTaskLine(lines[i]);
    if (t && t.id === id) {
      const next = Object.assign(t, patch);
      lines[i] = buildTaskLine(next);
      changed = true;
      break;
    }
  }
  if (changed) writeAtomic(fp, lines.join('\n'));
  return changed;
}

// Move a task to a status AND keep the trace of it, in one write: the task line changes and a `- log:` sub-bullet is added after its
// other sub-bullets. opts: { by, note, extra (more fields for the line, e.g. an owner) } → { changed, from } (nothing is written when
// the task is already in that status). Every status change a person or an agent causes goes through here (D94).
function setTaskStatus(projectRoot, file, id, to, { by, note, at } = {}) {
  const dirName = resolvePlansDir(projectRoot, readConfig(projectRoot));
  const fp = path.join(projectRoot, dirName, file);
  const lines = fs.readFileSync(fp, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = parseTaskLine(lines[i]);
    if (!t || t.id !== id) continue;
    if (t.status === to) return { changed: false, from: t.status };
    const from = t.status;
    lines[i] = buildTaskLine(Object.assign(t, { status: to }));
    let j = i + 1;
    while (j < lines.length && /^\s+- /.test(lines[j])) j++;
    lines.splice(j, 0, buildLogLine((t.indent || '') + '  ', { from, to, by, note, at }));
    writeAtomic(fp, lines.join('\n'));
    return { changed: true, from };
  }
  return { changed: false, from: null };
}

function addTaskComment(projectRoot, file, id, text, author) {
  const dirName = resolvePlansDir(projectRoot, readConfig(projectRoot));
  const fp = path.join(projectRoot, dirName, file);
  const lines = fs.readFileSync(fp, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const t = parseTaskLine(lines[i]);
    if (t && t.id === id) {
      const indent = (t.indent || '') + '  ';
      const who = author ? `@${author}: ` : '';
      // insert after any existing comment sub-bullets
      let j = i + 1;
      while (j < lines.length && /^\s+- /.test(lines[j])) j++;
      lines.splice(j, 0, `${indent}- note: ${who}${text}`);
      writeAtomic(fp, lines.join('\n'));
      return true;
    }
  }
  return false;
}

// Next free T-### id across every plan file — scans for the highest existing T-<n> and returns n+1.
function nextTaskId(projectRoot) {
  let max = 0;
  for (const pl of readPlans(projectRoot)) {
    for (const ph of pl.phases) {
      for (const t of ph.tasks) {
        const m = /^T-(\d+)$/.exec(t.id);
        if (m) max = Math.max(max, Number(m[1]));
      }
    }
  }
  return 'T-' + String(max + 1).padStart(3, '0');
}

// Add a new checkbox task, generating its id. `file` (a basename from readPlans, e.g. "0001-x.md")
// picks which plan; when omitted, the first existing plan file is used, or `plans/inbox.md` is
// created if the project has no plans yet. `phase` is the "## " heading the task is filed under —
// created at the end of the file if it doesn't already exist. Returns { id, file }.
function addTask(projectRoot, { file, phase, title, owner, level, status } = {}) {
  const dirName = resolvePlansDir(projectRoot, readConfig(projectRoot));
  const dir = path.join(projectRoot, dirName);
  const plans = readPlans(projectRoot);
  let fp;
  if (file && plans.some((pl) => pl.file === file)) fp = path.join(dir, file);
  else if (plans[0]) fp = path.join(dir, plans[0].file);
  else { fs.mkdirSync(dir, { recursive: true }); fp = path.join(dir, 'inbox.md'); if (!fs.existsSync(fp)) writeAtomic(fp, '# Inbox\n'); }

  const id = nextTaskId(projectRoot);
  const phaseName = (phase && String(phase).trim()) || 'Backlog';
  const line = buildTaskLine({
    indent: '', id, title: String(title).replace(/\s+/g, ' ').trim(),
    owner: (owner && String(owner).trim()) || null, level: level || 'standard', status: status || 'todo',
  });

  let text = fs.readFileSync(fp, 'utf8');
  const headingRe = new RegExp(`^##\\s+${phaseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
  if (headingRe.test(text)) text = text.replace(headingRe, (m) => `${m}\n${line}`);
  else { if (!text.endsWith('\n')) text += '\n'; text += `\n## ${phaseName}\n${line}\n`; }
  writeAtomic(fp, text);
  return { id, file: path.basename(fp) };
}

function writeAtomic(fp, content) {
  // Unique temp name: the hub and a CLI command can write the same file at the same moment.
  const tmp = `${fp}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}

// ---- runtime sidecar (volatile) ---------------------------------------------
function runtimePath(projectRoot) { return path.join(projectRoot, '.spectoflow', 'runtime.json'); }
function readRuntime(projectRoot) {
  try { return JSON.parse(fs.readFileSync(runtimePath(projectRoot), 'utf8')); }
  catch { return { agents: [], tests: {}, messages: [], updatedAt: null }; }
}
// runtime.json is volatile and re-read on every dashboard refresh: keep it bounded. The newest entries win.
const RUNTIME_LIMITS = { messages: 500, agents: 100, commands: 50 };
// Read-modify-write of runtime.json under a cross-process lock, so two processes appending at once (the hub, a
// CLI command, a run) never overwrite each other's change. The lock file lives in the temp dir, not in
// .spectoflow/, which the hub watches. Re-entrant within one process (a nested call just runs).
const heldRuntimeLocks = new Set();
function updateRuntime(projectRoot, fn) {
  const rp = path.resolve(runtimePath(projectRoot));
  if (heldRuntimeLocks.has(rp)) { const rt = readRuntime(projectRoot); const r = fn(rt); writeRuntime(projectRoot, rt); return r; }
  const lockFile = path.join(os.tmpdir(), 'spectoflow-locks', crypto.createHash('sha1').update(rp).digest('hex') + '.lock');
  return withLock(lockFile, () => {
    heldRuntimeLocks.add(rp);
    try { const rt = readRuntime(projectRoot); const r = fn(rt); writeRuntime(projectRoot, rt); return r; }
    finally { heldRuntimeLocks.delete(rp); }
  }, 'runtime.json is busy, try again.');
}
function writeRuntime(projectRoot, rt) {
  for (const [key, max] of Object.entries(RUNTIME_LIMITS)) if (Array.isArray(rt[key]) && rt[key].length > max) rt[key] = rt[key].slice(-max);
  rt.updatedAt = new Date().toISOString();
  writeAtomic(runtimePath(projectRoot), JSON.stringify(rt, null, 2) + '\n');
  return rt;
}

// ---- progress history (volatile, kept inside runtime.json) ------------------
// Pure helper: mutates+returns `runtime.history` — one {date,total,done} point per calendar day,
// newest last, capped to 60 points. Same-day calls UPDATE the existing point rather than appending
// (so re-recording the same day never grows history). No filesystem access here; the caller
// decides whether the result is worth persisting (see readProject's write-guard).
function recordSnapshot(runtime, counts, date) {
  runtime.history = runtime.history || [];
  const d = date || new Date().toISOString().slice(0, 10);
  const last = runtime.history[runtime.history.length - 1];
  const snap = { date: d, total: counts.total | 0, done: counts.done | 0 };
  if (last && last.date === d) runtime.history[runtime.history.length - 1] = snap;
  else runtime.history.push(snap);
  if (runtime.history.length > 60) runtime.history = runtime.history.slice(-60);
  return runtime;
}

// ---- group-chat message log (volatile) --------------------------------------
// A running agent identifies itself by printing sentinel lines on stdout:
//   ::spectoflow role=developer kind=status msg=finished T-023
// Everything after `msg=` is free text to end of line. Non-sentinel lines return null.
function parseAgentLine(line) {
  const s = String(line);
  if (!/^\s*::spectoflow\b/.test(s)) return null;
  return {
    role: (s.match(/\brole=(\S+)/) || [])[1] || 'agent',
    kind: (s.match(/\bkind=(\S+)/) || [])[1] || 'message',
    text: ((s.match(/\bmsg=([\s\S]*)$/) || [])[1] || '').trim(),
  };
}

// Append one message to runtime.messages (id + at stamped here; caller can't override them).
function appendMessage(projectRoot, msg) {
  return updateRuntime(projectRoot, (rt) => {
    rt.messages = rt.messages || [];
    const full = { kind: 'message', ...msg,
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at: new Date().toISOString() };
    rt.messages.push(full);
    return full;
  });
}

// ---- config & workflow -------------------------------------------------------
function readConfig(projectRoot) {
  try { return JSON.parse(fs.readFileSync(path.join(projectRoot, '.spectoflow', 'config.json'), 'utf8')); }
  catch { return { mode: 'semi', language: 'en', agent: 'claude' }; }
}
// The workflow as a graph (lib/flow/parse.js): { nodes, errors, warnings }. A missing file reads as an empty one.
function readWorkflowGraph(projectRoot) {
  let text = '';
  try { text = fs.readFileSync(path.join(projectRoot, '.spectoflow', 'workflow.md'), 'utf8'); } catch { /* no workflow yet */ }
  return require('./flow/parse').parseWorkflow(text);
}
// The steps, in file order: { name, enabled, optional, cap, skill, policy } as always, plus the graph annotations
// (id, needs, when, required, gate, check, onReject, max, profile, line) — see lib/flow/parse.js. A workflow written
// before the graph existed reads the same, and runs as the same straight line.
function readWorkflow(projectRoot) {
  try { return readWorkflowGraph(projectRoot).nodes; } catch { return []; }
}

// ---- user-generated custom views (.spectoflow/dashboards/<id>.json) ---------------------------
// One JSON file per custom dashboard page (lib/custom-dashboard.js owns the block schema). The
// pre-0.24 location (.spectoflow/dashboard/custom/) is still read — a project that hasn't run
// `spectoflow update` yet must show its views — but the new folder wins on an id collision. A
// malformed file is skipped, never thrown.
const CUSTOM_VIEW_DIRS = [['.spectoflow', 'dashboards'], ['.spectoflow', 'dashboard', 'custom']];
function readCustomDashboards(projectRoot) {
  const out = []; const seen = new Set();
  for (const parts of CUSTOM_VIEW_DIRS) {
    const dir = path.join(projectRoot, ...parts);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      try {
        const spec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (validateSpec(spec).valid && !seen.has(spec.id)) { seen.add(spec.id); out.push(spec); }
      } catch { /* skip malformed */ }
    }
  }
  return out;
}

// ---- unified read for the dashboard -----------------------------------------
// `contentRoot`: where the plans, specs and workflow are read from when they are not in the project's own folder — the agent's own git
// worktree the dashboard follows (lib/follow.js, D94). Everything else (config, runtime, agents, skills, custom views) is the project's.
function readProject(projectRoot, { contentRoot } = {}) {
  const from = contentRoot || projectRoot;
  const config = readConfig(projectRoot);
  const plans = readPlans(from);
  let runtime = readRuntime(projectRoot);
  const workflow = readWorkflow(from);
  const specs = readSpecs(from);
  const agents = listMd(path.join(projectRoot, '.spectoflow', 'agents'));
  const skills = listSkills(path.join(projectRoot, '.spectoflow', 'skills'));
  const customDashboards = readCustomDashboards(projectRoot);

  // Write-guarded snapshot: readProject is polled continuously by the dashboard (and reacts to
  // fs.watch on .spectoflow). Recording unconditionally on every read would rewrite runtime.json
  // on every poll → fs.watch fires → SSE 'change' → client re-reads → infinite loop / SSE storm.
  // So we only persist when today's {total,done} actually differs from the last history entry
  // (or history is empty and needs seeding) — a no-op read never touches the filesystem.
  const today = new Date().toISOString().slice(0, 10);
  let total = 0, done = 0;
  for (const pl of plans) for (const ph of pl.phases) for (const t of ph.tasks) { total++; if (t.status === 'done') done++; }
  const history = runtime.history || [];
  const last = history[history.length - 1];
  const changed = !last || last.date !== today || last.total !== total || last.done !== done;
  if (changed) {
    // Concurrency guard: readProject's own initial `readRuntime` above can be stale by the time
    // we're ready to write — a concurrent writer (e.g. appendMessage, from a running agent) may
    // have written runtime.json in between. Writing back our stale in-memory copy would silently
    // clobber whatever that concurrent writer just persisted (messages, agent status, etc).
    // So we re-read the freshest runtime immediately before writing and mutate ONLY its history
    // in place; every other field (messages/agents/tests) comes from this fresh read, not from
    // the possibly-stale `runtime` captured earlier in this function.
    runtime = updateRuntime(projectRoot, (cur) => { recordSnapshot(cur, { total, done }, today); return cur; });
  }

  return { config, plans, specs, workflow, agents, skills, runtime, customDashboards };
}
function frontmatter(text) {
  const m = String(text).replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  if (m) m[1].split('\n').forEach((l) => { const kv = l.match(/^([\w-]+):\s*(.*)$/); if (kv) out[kv[1]] = kv[2].trim(); });
  return out;
}
// Parse a flat inline-list front-matter value, e.g. "[analyze-requirements, write-spec]" →
// ['analyze-requirements', 'write-spec']. Returns [] for an absent/empty value.
function parseFlatList(raw) {
  if (!raw) return [];
  return String(raw).replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
}
// `origin: user-generated` in a file's front-matter (written by generate-skill/generate-agent, see
// templates/skills/generate-skill and generate-agent) marks it as created through the Customize page
// rather than shipped by the framework — the dashboard's Customize section uses this `custom` flag to
// list only the user's own additions, distinct from the framework-shipped roster.
const isCustomOrigin = (fm) => fm.origin === 'user-generated';
function listMd(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const fm = frontmatter(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { file: f, name: fm.name || f.replace(/\.md$/, ''), title: fm.title || fm.name || f, capability: fm.capability || '', description: fm.description || '',
      standards: parseFlatList(fm.standards), uses: parseFlatList(fm.uses), custom: isCustomOrigin(fm) };
  });
}
function listSkills(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => {
    const sk = path.join(dir, e.name, 'SKILL.md');
    const fm = fs.existsSync(sk) ? frontmatter(fs.readFileSync(sk, 'utf8')) : {};
    return { name: fm.name || e.name, description: fm.description || '', capability: fm.capability || '',
      inputs: fm.inputs || '', outputs: fm.outputs || '', standard: fm.standard || '', custom: isCustomOrigin(fm) };
  });
}
function readAgents(projectRoot) {
  const dir = path.join(projectRoot, '.spectoflow', 'agents');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const fm = frontmatter(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { name: fm.name || f.replace(/\.md$/, ''), capability: fm.capability || null,
      title: fm.title || '', description: fm.description || '',
      standards: parseFlatList(fm.standards), uses: parseFlatList(fm.uses), custom: isCustomOrigin(fm) };
  });
}
function readSkills(projectRoot) {
  return listSkills(path.join(projectRoot, '.spectoflow', 'skills'));
}

module.exports = {
  parseTaskLine, buildTaskLine, parsePlan, readPlans, readSpecs, updateTaskLine, setTaskStatus, addTaskComment, parseLogLine, buildLogLine,
  nextTaskId, addTask,
  readRuntime, writeRuntime, updateRuntime, RUNTIME_LIMITS, parseAgentLine, appendMessage, readConfig, readWorkflow, readWorkflowGraph, readProject,
  readAgents, readSkills, readCustomDashboards, recordSnapshot, resolvePlansDir, resolveSpecsDir,
};
