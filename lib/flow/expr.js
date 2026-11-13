'use strict';
/*
 * The condition language of a workflow step's `when:` annotation (docs/refonte-1.0-plan.md, phase 3).
 *
 *   when:size>=standard
 *   when:touches=auth|payment|secrets
 *   when:"type=new || size=major"            (quote it to put spaces in)
 *
 * A condition is `fact op value`; conditions are joined by `&&` (binds tighter) and `||`. No parentheses, no
 * variables, no calls — and NO eval: the text is tokenised by hand, so any input, however broken, can only come
 * out as a boolean (plus warnings), never run. `|` separates alternatives inside a value.
 *
 * Facts (what is known about the task being worked on):
 *   size     quick < standard < major          — the Router's classification (a task line's `~level`)
 *   type     new | feature | bugfix | refactor | docs
 *   touches  a list: auth, payment, secrets, db, api, ui…   (free words)
 *   target   none | local | vps | platform     — where the result is delivered
 *   rigor    prototype < product < critical
 *   mode     manual | semi | autopilot | yolo
 * Ordered facts accept `>= <= > <`; every fact accepts `=` and `!=`. For a list, `=` means "contains any of"
 * and `!=` means "contains none of". An unknown fact makes its condition false and adds a warning.
 */

const MAX_LENGTH = 500;
const MAX_CONDITIONS = 20;

const FACTS = {
  size: { kind: 'ordered', values: ['quick', 'standard', 'major'] },
  type: { kind: 'enum', values: ['new', 'feature', 'bugfix', 'refactor', 'docs'] },
  touches: { kind: 'list' },
  target: { kind: 'enum', values: ['none', 'local', 'vps', 'platform'] },
  rigor: { kind: 'ordered', values: ['prototype', 'product', 'critical'] },
  mode: { kind: 'enum', values: ['manual', 'semi', 'autopilot', 'yolo'] },
};
// Facts about the STEP a rule looks at — used only by policy rules' `on:` (lib/policy.js): the step's capability, its
// permission profile, its skill and its id. Free words, except the profile.
const STEP_FACTS = {
  cap: { kind: 'enum' },
  profile: { kind: 'enum', values: ['read', 'build', 'deliver'] },
  skill: { kind: 'enum' },
  step: { kind: 'enum' },
};
// What is assumed when nothing says otherwise: an ordinary feature, nothing delivered, nothing sensitive.
const DEFAULT_FACTS = { size: 'standard', type: 'feature', touches: [], target: 'none', rigor: 'product', mode: 'semi' };
// The autonomy names of the redesign, mapped on the mode ids the config uses.
const MODE_ALIASES = { guided: 'manual', assisted: 'semi', autonomous: 'autopilot' };

const OPS = ['>=', '<=', '!=', '=', '>', '<'];
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const COND_RE = /^([a-z][a-z0-9_-]*)\s*(>=|<=|!=|=|>|<)\s*(.+)$/;
const VALUE_RE = /^[a-z0-9_.@/+-]+$/;

// Text → { ok:true, ast, warnings } | { ok:false, error }. ast = OR of ANDs of { fact, op, values }.
function parse(source, schema = FACTS) {
  if (typeof source !== 'string') return { ok: false, error: 'a condition must be text' };
  const text = source.trim();
  if (!text) return { ok: false, error: 'empty condition' };
  if (text.length > MAX_LENGTH) return { ok: false, error: `condition longer than ${MAX_LENGTH} characters` };
  const warnings = [];
  const ast = [];
  let count = 0;
  for (const orPart of text.split('||')) {
    const ands = [];
    for (const raw of orPart.split('&&')) {
      const part = raw.trim();
      if (!part) return { ok: false, error: 'a condition is missing around && or ||' };
      if (++count > MAX_CONDITIONS) return { ok: false, error: `more than ${MAX_CONDITIONS} conditions` };
      const m = part.toLowerCase().match(COND_RE);
      if (!m) return { ok: false, error: `cannot read "${part.slice(0, 60)}" — expected: fact op value (ops: ${OPS.join(' ')})` };
      const [, fact, op, rawValue] = m;
      const values = rawValue.split('|').map((v) => v.trim());
      if (values.some((v) => !VALUE_RE.test(v))) return { ok: false, error: `bad value in "${part.slice(0, 60)}"` };
      const def = own(schema, fact) ? schema[fact] : null;
      if (!def) warnings.push(`unknown fact "${fact}" (known: ${Object.keys(schema).join(', ')}) — that condition is false`);
      else {
        if (['>=', '<=', '>', '<'].includes(op)) {
          if (def.kind !== 'ordered') return { ok: false, error: `"${op}" only works on ${Object.keys(schema).filter((k) => schema[k].kind === 'ordered').join(' and ') || 'ordered facts'}, not on ${fact}` };
          if (values.length !== 1) return { ok: false, error: `"${op}" takes one value, not alternatives ("${part.slice(0, 60)}")` };
        }
        if (def.values) for (const v of values) if (!def.values.includes(v)) warnings.push(`"${v}" is not a known ${fact} (${def.values.join(' | ')})`);
      }
      ands.push({ fact, op, values });
    }
    ast.push(ands);
  }
  return { ok: true, ast, warnings };
}

