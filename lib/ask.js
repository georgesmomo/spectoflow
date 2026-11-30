'use strict';
/*
 * Structured questions (D84) — the way an agent started by the dashboard puts a question with choices to the
 * user, in any agent, with no tool call: one line on its output,
 *
 *   ::spectoflow ask {"id":"currency","question":"One currency or several?","options":[
 *     {"label":"EUR only","description":"simplest","recommended":true},{"label":"EUR and USD"}],
 *     "multi":false,"allowOther":true,"ledger":"Currency handling","spec":"specs/budget.md","role":"intake"}
 *
 * The JSON is ONE line (an agent that pretty-prints it gets its text shown as plain output — nothing is lost, it is
 * just not a card). Everything is untrusted agent output: this module bounds every field, drops what it does not
 * know, numbers the options itself (`o1`…, the only ids an answer may name) and puts the recommended ones first.
 * An answer is built from option ids and free text — never from labels sent back by a client.
 *
 *   id         a slug (made up when missing)             question   what is asked (≤ 600 chars)
 *   options    ≤ 8 × { label ≤ 80, description ≤ 240, recommended? } — none = a free-text question
 *   multi      several options may be picked              allowOther a free-text answer is accepted (default true)
 *   ledger     a short topic (or true): the answer is also recorded as a `D-nnn` line of the spec's `## Decisions`
 *   spec       which spec (inside the specs folder; the newest one when absent or refused)
 *   role       the persona speaking (slug)
 *   kind       "approval" (D100c): a yes/no on something the agent finished (the spec's sign-off) while a plain gate waits for that very
 *              approval — the FIRST option (the recommended one) is the yes, and the person's pick of it also opens the gate, so the
 *              person is asked once, not once by the question and again by the Approve card. Any other answer opens nothing.
 *
 * Pure: no I/O, zero dependency.
 */
const LIMITS = { question: 600, label: 80, description: 240, options: 8, id: 40, ledger: 120, spec: 200, other: 2000 };

class AskError extends Error { constructor(message) { super(message); this.status = 400; } }

const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const slug = (v, n) => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, n);

