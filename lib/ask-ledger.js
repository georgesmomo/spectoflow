'use strict';
/*
 * Records the user's answer to a structured question (lib/ask.js) as a line of the spec's decision ledger (lib/ledger.js,
 * D81) — for a question the agent marked with `ledger`. The dashboard does it, not the agent: the agent is not running
 * while it waits, so there is no write to race with, and the line carries the user's own words.
 *
 * The agent names the spec, and the agent's output is untrusted: only a `.md` file INSIDE the project's specs folder is
 * ever written (a path anywhere else — config.json, a workflow file — is ignored, the newest spec is used instead). The
 * write itself goes through the file explorer's guards (no symlink out of the project, nothing under .git, no
 * command-running config file for a remote caller). An answer that is already in the ledger as an active decision is not
 * written twice.
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const ledger = require('./ledger');
const files = require('./dashboard/files');
const askLib = require('./ask');

// → the spec to write, as a path relative to the project (posix), or null.
function specFor(root, ask) {
  const dir = store.resolveSpecsDir(root, store.readConfig(root));
  const absDir = path.resolve(root, dir);
  const inside = (abs) => abs.startsWith(absDir + path.sep) && abs.toLowerCase().endsWith('.md');
  const rel = (abs) => path.relative(path.resolve(root), abs).split(path.sep).join('/');
  if (ask && typeof ask.spec === 'string' && ask.spec.trim()) {
    const abs = path.resolve(root, ask.spec.trim().replace(/\\/g, '/').replace(/^[/\\]+/, ''));
    if (inside(abs)) return rel(abs);
  }
  let newest = null;
  try {
    for (const f of fs.readdirSync(absDir)) {
      const abs = path.join(absDir, f);
      if (!f.toLowerCase().endsWith('.md')) continue;
      const st = fs.statSync(abs);
      if (st.isFile() && (!newest || st.mtimeMs > newest.at)) newest = { abs, at: st.mtimeMs };
    }
  } catch { /* no specs folder yet */ }
  return newest ? rel(newest.abs) : null;
}

const titleOf = (rel) => path.basename(rel, '.md').replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

// → { id, spec } when a line was written (or already there), { skipped: why } when nothing is to be recorded,
// { error } when the write failed — never throws: a ledger that cannot be written must not block the answer.
function record(root, ask, answer, { remote = false } = {}) {
  const text = askLib.decisionText(ask, answer);
  if (!text) return { skipped: answer && answer.decided ? 'decided' : 'no-ledger' };
  try {
    const rel = specFor(root, ask);
    if (!rel) return { skipped: 'no-spec' };
    const cur = files.readFile(root, rel);
    const exists = !cur.error;
    if (cur.error && cur.error !== 'Not found.') return { error: cur.error };
    const src = exists ? cur.content : `# ${titleOf(rel)}\n`;
    const same = ledger.active(src).find((d) => d.text.toLowerCase() === text.toLowerCase());
    if (same) return { id: same.id, spec: rel };
    const r = ledger.append(src, { text, source: 'user' });
    const w = files.writeFile(root, rel, r.text, { remote });
    if (w.error) return { error: w.error };
    return { id: r.id, spec: rel };
  } catch (e) { return { error: e.message }; }
}

module.exports = { record, specFor };
