'use strict';
/*
 * Policy, machine-checked (D87). `.spectoflow/policy.md` has always been prose for the agent; it can now also carry a
 * fenced ```policy block that the ENGINE enforces — in every mode, yolo included (mode = routine friction, policy =
 * approvals that are not negotiable). A file with no such block behaves exactly as before.
 *
 *   ```policy
 *   # one rule per line:  - <kind> key:value …      (quote a value with spaces: reason:"a b")
 *   - gate    on:profile=deliver when:target=vps|platform   reason:"Delivering to a remote environment"
 *   - require on:cap=security when:touches=auth|payment|secrets reason:"Sensitive area"
 *   - signoff on:cap=quality when:rigor=critical reason:"A human signs the review off"
 *   - forbid  path:".github/workflows/**",".env*" reason:"People change these, agents do not"
 *   - limit   files:40
 *   ```
 *
 *   gate     ask for explicit approval before the matching step starts, whatever the autonomy mode
 *   require  the matching step cannot be skipped by its `when:`, and a step switched off in workflow.md runs anyway
 *            (a policy only ever adds checks); when no step matches at all the run is refused
 *   signoff  after the matching step finishes, the user signs its result off before it counts as done
 *   forbid   an agent run may not write these paths — detected after the run, in the folder it ran in (worktree
 *            or project); the step fails, and an isolated branch that touches them is never merged or pushed
 *   limit    files:<n> — a single run may change at most n files
 *
 * `on:` picks steps by what the step is (cap, profile, skill, step — the same condition language as workflow.md's
 * `when:`); `when:` picks tasks by what is known about them (size, type, touches, target, rigor, mode). Both optional.
 * A rule that cannot be read is an ERROR with its line number and the run is refused: a typo must never quietly weaken
 * a policy. `.spectoflow/policy.md` itself is always forbidden for agent writes (built in): an agent must not be able
 * to relax the rules that bind it.
 */
const fs = require('fs');
const path = require('path');
const expr = require('./flow/expr');

const KINDS = ['gate', 'require', 'signoff', 'forbid', 'limit'];
const POLICY_FILE = path.join('.spectoflow', 'policy.md');
const MAX_RULES = 200;
const MAX_FILES_LIMIT = 100000;

// Built in, not in any file: the policy cannot be edited by the agent it constrains.
const BUILTIN = [{ id: 'builtin-policy-file', kind: 'forbid', line: 0, builtin: true, on: null, when: null, paths: ['.spectoflow/policy.md'], reason: 'the policy is changed by people, never by the agent it binds' }];

// ---- reading the file ------------------------------------------------------------------------------------------