// → a clean ask object, or null when there is nothing to ask. `raw` is whatever the agent sent. Idempotent: the result,
// normalised again, is the same (the question passes through the runner, the orchestrator and the engine).
function normalizeAsk(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const question = oneLine(raw.question, LIMITS.question);
  if (!question) return null;
  const seen = new Set(), ids = new Set();
  let options = [];
  const list = Array.isArray(raw.options) ? raw.options : [];
  for (let i = 0; i < list.length && options.length < LIMITS.options; i++) {
    const o = list[i];
    const src = typeof o === 'string' ? { label: o } : o;
    if (!src || typeof src !== 'object') continue;
    // An agent often writes "(Recommended)" / "(Recommandé)"… in the label instead of setting the flag (seen in real runs):
    // nothing was preselected. The marker becomes the flag and leaves the label.
    const RECO = /\s*[(\[]\s*(recommended|recommand[ée]e?|recomendad[oa]|empfohlen|consigliat[oa])\s*[)\]]\s*$/i;
    const marked = typeof src.label === 'string' && RECO.test(src.label);
    const label = oneLine(marked ? src.label.replace(RECO, '') : src.label, LIMITS.label);
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    const description = oneLine(src.description, LIMITS.description);
    // `oN` ids are kept when present and unique: normalising an already-normalised question must not renumber it.
    const given = typeof src.id === 'string' && /^o\d{1,2}$/.test(src.id) && !ids.has(src.id) ? src.id : null;
    let oid = given || 'o' + (i + 1);
    while (ids.has(oid)) oid += 'x';
    ids.add(oid);
    options.push({ id: oid, label, ...(description ? { description } : {}), ...(src.recommended === true || marked ? { recommended: true } : {}) });
  }
  const multi = raw.multi === true && options.length > 1;
  // One recommended answer for a single choice; recommended ones first, otherwise the agent's order is kept.
  if (!multi) { let kept = false; options = options.map((o) => { if (o.recommended && kept) { const { recommended, ...rest } = o; return rest; } if (o.recommended) kept = true; return o; }); }
  options = [...options.filter((o) => o.recommended), ...options.filter((o) => !o.recommended)];
  const ask = {
    id: slug(raw.id, LIMITS.id) || 'q-' + Math.abs(hash(question)).toString(36),
    question, options, multi,
    // A question with no options can only be answered in words.
    allowOther: raw.allowOther !== false || !options.length,
  };
  if (raw.ledger === true) ask.ledger = true;
  else if (typeof raw.ledger === 'string' && oneLine(raw.ledger, LIMITS.ledger)) ask.ledger = oneLine(raw.ledger, LIMITS.ledger);
  const spec = oneLine(raw.spec, LIMITS.spec);
  if (spec) ask.spec = spec;
  const role = slug(raw.role, LIMITS.id);
  if (role) ask.role = role;
  if (raw.kind === 'approval' && options.length && !multi) ask.kind = 'approval';
  return ask;
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

// A question that came as plain text (the final-"?" fallback): no options, a free-text answer. `ref` makes the id unique.
const plainAsk = (question, ref) => normalizeAsk({ id: 'plain-' + slug(ref || 'step', 24), question, options: [], allowOther: true });

// One line of agent output → { ask } | { error } | null (not an ask line). Tolerant of the decoration agents add
// around a line (a bullet, a quote marker, backticks), strict about the JSON.
const LINE_RE = /^[\s>*_`-]*::spectoflow\s+ask\b\s*(.*?)[\s`]*$/;
function parseAskLine(line) {
  const m = LINE_RE.exec(String(line == null ? '' : line));
  if (!m) return null;
  const body = m[1];
  if (body[0] !== '{') return { error: 'an ask line carries a JSON object' };
  let obj;
  try { obj = JSON.parse(body); } catch { return { error: 'the JSON of the ask line could not be read' }; }
  const ask = normalizeAsk(obj);
  return ask ? { ask } : { error: 'the ask line has no question' };
}

// The answer a user gave → { text, labels, other, decided }. `input` = { selected: [option ids], other, decide }.
// Option ids are checked against the ask: a client cannot make up a choice.
function answerFrom(ask, input = {}) {
  if (!ask || typeof ask !== 'object') throw new AskError('No question to answer.');
  if (input.decide === true) return { text: 'You decide — record your choice as an assumption.', labels: [], other: '', decided: true };
  const ids = Array.isArray(input.selected) ? input.selected.filter((x) => typeof x === 'string') : (input.selected ? [String(input.selected)] : []);
  const uniq = [...new Set(ids)];
  const labels = uniq.map((id) => { const o = (ask.options || []).find((x) => x.id === id); if (!o) throw new AskError(`Unknown option: ${id}.`); return o.label; });
  if (!ask.multi && uniq.length > 1) throw new AskError('Pick one option.');
  const other = oneLine(input.other, LIMITS.other);
  if (other && !ask.allowOther) throw new AskError('This question only takes one of the options.');
  if (!labels.length && !other) throw new AskError('Pick an option or write an answer.');
  return { text: [...labels, ...(other ? [other] : [])].join('; '), labels, other, decided: false };
}

// Does this answer say yes to an approval question? Only the first option, alone (a free-text word, "you decide", another option: no).
function approves(ask, answer, input = {}) {
  if (!ask || ask.kind !== 'approval' || !answer || answer.decided || answer.other || !ask.options || !ask.options.length) return false;
  const ids = Array.isArray(input.selected) ? input.selected : (input.selected ? [input.selected] : []);
  return ids.length === 1 && ids[0] === ask.options[0].id;
}

// The decision line for the spec's ledger: "<topic>: <answer>". Nothing when the agent was left to decide (it records
// its own assumption) or the ask did not ask for it.
function decisionText(ask, answer) {
  if (!ask || !ask.ledger || !answer || answer.decided) return null;
  const topic = ask.ledger === true ? ask.question.replace(/[?\s]+$/, '') : ask.ledger;
  return oneLine(`${topic}: ${answer.text}`, 400);
}

// What a dashboard-started agent is told about asking (the prompts of the orchestrator and of a fresh chat run). The
// brain (templates/SPECTOFLOW.md) and the clarify skill say the same in their own words.
// Trying the app you built (D101): what the run is allowed to do about it (lib/permissions.js startCommands / loopback curl) and the way that works.
const TRY_NOTE = 'To try the app you built: start it with the project\'s own script (`npm start`, or `npm run dev`) using your shell tool\'s own background option (run_in_background) — never a trailing `&`, `nohup` or a `( … &)` subshell, which are refused —, probe it with `curl -s http://localhost:<port>/…` or `curl -sI …` (no other address, no `-o`; use `-w "%{http_code}"` for the status), then stop it. No `VAR=value` before the command: set the port in the code or with a flag.';

const PROTOCOL_NOTE = 'Asking the user: a person reads this through the spectoflow dashboard, not a terminal, and your own question tool '
  + '(AskUserQuestion, request_user_input…) has nobody to answer it: every question goes through ONE line, never plain prose. When you cannot go on without their answer, '
  + 'print ONE line and stop — ::spectoflow ask {"question":"…","options":[{"label":"…","description":"…","recommended":true},{"label":"…"}],"multi":false,"allowOther":true} '
  + '(single-line JSON; 2 to 6 options, your recommendation first and marked recommended; they pick one or write their own, and you are resumed with the answer). '
  + 'When the answer settles a decision of the spec, add "ledger":"<short topic>" (and "spec":"specs/<file>.md"): the dashboard records it in the spec\'s ## Decisions ledger itself — do not write that line yourself. '
  + 'Asking the person to sign off a finished step (the spec) while `spectoflow next` says a gate waits for that same approval: add "kind":"approval" and put the option that approves FIRST (recommended) — their pick of it opens the gate, so they are not asked twice; never also `spectoflow flow approve`. '
  + 'Never ask optional follow-ups. '
  + TRY_NOTE + ' ' + require('./suggest').NOTE;

// The same rule, in one line, for a message that continues a session (the full note was in its first prompt, long ago in a chat
// that lasts days: without a reminder the agent drifts back to questions in plain prose, which are not clickable).
const ASK_REMINDER = '(Questions for the user: ONE ::spectoflow ask line with options, recommendation first, never plain prose and never your own question tool.)';

module.exports = { LIMITS, AskError, PROTOCOL_NOTE, TRY_NOTE, ASK_REMINDER, normalizeAsk, plainAsk, parseAskLine, answerFrom, approves, decisionText };
