'use strict';
/*
 * The decision ledger of a spec (D81). While an agent clarifies a request it records each decision in the spec
 * it is writing, in a `## Decisions` section, one line per decision:
 *
 *   - D-001 Web app for the whole household (source: user, 2026-11-12)
 *   - D-002 Amounts are stored in cents (source: assumption, 2026-11-12)
 *   - ~~D-003 Single currency (source: assumption, 2026-11-12)~~ → D-004
 *   - D-004 EUR and USD, converted at entry time (source: user, 2026-11-13)
 *
 * `source: assumption` is what the agent decided for the user ("decide", YOLO, soft cap reached); a decision that
 * is replaced is struck through and points to its replacement — never deleted, the history stays readable.
 *
 * Pure helpers over the spec's text, zero dependency. Like lib/store.js they are granular: a call adds or
 * rewrites ONE line (plus the heading when the section is new); every other byte of the file, line endings
 * included, stays as it was. They return the new text — reading and writing the file is the caller's.
 */
const SOURCES = ['user', 'assumption'];
const HEADING = '## Decisions';
const HEADING_RE = /^##\s+Decisions\s*$/i;
const LINE_RE = /^(\s*[-*]\s+)(~~)?(D-(\d+))\s+(.*?)\s+\(source:\s*(user|assumption)(?:,\s*(\d{4}-\d{2}-\d{2}))?\s*\)(~~)?(?:\s*(?:→|->)\s*(D-\d+))?\s*$/;
const today = () => new Date().toISOString().slice(0, 10);
const idOf = (n) => 'D-' + String(n).padStart(3, '0');

const eolOf = (text) => (/\r\n/.test(text) ? '\r\n' : '\n');
const oneLine = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();

// Where the Decisions section sits: { head, end } line indexes (end exclusive), or null. Headings inside a
// fenced code block don't count.
function locate(lines) {
  let inFence = false, head = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\r$/, '');
    if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (head < 0) { if (HEADING_RE.test(l)) head = i; continue; }
    if (/^#{1,2}\s/.test(l)) return { head, end: i };
  }
  return head < 0 ? null : { head, end: lines.length };
}

// → { section: { head, end } | null, decisions: [{ id, n, text, source, date, superseded, supersededBy, line }] }
function parse(text) {
  const lines = String(text || '').split('\n');
  const section = locate(lines);
  const decisions = [];
  if (section) {
    for (let i = section.head + 1; i < section.end; i++) {
      const m = lines[i].replace(/\r$/, '').match(LINE_RE);
      if (!m) continue;
      decisions.push({ id: m[3], n: Number(m[4]), text: m[5], source: m[6], date: m[7] || null, superseded: !!m[2], supersededBy: m[9] || null, line: i });
    }
  }
  return { section, decisions };
}

const format = ({ id, text, source, date }) => `- ${id} ${oneLine(text)} (source: ${source}, ${date})`;

function nextId(text) {
  const { decisions } = parse(text);
  // A struck-through line's pointer counts too: its replacement may not be written yet.
  const used = decisions.map((d) => Math.max(d.n, d.supersededBy ? Number(d.supersededBy.slice(2)) : 0));
  return idOf(Math.max(0, ...used) + 1);
}

function check({ text, source = 'user', date = today() }) {
  const t = oneLine(text);
  if (!t) throw new Error('A decision needs a text.');
  if (!SOURCES.includes(source)) throw new Error(`A decision's source is one of: ${SOURCES.join(', ')}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('A decision date looks like 2026-11-12.');
  if (/~~/.test(t) || /\(source:/i.test(t)) throw new Error('A decision text cannot contain "~~" or "(source:".');
  return { text: t, source, date };
}

// Adds one decision line at the end of the section (the section is created at the end of the file when the spec
// has none). → { text: <new file text>, id, line: <the line written> }
function append(text, decision) {
  const src = String(text || '');
  const d = { ...check(decision), id: nextId(src) };
  const line = format(d);
  const eol = eolOf(src);
  const lines = src === '' ? [] : src.split('\n');
  const section = locate(lines);
  if (!section) {
    const body = src.replace(/(\r?\n)*$/, '');
    return { text: (body ? body + eol + eol : '') + HEADING + eol + eol + line + eol, id: d.id, line };
  }
  // After the last non-blank line of the section; right under the heading (after one blank line) when empty.
  let at = section.end;
  while (at > section.head + 1 && !lines[at - 1].trim()) at--;
  const out = lines.slice();
  if (at === section.head + 1) { out.splice(at, 0, eol === '\r\n' ? '\r' : '', line + (eol === '\r\n' ? '\r' : '')); }
  else out.splice(at, 0, line + (eol === '\r\n' ? '\r' : ''));
  return { text: out.join('\n'), id: d.id, line };
}

// Replaces decision `oldId` by a new one: the new line is appended, the old one is struck through and points to
// it. → { text, id (the new one), superseded: oldId }
function supersede(text, oldId, decision) {
  const src = String(text || '');
  const { decisions } = parse(src);
  const old = decisions.find((x) => x.id.toUpperCase() === String(oldId).toUpperCase());
  if (!old) throw new Error(`No decision ${oldId} in this spec.`);
  if (old.superseded) throw new Error(`${old.id} is already superseded${old.supersededBy ? ' by ' + old.supersededBy : ''}.`);
  const added = append(src, decision);
  const lines = added.text.split('\n');
  const cr = lines[old.line].endsWith('\r') ? '\r' : '';
  const m = lines[old.line].replace(/\r$/, '').match(LINE_RE);
  lines[old.line] = `${m[1]}~~${m[3]} ${m[5]} (source: ${m[6]}${m[7] ? ', ' + m[7] : ''})~~ → ${added.id}${cr}`;
  return { text: lines.join('\n'), id: added.id, superseded: old.id };
}

// The decisions still in force (not struck through), in order.
const active = (text) => parse(text).decisions.filter((d) => !d.superseded);

module.exports = { parse, append, supersede, nextId, active, format, SOURCES, HEADING };
