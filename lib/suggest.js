'use strict';
/*
 * `::spectoflow suggest {"id":"connect","params":{"service":"github"}}` (D98c) — how an agent started by the dashboard points the person at
 * a command spectoflow knows: the chat shows a card with the exact command and a Run button. ONE line of JSON, like `::spectoflow ask`.
 * Anything the agent prints as a command in any other form stays text (to copy, nothing to click).
 *
 * The line is untrusted agent output: only a catalog id with parameters that pass the catalog's own validation is accepted (so no free text
 * ever reaches a shell), the line is bounded, and the card carries just `{id, params, title}` — the exact words are worked out by the
 * server when the person asks to run it (`command.offer`).
 */
const catalog = require('./command-catalog');

const MAX_LINE = 600;
const LINE_RE = /^[\s>*_`-]*::spectoflow\s+suggest\b\s*(.*?)[\s`]*$/;

// One line of agent output → { suggest: { id, params, title } } | { error } | null (not a suggest line).
function parseSuggestLine(line) {
  const text = String(line == null ? '' : line);
  if (text.length > MAX_LINE * 2) return /^[\s>*_`-]*::spectoflow\s+suggest\b/.test(text.slice(0, 200)) ? { error: 'a suggest line is short: one catalog command' } : null;
  const m = LINE_RE.exec(text);
  if (!m) return null;
  const body = m[1];
  if (body.length > MAX_LINE) return { error: 'a suggest line is short: one catalog command' };
  if (body[0] !== '{') return { error: 'a suggest line carries a JSON object' };
  let obj;
  try { obj = JSON.parse(body); } catch { return { error: 'the JSON of the suggest line could not be read' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: 'the suggest line must be an object' };
  if (Object.keys(obj).some((k) => k !== 'id' && k !== 'params')) return { error: 'a suggest line has only id and params' };
  let params;
  try { params = catalog.validate(obj.id, obj.params); } catch (e) { return { error: e.message }; }
  const entry = catalog.get(obj.id);
  return { suggest: { id: obj.id, params, title: entry.title } };
}

const NOTE = 'To point the user at a command they can run with one click (install or connect a tool, update, start Docker), print ONE line and carry on: '
  + `::spectoflow suggest {"id":"<${catalog.ids().join('|')}>","params":{…}} `
  + '(e.g. {"id":"connect","params":{"service":"github"}}; services: github, gitlab, vercel, netlify, cloudflare; tools: gh, glab, vercel, netlify, wrangler). '
  + 'Any other command you mention stays plain text to copy.';

module.exports = { parseSuggestLine, NOTE, MAX_LINE };
