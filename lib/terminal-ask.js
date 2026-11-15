'use strict';
/*
 * A question an agent puts to the user IN A TERMINAL (D93) — through its own selectable-question tool (Claude Code's AskUserQuestion,
 * OpenCode's `question`…) or plain numbered options — made visible to the dashboard. The agent calls `spectoflow ask` BEFORE asking
 * (this module records the pending question) and `spectoflow ask --answer` AFTER (it records the choice, also in the spec's decision
 * ledger when the question carried a `ledger`). The dashboard draws the pending question as the card of D84; the answer is given where
 * the agent asked, so the card says "answer in your terminal" and goes away when it is answered.
 *
 * One pending question per project, in runtime.json → `terminalAsk` (volatile, gitignored, locked by store.updateRuntime):
 *
 *   { id, question, options:[{id,label,description?,recommended?}], multi, allowOther, ledger?, spec?, role?,   what lib/ask.js normalised
 *     kind: 'question' | 'approval',      an approval is a yes/no on something the agent finished (the spec, the plan…)
 *     agent, runId?, step?, stepName?, at, waitable?, waitAt?, answer? }
 *
 * `--wait` is the one path where the DASHBOARD can answer: the agent does not use its native tool but blocks on `spectoflow ask --wait`,
 * which polls this record; the dashboard's click (`ask.answer`, a browser page only) writes `answer`, the waiting process reads it. A
 * waiting process refreshes `waitAt`: a card offers buttons only while somebody is really waiting (WAIT_FRESH_MS).
 *
 * Everything the agent sends is bounded by lib/ask.js. Never throws for a missing project piece: the question is still recorded.
 */
const store = require('./store');
const askLib = require('./ask');
const askLedger = require('./ask-ledger');

const STALE_MS = 2 * 3600 * 1000;      // a question nobody closed (the agent died, the session ended) stops showing
const WAIT_FRESH_MS = 20 * 1000;       // a waiter polls every second or so: older than this = nobody is waiting any more
const KINDS = ['question', 'approval'];

const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// The run the agent is working in and the step it is on (the one it was handed and has not reported), for the card's context.
function context(root) {
  try {
    const flow = require('./flow');
    const rec = flow.active(root, 'agent');
    if (!rec) return {};
    const s = flow.load(root, rec.id);
    const id = s.order.find((k) => ['running', 'awaiting_approval'].includes(s.nodes[k].state));
    return { runId: s.runId, ...(id ? { step: id, stepName: s.nodes[id].name } : {}) };
  } catch { return {}; }
}

// → the record to store from what the agent gave (the shape of lib/ask.js, plus `kind`), or null when there is no question.
function build(input, { agent, root } = {}) {
  const raw = { ...(input || {}) };
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'question';
  if (kind === 'approval' && !(Array.isArray(raw.options) && raw.options.length)) {
    raw.options = [{ label: 'Yes, go ahead', recommended: true }, { label: 'No, I want changes' }];
  }
  const ask = askLib.normalizeAsk(raw);
  if (!ask) return null;
  return { ...ask, kind, agent: oneLine(agent, 40) || 'agent', ...(root ? context(root) : {}), at: new Date().toISOString() };
}

const fresh = (rec, now = Date.now()) => !!rec && now - Date.parse(rec.at) < STALE_MS;
const waiting = (rec, now = Date.now()) => !!(rec && rec.waitable && rec.waitAt && now - Date.parse(rec.waitAt) < WAIT_FRESH_MS);

// The pending question, or null (none, or too old to be true).
function current(root) {
  const rec = store.readRuntime(root).terminalAsk;
  return rec && rec.id && fresh(rec) ? rec : null;
}

// Record a new pending question (it replaces an older one: the agent moved on). `waitable` = it will block on --wait.
// → the stored record. The question also lands in the chat log, like the ask line of a dashboard run does.
function open(root, input, { agent, waitable = false } = {}) {
  const rec = build(input, { agent, root });
  if (!rec) return null;
  if (waitable) { rec.waitable = true; rec.waitAt = rec.at; }
  store.updateRuntime(root, (rt) => { rt.terminalAsk = rec; });
  try { store.appendMessage(root, { role: rec.role || 'agent', kind: 'question', text: rec.question, agent: rec.agent, ...(rec.runId ? { runId: rec.runId } : {}), ask: stripForLog(rec), via: 'terminal' }); } catch { /* the card is what matters */ }
  return rec;
}
const stripForLog = (rec) => { const { agent, runId, step, stepName, at, waitable, waitAt, answer, ...ask } = rec; return ask; };

