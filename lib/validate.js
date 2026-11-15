'use strict';
/*
 * "Your turn" (D95b): what a person needs to validate a task the agent says it finished — why it waits, what was done, what to check, how.
 *
 *   forTask(root, plan, task, opts) → { why, done, check, how, spec }
 *
 *   why    { code: 'mode', mode }            the mode (manual / semi) wants the user's OK before a task is done; the UI words it
 *   done   { note, by, at } | null           the history line that moved the task to "to validate" — the agent's `--note`
 *   check  [{ id, requirement, scenarios }]  the REQ ids named in the task title, resolved to the spec's requirement line and its scenarios
 *          (empty: the title itself is what to check, the UI falls back to it)
 *   how    { run, test } | null              the project card's Run / Test lines (.spectoflow/memory.md), when the card exists
 *   spec   'specs/x.md' | null               the spec the REQ ids were looked up in
 *
 * The spec is the one named in the plan's header (`Spec: specs/x.md`), else the spec with the plan's own file name, else the specs folder (a
 * plan nobody linked). Plain reads, bounded, never throws: a person reads this, a missing line is just a missing line.
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const projectMemory = require('./project-memory');

const MAX_SPEC_BYTES = 400000;
const MAX_BLOCK = 8;       // lines kept for one requirement / scenario
const MAX_TEXT = 600;      // characters kept for one of them

const clean = (s) => String(s).replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
const reqIds = (title) => [...new Set((String(title || '').match(/\bREQ-\d+\b/gi) || []).map((x) => x.toUpperCase()))];

// `Spec: specs/x.md` (or `**Spec:** …`, `> Spec: …`) in the plan's header, before its first `##` heading.
function headerSpec(planText) {
  for (const line of String(planText).split('\n')) {
    if (/^##\s/.test(line)) break;
    const m = line.match(/^[\s>*_-]*Spec(?:ification)?\s*[:：]\s*\**\s*(?:\[[^\]]*\]\()?`?([^\s`)\]]+\.md)/i);
    if (m) return m[1].replace(/^\.\//, '');
  }
  return null;
}

function readInside(root, rel) {
  if (!rel) return null;
  const fp = path.resolve(root, rel);
  const base = path.resolve(root) + path.sep;
  if (!fp.startsWith(base)) return null; // never outside the project
  try { const st = fs.statSync(fp); if (!st.isFile() || st.size > MAX_SPEC_BYTES) return null; return fs.readFileSync(fp, 'utf8'); } catch { return null; }
}

// The spec files to look in, best first → [{ rel, text }]
function candidateSpecs(root, planFile) {
  const cfg = store.readConfig(root);
  const plansDir = store.resolvePlansDir(root, cfg), specsDir = store.resolveSpecsDir(root, cfg);
  const out = [], seen = new Set();
  const add = (rel) => { const text = readInside(root, rel); if (text !== null && !seen.has(rel)) { seen.add(rel); out.push({ rel, text }); } };
  const header = headerSpec(readInside(root, `${plansDir}/${planFile}`) || '');
  if (header) { add(header); add(`${specsDir}/${path.basename(header)}`); }
  add(`${specsDir}/${planFile}`);
  if (!out.length) for (const f of store.readSpecs(root).slice(0, 12)) add(`${specsDir}/${f}`);
  return out;
}

// The lines that follow a requirement / scenario line and belong to it (indented, or Given / When / Then), up to a blank line or a heading.
function block(lines, at) {
  const out = [lines[at]];
  const baseIndent = lines[at].match(/^\s*/)[0].length;
  for (let i = at + 1; i < lines.length && out.length < MAX_BLOCK; i++) {
    const l = lines[i];
    if (!l.trim() || /^#{1,6}\s/.test(l)) break;
    if (/^\s*(?:[-*+]\s*)?\**(?:given|when|then|and|but)\b/i.test(l) || l.match(/^\s*/)[0].length > baseIndent) out.push(l); else break;
  }
  return clean(out.map(clean).join(' '));
}

// REQ-001 → { id, requirement, scenarios[] } looked up in one spec's text, or null.
function resolveReq(text, id) {
  const lines = text.split('\n');
  const re = new RegExp(`\\b${id}(?!\\d)`, 'i');
  let section = '', requirement = null;
  const scenarios = [];
  lines.forEach((line, i) => {
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h && /^#{1,2}\s/.test(line)) section = h[1]; // the section (## Requirements / ## Scenarios), not a sub-heading
    if (!re.test(line)) return;
    const inScenarios = /scenario/i.test(section) || /\bscenario\b/i.test(line);
    if (inScenarios && (requirement !== null || /scenario/i.test(section))) { if (scenarios.length < 4) scenarios.push(block(lines, i)); return; }
    if (requirement === null) {
      if (h) { // a requirement heading: its body (the paragraph and the scenarios under it) up to the next heading
        const body = [];
        for (let j = i + 1; j < lines.length && !/^#{1,6}\s/.test(lines[j]) && body.length < MAX_BLOCK * 2; j++) if (lines[j].trim()) body.push(lines[j]);
        const first = body.findIndex((l) => !/^\s*(?:[-*+]\s*)?\**(?:given|when|then|and|but|scenario)\b/i.test(l));
        requirement = clean(`${h[1].replace(re, '').replace(/^[\s:—–-]+/, '')} ${first >= 0 ? body[first] : ''}`) || clean(h[1]);
        body.filter((l, k) => k !== first && /\b(?:given|when|then)\b/i.test(l)).slice(0, 4).forEach((l) => { if (scenarios.length < 4) scenarios.push(clean(l)); });
      } else requirement = block(lines, i);
    }
  });
  const bare = (x) => x.replace(re, '').replace(/^[\s:—–.-]+/, '').trim() || x; // the id is the label, not part of the sentence
  return requirement === null ? null : { id, requirement: bare(requirement), scenarios: scenarios.map(bare) };
}

function howToCheck(root) {
  try {
    const entries = projectMemory.read(projectMemory.fileFor(root)).entries || [];
    const get = (id, label) => { const e = entries.find((x) => x.id === id); return e ? String(e.text).replace(new RegExp(`^${label}:\\s*`, 'i'), '').trim() : null; };
    const run = get('pc-run', 'Run'), test = get('pc-test', 'Test');
    return run || test ? { run, test } : null;
  } catch { return null; }
}

// plan: { file, phases } as store.readPlans gives it; task: one of its tasks.
function forTask(root, plan, task, { mode } = {}) {
  const m = mode || String((store.readConfig(root) || {}).mode || 'semi');
  const hist = (task.history || []).filter((h) => h.to === 'to_validate');
  const last = hist[hist.length - 1] || null;
  const check = [];
  let specRel = null;
  const ids = reqIds(task.title);
  if (ids.length) {
    const specs = candidateSpecs(root, plan.file);
    for (const id of ids) for (const s of specs) { const r = resolveReq(s.text, id); if (r) { check.push(r); specRel = specRel || s.rel; break; } }
  }
  return { why: { code: 'mode', mode: m }, done: last && last.note ? { note: last.note, by: last.by || null, at: last.at } : null, check, how: howToCheck(root), spec: specRel };
}

// Every task waiting for validation → { 'T-001': forTask(...) } (empty when none: nothing is read).
function forPlans(root, plans, opts) {
  const out = {};
  for (const pl of plans || []) for (const ph of pl.phases) for (const t of ph.tasks) if (t.status === 'to_validate') out[t.id] = forTask(root, pl, t, opts);
  return out;
}

module.exports = { forTask, forPlans, resolveReq, headerSpec, reqIds };
