'use strict';
/*
 * The one line an agent says to the user when `spectoflow next` starts a run: which steps will not run, and why, in plain words
 * ("Skipping Brainstorm and Analysis: small change."). The real runs of phase 8a showed the agent passes a skip on only when it is
 * handed the sentence — a list of step names and raw conditions was dropped or garbled, and the light install's skipped steps were
 * never mentioned at all (D90).
 *
 * What is announced: a step the run will not do although the user could expect it —
 *   - its `when:` condition does not hold for this request ("small change", "a bug fix", "nothing to deliver");
 *   - it is off, the facts call for it, and nothing was allowed to switch it on: its module is not installed ("not installed
 *     here") or it is switched off in workflow.md. (Deliver and Security review are not here: they have their own, stronger
 *     message — the agent asks the user, see FACT_DRIVEN.)
 * A step the user switched off that the facts do not call for is not mentioned (it would only be noise on every run).
 */
const expr = require('./expr');
const modulesLib = require('../modules');

// The facts' order, so a clause list reads the same way every time.
const FACT_ORDER = ['size', 'type', 'touches', 'target', 'rigor', 'mode'];

// One fact that kept a condition from holding → a few plain words. `value` is what the request's facts say.
function clause(fact, value) {
  const v = Array.isArray(value) ? value : [value];
  switch (fact) {
    case 'size': return { quick: 'small change', standard: 'not a major change', major: 'major change' }[v[0]] || `${v[0]} change`;
    case 'type': return { new: 'a brand-new app', feature: 'a feature, not a new app', bugfix: 'a bug fix', refactor: 'a refactoring', docs: 'a docs change' }[v[0]] || `a ${v[0]} task`;
    case 'touches': return v.length && v[0] ? `it touches ${v.join(', ')}` : 'nothing sensitive is touched';
    case 'target': return v[0] === 'none' || v[0] == null ? 'nothing to deliver' : `delivery is to ${v[0]}`;
    case 'rigor': return `a ${v[0]} level of rigor`;
    case 'mode': return `${v[0]} mode`;
    default: return `${fact} is ${v.join(', ')}`;
  }
}

// A `when:` that did not hold → the clauses of the conditions that failed, in the facts' order. When the condition has alternatives
// (`||`) the branch that came closest to holding is the one explained. Never throws; unreadable text → null.
function whyWhenFailed(when, facts) {
  let p;
  try { p = expr.parse(when); } catch { return null; }
  if (!p || !p.ok) return null;
  let best = null;
  for (const ands of p.ast) {
    const failing = ands.filter((c) => !expr.evaluate(`${c.fact}${c.op}${c.values.join('|')}`, facts).value);
    if (!best || failing.length < best.length) best = failing;
  }
  if (!best || !best.length) return null;
  const facts2 = [...new Set(best.map((c) => c.fact))].sort((a, b) => FACT_ORDER.indexOf(a) - FACT_ORDER.indexOf(b));
  return facts2.map((f) => clause(f, facts[f])).join(', ');
}

const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// state: a run (flow engine state). → { line: string | null, items: [{ id, name, code, why }] }
// `factDriven`: step ids with their own message (flow.FACT_DRIVEN) — a step off although the facts call for it is not repeated here.
function announcement(root, state, { factDriven = new Set() } = {}) {
  const items = [];
  for (const id of state.order) {
    const n = state.nodes[id];
    if (!n || n.state !== 'skipped' || !n.skip) continue;
    if (n.skip.code === 'when') {
      items.push({ id, name: n.name, code: 'when', why: whyWhenFailed(n.when, state.facts) || 'not needed for this request' });
    } else if (n.skip.code === 'disabled' && n.skip.wanted && !factDriven.has(id)) {
      let installed = true;
      try { installed = modulesLib.stepResolves(root, { cap: n.cap, skill: n.skill }); } catch { installed = true; }
      items.push({ id, name: n.name, code: installed ? 'disabled' : 'module-missing', why: installed ? 'switched off in your workflow' : 'optional, not installed in this project' });
    }
  }
  if (!items.length) return { line: null, items };
  const groups = new Map();
  for (const it of items) groups.set(it.why, [...(groups.get(it.why) || []), it.name]);
  const line = `Skipping ${[...groups].map(([why, names]) => `${list(names)}: ${why}`).join('; ')}.`;
  return { line, items };
}

module.exports = { announcement, whyWhenFailed, clause };