// What the user said → the answer object lib/ask.js builds, from words the AGENT passes: an option's label (any case), its id (o1…),
// or anything else, which is the user's own answer. A user who already answered in the terminal must never be refused here, so
// nothing throws: the words that match no option become `other`, bounded.
function interpret(rec, given, { decided = false } = {}) {
  if (decided) return askLib.answerFrom(rec, { decide: true });
  const parts = (Array.isArray(given) ? given : [given]).map((x) => oneLine(x, askLib.LIMITS.other)).filter(Boolean);
  const selected = [], rest = [];
  for (const p of parts) {
    const o = (rec.options || []).find((x) => x.id === p || x.label.toLowerCase() === p.toLowerCase());
    if (o && !selected.includes(o.id)) selected.push(o.id); else if (!o) rest.push(p);
  }
  const labelsOf = (ids) => ids.map((id) => rec.options.find((x) => x.id === id).label);
  const sel = rec.multi ? selected : selected.slice(0, 1);
  const other = rest.join('; ');
  if (!sel.length && !other) return null;
  return { text: [...labelsOf(sel), ...(other ? [other] : [])].join('; '), labels: labelsOf(sel), other, decided: false };
}

// Close the pending question with the user's answer: the ledger line (when asked for), the chat log, then the record goes.
// → { answer, ledger, record } | { error }.
function close(root, answerObj, { via = 'terminal', remote = false } = {}) {
  const rec = store.readRuntime(root).terminalAsk;
  if (!rec || !rec.id) return { error: 'no question is waiting' };
  let ledger = null;
  try { ledger = askLedger.record(root, rec, answerObj, { remote }); } catch { ledger = null; }
  store.updateRuntime(root, (rt) => { if (rt.terminalAsk && rt.terminalAsk.id === rec.id) delete rt.terminalAsk; });
  try {
    store.appendMessage(root, { role: 'user', kind: 'message', text: answerObj.decided ? 'You decide' : answerObj.text, via });
    if (ledger && ledger.id) store.appendMessage(root, { role: 'orchestrator', agent: 'orchestrator', kind: 'status', text: `recorded ${ledger.id} in ${ledger.spec}` });
  } catch { /* the answer stands without its log line */ }
  return { answer: answerObj, ledger, record: rec };
}

// The user answered in the terminal and the agent says what they chose.
function answer(root, given, opts = {}) {
  const rec = store.readRuntime(root).terminalAsk;
  if (!rec || !rec.id) return { error: 'no question is waiting (spectoflow ask "<question>" … first)' };
  const a = interpret(rec, given, opts);
  if (!a) return { error: 'say what the user chose: spectoflow ask --answer "<option label or their own words>"  (or --decided)' };
  return close(root, a, { via: 'terminal' });
}

// Leave without an answer (the agent moved on, the run ended).
function clear(root) {
  const had = store.readRuntime(root).terminalAsk;
  if (!had) return false;
  store.updateRuntime(root, (rt) => { delete rt.terminalAsk; });
  return true;
}

// ---- the dashboard's side (op ask.answer) ------------------------------------------------------------------------------------------

// The dashboard answers a question somebody is waiting on. The answer is only WRITTEN here; the waiting `spectoflow ask --wait` reads it,
// records it (ledger, chat) and clears it — so the agent is told exactly once.
function submit(root, input) {
  const rec = store.readRuntime(root).terminalAsk;
  if (!rec || !rec.id || rec.id !== input.id) return { status: 409, error: 'That question is no longer waiting.' };
  if (!waiting(rec)) return { status: 409, error: `${rec.agent || 'The agent'} asks this in its terminal: answer there.` };
  let a;
  try { a = askLib.answerFrom(rec, input); } catch (e) { if (e instanceof askLib.AskError) return { status: 400, error: e.message }; throw e; }
  store.updateRuntime(root, (rt) => { if (rt.terminalAsk && rt.terminalAsk.id === rec.id) rt.terminalAsk.answer = { ...a, via: 'dashboard', at: new Date().toISOString() }; });
  return { ok: true, answer: a.text };
}

// The waiting process reads (no write: the dashboard reloads on every write) and, every few seconds, refreshes its heartbeat.
// → { gone: true } (answered elsewhere, cleared), { answer } or {} (still pending).
function poll(root, id) {
  const r = store.readRuntime(root).terminalAsk;
  if (!r || r.id !== id) return { gone: true };
  return r.answer ? { answer: r.answer } : {};
}
function heartbeat(root, id) {
  store.updateRuntime(root, (rt) => { if (rt.terminalAsk && rt.terminalAsk.id === id && !rt.terminalAsk.answer) rt.terminalAsk.waitAt = new Date().toISOString(); });
}

module.exports = { STALE_MS, WAIT_FRESH_MS, KINDS, build, open, current, answer, close, interpret, clear, submit, poll, heartbeat, waiting, fresh };