const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : String(v).split(/[|,]/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

// One condition against the facts → { value, warning? }
function check(cond, facts, schema = FACTS) {
  const def = own(schema, cond.fact) ? schema[cond.fact] : null;
  if (!def) return { value: false };
  const actual = facts ? facts[cond.fact] : undefined;
  if (actual === undefined || actual === null) return { value: false, warning: `fact "${cond.fact}" is not known — "${cond.fact}${cond.op}${cond.values.join('|')}" is false` };
  if (def.kind === 'list') {
    const has = asList(actual).some((x) => cond.values.includes(x));
    return { value: cond.op === '=' ? has : !has };
  }
  const a = String(actual).toLowerCase();
  if (cond.op === '=') return { value: cond.values.includes(a) };
  if (cond.op === '!=') return { value: !cond.values.includes(a) };
  const ia = def.values.indexOf(a), ib = def.values.indexOf(cond.values[0]);
  if (ia < 0 || ib < 0) return { value: false, warning: `cannot order "${a}" against "${cond.values[0]}" on ${cond.fact}` };
  return { value: cond.op === '>=' ? ia >= ib : cond.op === '<=' ? ia <= ib : cond.op === '>' ? ia > ib : ia < ib };
}

// Condition text (or a parsed result) + facts → { value, warnings, errors, used } — never throws.
// `used` lists the facts the condition looks at with their current values, to explain a skip.
function evaluate(source, facts, schema = FACTS) {
  let p;
  try { p = typeof source === 'string' ? parse(source, schema) : source; } catch (e) { p = { ok: false, error: String(e && e.message || e) }; }
  if (!p || !p.ok) return { value: false, warnings: [], errors: [p && p.error ? p.error : 'invalid condition'], used: [] };
  const warnings = [...p.warnings];
  const used = [];
  let value = false;
  for (const ands of p.ast) {
    let all = true;
    for (const cond of ands) {
      const r = check(cond, facts, schema);
      if (r.warning && !warnings.includes(r.warning)) warnings.push(r.warning);
      if (own(schema, cond.fact) && !used.some((u) => u.fact === cond.fact)) used.push({ fact: cond.fact, value: facts ? facts[cond.fact] : undefined });
      if (!r.value) all = false;
    }
    if (all) value = true;
  }
  return { value, warnings, errors: [], used };
}

// "touches=auth|payment" style text for a fact, in a skip reason.
const describeFact = (u) => `${u.fact} ${Array.isArray(u.value) ? (u.value.length ? u.value.join('|') : 'none') : (u.value == null ? 'unknown' : u.value)}`;

// Whatever a caller knows (an object, or the `k=v,k=v` text of the CLI) → the facts the engine reasons on:
// lowercased, defaults filled in, `touches` always a list. Unrecognised keys are reported, not kept.
function normalizeFacts(input, defaults = DEFAULT_FACTS) {
  const src = typeof input === 'string' ? parseFactsArg(input) : (input && typeof input === 'object' ? input : {});
  const facts = { ...defaults, touches: asList(defaults.touches) };
  const unknown = [];
  for (const [k0, v] of Object.entries(src)) {
    const k = String(k0).toLowerCase();
    if (!own(FACTS, k)) { unknown.push(k0); continue; }
    if (v === undefined || v === null || v === '') continue;
    if (k === 'touches') facts.touches = asList(v);
    else {
      let s = String(v).trim().toLowerCase();
      if (k === 'mode' && own(MODE_ALIASES, s)) s = MODE_ALIASES[s];
      facts[k] = s;
    }
  }
  return { facts, unknown };
}

// "size=quick,type=bugfix,touches=auth|payment" → { size, type, touches }. A segment with no `=` continues the
// previous value, so `touches=auth,payment` reads as a list.
function parseFactsArg(text) {
  const out = {};
  let last = null;
  for (const seg of String(text || '').split(',')) {
    const s = seg.trim();
    if (!s) continue;
    const i = s.indexOf('=');
    if (i > 0) { last = s.slice(0, i).trim().toLowerCase(); out[last] = s.slice(i + 1).trim(); }
    else if (last) out[last] = `${out[last]}|${s}`;
  }
  return out;
}

module.exports = { FACTS, STEP_FACTS, DEFAULT_FACTS, MODE_ALIASES, OPS, MAX_LENGTH, parse, evaluate, normalizeFacts, parseFactsArg, describeFact };