// The rule lines inside every ```policy fence → [{ n (1-based line in the file), text }].
function extractBlocks(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inside = false;
  lines.forEach((l, i) => {
    if (!inside) { if (/^\s*```\s*policy\s*$/i.test(l)) inside = true; return; }
    if (/^\s*```\s*$/.test(l)) { inside = false; return; }
    out.push({ n: i + 1, text: l });
  });
  return out;
}

// `kind key:value key:"quoted value" …` → { kind, args:{key:value}, bare:[words with no key] }
function tokenize(body) {
  const args = {}, bare = [];
  let i = 0;
  const s = body.trim();
  const n = s.length;
  let kind = '';
  while (i < n && !/\s/.test(s[i])) kind += s[i++];
  while (i < n) {
    while (i < n && /\s/.test(s[i])) i++;
    if (i >= n) break;
    let j = i;
    while (j < n && !/[\s:]/.test(s[j])) j++;
    const key = s.slice(i, j);
    if (s[j] !== ':') { bare.push(key); i = j; continue; }
    j++;
    let value;
    if (s[j] === '"') {
      const end = s.indexOf('"', j + 1);
      value = end < 0 ? s.slice(j + 1) : s.slice(j + 1, end);
      j = end < 0 ? n : end + 1;
      // a quoted list: path:".env*",".github/**"  (the quotes of the next items are part of the same value)
      while (s[j] === ',' && s[j + 1] === '"') {
        const e2 = s.indexOf('"', j + 2);
        value += ',' + (e2 < 0 ? s.slice(j + 2) : s.slice(j + 2, e2));
        j = e2 < 0 ? n : e2 + 1;
      }
    } else {
      let k = j;
      while (k < n && !/\s/.test(s[k])) k++;
      value = s.slice(j, k);
      j = k;
    }
    if (!(key in args)) args[key] = value;
    i = j;
  }
  return { kind, args, bare };
}

const cut = (s, n) => { const t = String(s == null ? '' : s).trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

function validGlob(g) {
  if (!g || g.length > 200 || /[\0\n\r]/.test(g)) return 'is empty, too long or has control characters';
  if (g.split('/').includes('..')) return 'must not contain ".."';
  if (/^[a-zA-Z]:|^\\\\/.test(g)) return 'must be relative to the project';
  return null;
}

// Policy text → { rules, errors:[{line,message}], warnings:[{line,message}] }. Rules keep their file order.
function parse(text) {
  const rules = [], errors = [], warnings = [];
  for (const { n, text: raw } of extractBlocks(text)) {
    const t = raw.trim();
    if (!t || t.startsWith('#')) continue;
    const err = (message) => errors.push({ line: n, message });
    const m = t.match(/^[-*]\s+(.*)$/);
    if (!m) { err(`a rule starts with "- " (got "${cut(t, 50)}")`); continue; }
    const { kind, args, bare } = tokenize(m[1]);
    if (!KINDS.includes(kind)) { err(`unknown rule "${cut(kind, 30)}" (known: ${KINDS.join(', ')})`); continue; }
    if (rules.length >= MAX_RULES) { err(`more than ${MAX_RULES} rules`); break; }
    const known = ['on', 'when', 'reason', 'id', ...(kind === 'forbid' ? ['path'] : []), ...(kind === 'limit' ? ['files'] : [])];
    const stray = Object.keys(args).filter((k) => !known.includes(k));
    if (stray.length) { err(`${kind}: unknown key "${stray[0]}" (known: ${known.join(', ')})`); continue; }
    if (bare.length) { err(`${kind}: cannot read "${cut(bare[0], 40)}" — write key:value (quote a value with spaces)`); continue; }
    const rule = { id: cut(args.id, 40) || `${kind}-${n}`, kind, line: n, on: null, when: null, reason: cut(args.reason, 300) || null, paths: [], max: null };
    let bad = false;
    for (const key of ['on', 'when']) {
      if (args[key] === undefined) continue;
      const p = expr.parse(args[key], key === 'on' ? expr.STEP_FACTS : expr.FACTS);
      if (!p.ok) { err(`${kind} ${key}: ${p.error}`); bad = true; continue; }
      if (p.warnings.length) { err(`${kind} ${key}: ${p.warnings[0]}`); bad = true; continue; } // an unknown fact makes the rule silently false: refuse it
      rule[key] = args[key];
    }
    if (bad) continue;
    if (kind === 'forbid') {
      const globs = String(args.path || '').split(',').map((g) => g.trim()).filter(Boolean);
      if (!globs.length) { err('forbid needs path:<glob>[,<glob>…]'); continue; }
      const why = globs.map((g) => [g, validGlob(g)]).find(([, v]) => v);
      if (why) { err(`forbid path "${cut(why[0], 40)}" ${why[1]}`); continue; }
      rule.paths = globs;
    }
    if (kind === 'limit') {
      const nfiles = Number(args.files);
      if (!Number.isInteger(nfiles) || nfiles < 1 || nfiles > MAX_FILES_LIMIT) { err(`limit needs files:<whole number from 1 to ${MAX_FILES_LIMIT}>`); continue; }
      rule.max = nfiles;
    }
    if ((kind === 'require' || kind === 'signoff') && !rule.on) { err(`${kind} needs on:<which step> (for example on:cap=security)`); continue; }
    rules.push(rule);
  }
  return { rules, errors, warnings };
}

// → { exists, file, rules, errors, warnings } for a project. Never throws: a missing or unreadable file is "no rules".
function load(root) {
  const file = path.join(root, POLICY_FILE);
  let text = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { exists: false, file, rules: [], errors: [], warnings: [] }; }
  return { exists: true, file, ...parse(text) };
}

// The problems of a loaded policy as the one message that refuses a run (null = fine).
function problemsText(p) {
  return p && p.errors && p.errors.length
    ? `.spectoflow/policy.md has problems — fix them first, a policy that cannot be read is never ignored:\n${p.errors.map((e) => `  line ${e.line}: ${e.message}`).join('\n')}`
    : null;
}

// ---- matching rules to a step and to a task ----------------------------------------------------------------------------

const stepFactsOf = (n) => ({ cap: n.cap || '', profile: n.profile || 'build', skill: n.skill || '', step: n.id || '' });

const holds = (src, facts, schema) => (src ? expr.evaluate(src, facts, schema).value : true);
// Does the rule's task condition hold for these task facts?
const whenHolds = (rule, facts) => holds(rule.when, facts, expr.FACTS);
// Does the rule's step selector pick this step?
const onStep = (rule, node) => holds(rule.on, stepFactsOf(node), expr.STEP_FACTS);

// What the rules say about one step under these task facts → { gate:[reason], require:[reason], signoff:[reason] }.
function forNode(rules, node, facts) {
  const out = { gate: [], require: [], signoff: [] };
  for (const r of rules || []) {
    if (!out[r.kind] || !whenHolds(r, facts) || !onStep(r, node)) continue;
    out[r.kind].push(r.reason || `policy rule at line ${r.line} of policy.md`);
  }
  return out;
}

// A delivery started outside the flow (`spectoflow deliver`): which `gate` rules ask for approval before delivering to `env`
// (ssh = target vps, a platform = platform, anything else = local). Matched as the workflow's Deliver step would be: profile deliver.
// → reasons[] (empty = nothing to ask).
function deliverGate(root, env, cfg) {
  const pol = load(root);
  if (pol.errors.length || !pol.rules.length) return [];
  let node = { cap: '', profile: 'deliver', skill: 'deploy', id: 'deliver' };
  try { const hit = require('./store').readWorkflowGraph(root).nodes.find((n) => n.profile === 'deliver' || n.skill === 'deploy' || n.id === 'deliver'); if (hit) node = { ...hit, profile: 'deliver' }; } catch { /* the default step */ }
  const c = cfg || require('./store').readConfig(root);
  const facts = expr.normalizeFacts({ mode: c.mode, rigor: c.rigor, target: env ? require('./environments').targetOf(env) : 'local' }).facts;
  return forNode(pol.rules, node, facts).gate;
}

// `require` rules whose task condition holds but that pick no step at all → [{ rule, message }]
function unmet(rules, nodes, facts) {
  const out = [];
  for (const r of rules || []) {
    if (r.kind !== 'require' || !whenHolds(r, facts)) continue;
    if (!nodes.some((n) => onStep(r, n))) out.push({ rule: r, message: `policy requires a step matching "${r.on}" (policy.md line ${r.line}${r.reason ? ': ' + r.reason : ''}) but workflow.md has none` });
  }
  return out;
}

// ---- paths -------------------------------------------------------------------------------------------------------------

// A gitignore-like glob → RegExp, case-insensitive (a case-insensitive file system must not be a way round it).
//   `*` one path segment's characters · `**` any depth · `?` one character · a leading `/` anchors at the project
//   root · no `/` at all means "at any depth" (`.env*` matches `config/.env.local`) · a trailing `/` means everything inside.
function globToRegExp(glob) {
  let g = String(glob).trim().replace(/\\/g, '/');
  const anchored = g.startsWith('/');
  g = g.replace(/^\/+/, '');
  const dirOnly = g.endsWith('/');
  g = g.replace(/\/+$/, '');
  const anywhere = !anchored && !g.includes('/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const head = anywhere ? '(?:^|.*/)' : '^';
  return new RegExp(`${head}${re}${dirOnly ? '/.*' : '(?:/.*)?'}$`, 'i');
}
const globCache = new Map();
function matcher(globs) {
  const key = globs.join('\n');
  if (!globCache.has(key)) { if (globCache.size > 200) globCache.clear(); globCache.set(key, globs.map(globToRegExp)); }
  const res = globCache.get(key);
  return (p) => res.some((r) => r.test(p));
}
const normalizePath = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
// `projectRel`: the project's folder relative to the walked root ('' when they are the same) — a pattern is read relative to
// the project, and a path may be given relative to the repository, so both readings are tried.
function matchPath(p, globs, projectRel = '') {
  const m = matcher(globs);
  const path1 = normalizePath(p);
  if (m(path1)) return true;
  const rel = normalizePath(projectRel).replace(/\/+$/, '');
  return !!rel && path1.startsWith(rel + '/') && m(path1.slice(rel.length + 1));
}

// ---- after a run: what it changed against what the rules say -------------------------------------------------------------

// The forbid and limit rules that apply under these facts (the built-in ones always) → { forbid:[rule], limit:[rule] }.
function guardRules(rules, facts) {
  const all = [...BUILTIN, ...(rules || [])].filter((r) => (r.kind === 'forbid' || r.kind === 'limit') && (r.builtin || whenHolds(r, facts)));
  return { forbid: all.filter((r) => r.kind === 'forbid'), limit: all.filter((r) => r.kind === 'limit') };
}

// changed: paths a run wrote (relative to the walked root). → [{ code, path?, rule, message }]
function violations(rules, facts, changed, { projectRel = '', filesChanged } = {}) {
  const g = guardRules(rules, facts);
  const out = [];
  for (const r of g.forbid) {
    const hit = (changed || []).filter((p) => matchPath(p, r.paths, projectRel));
    for (const p of hit.slice(0, 20)) out.push({ code: 'forbidden-path', path: p, rule: r.id, message: `${p} is forbidden for agent writes${r.reason ? ` — ${r.reason}` : ''}${r.builtin ? '' : ` (policy.md line ${r.line})`}` });
    if (hit.length > 20) out.push({ code: 'forbidden-path', path: null, rule: r.id, message: `…and ${hit.length - 20} more forbidden path(s)` });
  }
  const count = typeof filesChanged === 'number' ? filesChanged : (changed || []).length;
  for (const r of g.limit) {
    if (count > r.max) out.push({ code: 'too-many-files', path: null, rule: r.id, message: `the run changed ${count} files, the policy allows ${r.max}${r.reason ? ` — ${r.reason}` : ''} (policy.md line ${r.line})` });
  }
  return out;
}
// What an agent is told so it does not try (the guard enforces it either way) → a short paragraph, or ''.
function promptNote(rules, facts) {
  const g = guardRules(rules, facts);
  if (!g.forbid.some((r) => !r.builtin) && !g.limit.length) return ''; // nothing of the project's own: the built-in protection is enforced without a word
  const paths = [...new Set(g.forbid.flatMap((r) => r.paths))];
  const parts = [];
  if (paths.length) parts.push(`do not write ${paths.slice(0, 12).join(', ')}`);
  if (g.limit.length) parts.push(`change at most ${Math.min(...g.limit.map((r) => r.max))} files`);
  return parts.length ? `Policy (enforced by spectoflow, not negotiable): ${parts.join('; ')}. A run that breaks it fails and its change is not accepted.` : '';
}
const summarize = (vs) => `policy: ${vs.slice(0, 3).map((v) => v.message).join('; ')}${vs.length > 3 ? ` (+${vs.length - 3} more)` : ''}`;

module.exports = {
  KINDS, POLICY_FILE, BUILTIN, MAX_RULES,
  parse, load, problemsText, extractBlocks, tokenize,
  stepFactsOf, whenHolds, onStep, forNode, unmet, deliverGate,
  globToRegExp, matchPath, guardRules, violations, summarize, promptNote,
};
