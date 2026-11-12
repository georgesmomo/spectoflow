'use strict';
/*
 * Reads `.spectoflow/workflow.md` as a graph (docs/refonte-1.0-plan.md, phase 3). The file keeps its one-line
 * steps; the `{…}` annotation gains optional keys, so every workflow written before still reads — and runs — as
 * the same straight line.
 *
 *   - [x] Review {cap:quality skill:code-review needs:"Unit tests" on-reject:Develop max:3 required}
 *
 *   cap:<id> skill:<slug> policy      (as before — `policy` is the same as `gate:policy`)
 *   id:<slug>        stable id; default: the step name in lowercase with dashes ("Unit tests" → unit-tests)
 *   needs:A,B        what must be done first, by name or id (default: the previous step — a straight line).
 *                    A dependency that gets skipped or is disabled is looked through, never waited on.
 *   when:<expr>      only when the task facts match (lib/flow/expr.js) — "adaptive": otherwise skipped, announced
 *   required         the adaptive mode may never skip this step (a `when` cannot switch it off)
 *   gate:user|policy approval before the step starts: `user` = the user validates (not asked in yolo),
 *                    `policy` = a non-negotiable gate (every mode)
 *   check:test|health|artifact   verified by code, not by the agent's word (lib/flow/checks.js)
 *   on-reject:<step> max:<n>     a negative verdict (or a failed check) sends the work back to <step>, at most n
 *                    times (default 3), then the step is blocked
 *   profile:read|build|deliver   the permission profile the step runs under (used from phase 4)
 *
 * A value with spaces is quoted: needs:"Unit tests,Review". One step per line; the checkbox is enabled/disabled.
 */
const expr = require('./expr');

const STEP_RE = /^\s*- \[( |x|X)\]\s+(.*?)\s*$/;
const KEYS = ['cap', 'skill', 'policy', 'id', 'needs', 'when', 'required', 'gate', 'check', 'on-reject', 'max', 'profile'];
const GATES = ['user', 'policy'];
const CHECKS = ['test', 'health', 'artifact'];
const PROFILES = ['read', 'build', 'deliver'];
const DEFAULT_MAX = 3;

// "Unit tests" → "unit-tests"; accents dropped, anything else → "-".
const slug = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// The text inside `{…}` → { key: value|true } (+ the keys it did not know). `key:"quoted value"` keeps its spaces.
function annotation(text) {
  const out = {}, unknown = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i++;
    if (i >= n) break;
    let j = i;
    while (j < n && !/[\s:]/.test(text[j])) j++;
    const key = text.slice(i, j);
    let value = true;
    if (text[j] === ':') {
      j++;
      if (text[j] === '"') {
        const end = text.indexOf('"', j + 1);
        value = end < 0 ? text.slice(j + 1) : text.slice(j + 1, end);
        j = end < 0 ? n : end + 1;
      } else {
        let k = j;
        while (k < n && !/\s/.test(text[k])) k++;
        value = text.slice(j, k);
        j = k;
      }
    }
    i = j;
    if (!key) continue;
    if (KEYS.includes(key)) { if (!(key in out)) out[key] = value; } else unknown.push(key);
  }
  return { ann: out, unknown };
}

const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

