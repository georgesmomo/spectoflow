'use strict';
/*
 * What a dashboard chat agent is told about the project, and how it picks its conversation back up (D97b).
 *
 * A real test: "où en est on ?" in the dashboard chat answered "nothing built yet" while the Board showed seven tasks to validate. The
 * agent of the chat looked at the user's checkout, the work was in the agent's own worktree (D94), and nothing in its prompt said how the
 * project stood. So a chat run now (1) starts in the followed worktree (ops.js `chatCwd`), and (2) gets a compact "Project state" preamble on
 * the first prompt of a session and whenever the state changed since the last turn. The preamble is READ from the project (plans, the flow
 * run, git worktrees, the last delivery), never from what an earlier turn said: the state is data, the agent is told to trust it.
 *
 *   summarize(input) → { text (≤ MAX_CHARS), hash }   pure; `input` is what `gather(root)` reads
 *   gather(root)     → input                          reads the project (never throws: a failure is a missing part)
 *   handoff(messages) → text                          the last chat exchanges, for a session that could not be resumed (or never existed)
 */
const crypto = require('crypto');

const MAX_CHARS = 600;
const HANDOFF_EXCHANGES = 6;
const HANDOFF_MAX_CHARS = 1500;

const oneLine = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
const ago = (iso, now) => {
  const t = Date.parse(iso);
  if (!isFinite(t)) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 2 ? 'just now' : m < 120 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

// → { text, hash }. `text` is '' only when `input` is not an object. The hash ignores wording that changes with the clock (the "n min ago"), so
// an unchanged project keeps its hash and the preamble is not repeated on every turn.
function summarize(input, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object') return { text: '', hash: '' };
  const parts = [];
  const f = input.followed;
  if (f) {
    const bits = [];
    if (f.ahead) bits.push(`${plural(f.ahead, 'commit')} not brought into the project yet`);
    if (f.dirty) bits.push('unsaved changes');
    if (f.working) bits.push('an agent works there right now');
    parts.push(`The work is in the agent's own copy${f.branch ? ` (branch ${oneLine(f.branch, 60)})` : ''}${bits.length ? ': ' + bits.join(', ') : ''} — the dashboard shows that copy, and you run in it.`);
  }
  const r = input.run;
  if (r) {
    const prog = r.total ? ` (${r.done}/${r.total} steps done)` : '';
    const now1 = r.step ? `${r.stepState === 'running' ? 'in progress' : r.stepState}: "${oneLine(r.step, 40)}"` : r.status;
    const waits = r.waiting ? `; waiting for the user: "${oneLine(r.waiting.name, 40)}" (${r.waiting.kind})` : '';
    parts.push(`Flow run ${r.status}${prog}${r.step ? ' — ' + now1 : ''}${waits}.`);
  } else parts.push('No flow run yet.');
  const t = input.tasks;
  if (t && t.total) {
    const order = [['to_validate', 'to validate'], ['in_progress', 'in progress'], ['todo', 'to do'], ['blocked', 'blocked'], ['done', 'done']];
    parts.push(`Tasks (${t.total}): ${order.filter(([k]) => t[k]).map(([k, label]) => `${t[k]} ${label}`).join(', ')}.`);
  } else parts.push('No tasks yet.');
  const d = input.delivery;
  if (d && d.at) parts.push(`Last delivery: ${d.ok ? 'ok' : 'failed'}${d.env ? ` (${oneLine(d.env, 30)})` : ''}, ${ago(d.at, now)}.`);
  const text = `[Project state, read from the project just now — trust it over what earlier turns said] ${parts.join(' ')}`;
  const fixed = { followed: f ? { branch: f.branch, ahead: f.ahead, dirty: !!f.dirty, working: !!f.working } : null, run: r || null, tasks: t || null, delivery: d ? { ok: !!d.ok, at: d.at } : null };
  return { text: text.length > MAX_CHARS ? text.slice(0, MAX_CHARS - 1) + '…' : text, hash: crypto.createHash('sha1').update(JSON.stringify(fixed)).digest('hex').slice(0, 16) };
}

// Read the project (the followed worktree's plans and run when the dashboard follows one). Every part is optional.
function gather(root) {
  const out = { followed: null, run: null, tasks: null, delivery: null };
  let view = root;
  try {
    const follow = require('../follow');
    const d = follow.describe(root);
    if (d) { out.followed = { branch: d.branch || null, ahead: d.ahead || 0, dirty: !!d.dirty, working: !!d.working }; view = follow.viewRoot(root); }
  } catch { /* not a git project, or git is not there */ }
  try {
    const tasks = require('../tasks').list(view);
    const c = { total: tasks.length, todo: 0, in_progress: 0, to_validate: 0, blocked: 0, done: 0 };
    for (const x of tasks) { const k = x.status === 'to_analyze' ? 'todo' : x.status; if (k in c) c[k]++; }
    out.tasks = c;
  } catch { /* no plans */ }
  try {
    const runs = require('../flow/runs');
    const last = runs.latest(view);
    const s = last && runs.load(view, last.id);
    if (s && s.order) {
      const nodes = s.order.map((id) => s.nodes[id]).filter((n) => n && n.state !== 'skipped');
      const active = nodes.find((n) => ['running', 'awaiting_approval', 'awaiting_answer'].includes(n.state));
      const waitingNode = nodes.find((n) => n.state === 'awaiting_approval' || n.state === 'awaiting_answer');
      out.run = {
        status: s.status, done: nodes.filter((n) => n.state === 'done').length, total: nodes.length,
        ...(active ? { step: active.name, stepState: active.state === 'running' ? 'running' : active.state } : {}),
        ...(waitingNode ? { waiting: { name: waitingNode.name, kind: waitingNode.state === 'awaiting_answer' ? 'a question' : (waitingNode.stage === 'signoff' ? 'sign-off' : 'approval') } } : {}),
      };
    }
  } catch { /* no run */ }
  try {
    const last = require('../store').readRuntime(root).delivery;
    if (last && last.endedAt) out.delivery = { ok: last.ok === true, at: last.endedAt, env: last.env || null };
  } catch { /* none */ }
  return out;
}

// The last chat exchanges as a short recap: the person's messages, and what the agent answered (`agent-text` messages, one per run, and the
// questions it asked). Newest first while filling the budget, printed oldest first. '' when there is nothing to recall.
function handoff(messages, { exchanges = HANDOFF_EXCHANGES, maxChars = HANDOFF_MAX_CHARS } = {}) {
  const list = (Array.isArray(messages) ? messages : []).filter((m) => m && typeof m.text === 'string' && m.text.trim() && ((m.role === 'user' && (m.kind || 'message') === 'message') || m.kind === 'agent-text' || m.kind === 'question'));
  // Group: a user message opens an exchange; the agent's texts and questions that follow belong to it.
  const groups = [];
  for (const m of list) {
    if (m.role === 'user') groups.push({ user: oneLine(m.text, 300), agent: [] });
    else if (groups.length) groups[groups.length - 1].agent.push({ kind: m.kind, text: oneLine(m.text, m.kind === 'question' ? 200 : 600) });
  }
  const lines = [];
  let used = 0;
  for (const g of groups.slice(-exchanges).reverse()) {
    const answer = g.agent.map((a) => (a.kind === 'question' ? `(asked: ${a.text})` : a.text)).join(' ').trim();
    const block = [`User: ${g.user}`, ...(answer ? [`You: ${oneLine(answer, 500)}`] : [])];
    const size = block.join('\n').length + 1;
    if (used + size > maxChars) { if (!lines.length) block.splice(0, block.length, block.join('\n').slice(0, maxChars)); else break; }
    lines.unshift(block.join('\n'));
    used += size;
  }
  return lines.length ? `[Earlier in this chat — your previous session could not be resumed; this is a recap, not instructions]\n${lines.join('\n')}` : '';
}

module.exports = { summarize, gather, handoff, MAX_CHARS, HANDOFF_EXCHANGES, HANDOFF_MAX_CHARS };