// → { nodes, errors:[{line,step,message}], warnings:[{line,step,message}] }
// A node: { id, name, enabled, optional, cap, skill, policy, gate, required, check, when, onReject, max, profile,
//           needs (resolved ids, null = the previous step), needsRaw, onRejectRaw, line }
function parseWorkflow(text) {
  const nodes = [], errors = [], warnings = [];
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const err = (n, message) => errors.push({ line: n.line, step: n.name, message });
  const warn = (n, message) => warnings.push({ line: n.line, step: n.name, message });
  lines.forEach((l, idx) => {
    const m = l.match(STEP_RE);
    if (!m) return;
    let rest = m[2], ann = {}, unknown = [];
    const a = rest.match(/\{([^}]*)\}\s*$/);
    if (a) { rest = rest.slice(0, a.index).trim(); ({ ann, unknown } = annotation(a[1])); }
    const optional = /\(optional\)/i.test(rest);
    const name = rest.replace(/\s*\(optional\)\s*$/i, '').trim();
    const str = (k) => (typeof ann[k] === 'string' && ann[k] ? ann[k] : null);
    const declared = str('id');
    const node = {
      id: slug(declared || name) || `step-${idx + 1}`, name, enabled: m[1].toLowerCase() === 'x', optional,
      cap: (a && str('cap')) || null, skill: (a && str('skill')) || null,
      policy: ann.policy === true || ann.policy === 'true', gate: null, required: ann.required === true || ann.required === 'true', check: null, when: null,
      onReject: null, onRejectRaw: null, max: DEFAULT_MAX, profile: null,
      needs: null, needsRaw: null, line: idx + 1,
    };
    for (const k of unknown) warn(node, `unknown annotation "${k}" (known: ${KEYS.join(', ')})`);
    if (ann.gate !== undefined) {
      if (GATES.includes(ann.gate)) node.gate = ann.gate; else err(node, `gate must be ${GATES.join(' or ')}, not "${ann.gate === true ? '' : ann.gate}"`);
    }
    if (node.gate === 'policy') node.policy = true; else if (!node.gate && node.policy) node.gate = 'policy';
    if (ann.check !== undefined) {
      if (CHECKS.includes(ann.check)) node.check = ann.check; else err(node, `check must be ${CHECKS.join(', ')}, not "${ann.check === true ? '' : ann.check}"`);
    }
    if (ann.profile !== undefined) {
      if (PROFILES.includes(ann.profile)) node.profile = ann.profile; else err(node, `profile must be ${PROFILES.join(', ')}, not "${ann.profile === true ? '' : ann.profile}"`);
    }
    if (ann.max !== undefined) {
      const n = typeof ann.max === 'string' ? Number(ann.max) : NaN;
      if (Number.isInteger(n) && n >= 1 && n <= 20) node.max = n; else err(node, `max must be a whole number from 1 to 20, not "${ann.max === true ? '' : ann.max}"`);
    }
    if (ann.when !== undefined) {
      const w = typeof ann.when === 'string' ? ann.when : '';
      const p = expr.parse(w);
      if (!p.ok) err(node, `when: ${p.error}`);
      else { node.when = w; p.warnings.forEach((x) => warn(node, `when: ${x}`)); }
    }
    if (ann.needs !== undefined) {
      node.needsRaw = list(ann.needs);
      if (!node.needsRaw.length) err(node, 'needs lists no step');
    }
    if (ann['on-reject'] !== undefined) {
      node.onRejectRaw = typeof ann['on-reject'] === 'string' ? ann['on-reject'].trim() : '';
      if (!node.onRejectRaw) err(node, 'on-reject names no step');
    }
    nodes.push(node);
  });

  // Ids must be unique (two steps with the same name need an explicit `id:`).
  const seen = new Map();
  for (const n of nodes) {
    if (seen.has(n.id)) err(n, `duplicate step id "${n.id}" (also line ${seen.get(n.id)}) — give one an id:`); else seen.set(n.id, n.line);
  }
  if (errors.some((e) => e.message.startsWith('duplicate step id'))) return { nodes, errors, warnings }; // references would be ambiguous
  // References by id, by name, or by the slug of either.
  const byRef = new Map();
  for (const n of nodes) { byRef.set(n.id, n.id); byRef.set(slug(n.name), n.id); byRef.set(n.name.toLowerCase(), n.id); }
  const resolve = (ref) => byRef.get(String(ref).toLowerCase()) || byRef.get(slug(ref)) || null;
  for (const n of nodes) {
    if (n.needsRaw) {
      n.needs = [];
      for (const ref of n.needsRaw) {
        const id = resolve(ref);
        if (!id) err(n, `needs "${ref}": no such step`);
        else if (id === n.id) err(n, 'a step cannot need itself');
        else if (!n.needs.includes(id)) n.needs.push(id);
      }
    }
    if (n.onRejectRaw) {
      const id = resolve(n.onRejectRaw);
      if (!id) err(n, `on-reject "${n.onRejectRaw}": no such step`);
      else n.onReject = id;
    }
  }

  // The graph the file describes: explicit needs, or the previous step. A cycle is only ever an error here — a loop
  // back is declared with on-reject, which is not an edge of this graph.
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const deps = (n) => (n.needs ? n.needs : (index.get(n.id) > 0 ? [nodes[index.get(n.id) - 1].id] : []));
  const state = new Map();  // id → 1 visiting, 2 done
  const cyc = [];
  const visit = (id, stack) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) { cyc.push([...stack.slice(stack.indexOf(id)), id]); return; }
    state.set(id, 1);
    const n = nodes[index.get(id)];
    for (const d of deps(n)) if (index.has(d)) visit(d, [...stack, id]);
    state.set(id, 2);
  };
  for (const n of nodes) visit(n.id, []);
  const reported = new Set();
  for (const c of cyc) {
    const key = [...c].sort().join('>');
    if (reported.has(key)) continue;
    reported.add(key);
    err(nodes[index.get(c[0])], `dependency cycle: ${c.join(' → ')} — use on-reject for a loop back`);
  }
  if (!cyc.length) {
    const ancestors = (id, acc = new Set()) => { for (const d of deps(nodes[index.get(id)])) if (index.has(d) && !acc.has(d)) { acc.add(d); ancestors(d, acc); } return acc; };
    for (const n of nodes) {
      if (!n.onReject) continue;
      if (n.onReject === n.id) continue; // retry itself
      if (!ancestors(n.id).has(n.onReject)) err(n, `on-reject "${n.onRejectRaw}" must be a step this one depends on (earlier in the flow)`);
    }
  }
  return { nodes, errors, warnings };
}

// A level per step for drawing the graph: 0 for a step with nothing before it, else one more than its deepest dependency
// (explicit `needs`, or the previous step). Disabled steps keep the place they would have.
function layout(nodes) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const level = {};
  const of = (id, stack) => {
    if (level[id] !== undefined) return level[id];
    if (stack.includes(id)) return 0; // a cycle is reported by parseWorkflow; draw it flat
    const n = nodes[index.get(id)];
    const deps = (n.needs ? n.needs : (index.get(id) > 0 ? [nodes[index.get(id) - 1].id] : [])).filter((d) => index.has(d));
    level[id] = deps.length ? 1 + Math.max(...deps.map((d) => of(d, [...stack, id]))) : 0;
    return level[id];
  };
  nodes.forEach((n) => of(n.id, []));
  return level;
}

const formatIssue = (e) => `line ${e.line}${e.step ? ` (${e.step})` : ''}: ${e.message}`;

module.exports = { parseWorkflow, annotation, slug, layout, formatIssue, STEP_RE, KEYS, GATES, CHECKS, PROFILES, DEFAULT_MAX };
