'use strict';
/*
 * The workflow engine — a pure state machine over the graph lib/flow/parse.js reads (docs/refonte-1.0-plan.md,
 * phase 3). No file, no process, no clock of its own that matters: every function takes a state and returns
 * `{ state, events }` (a new state; the caller persists it — lib/flow/runs.js — and logs the events). The agent
 * (`spectoflow next` / `done`), the dashboard's orchestrator and, later, the server all drive the very same
 * machine, so a flow behaves the same whoever runs it.
 *
 *   plan(nodes, facts, opts)   which steps run for THIS task: active / skipped (with the reason), what is
 *                              required, which gate applies, the effective dependencies
 *   create(nodes, opts)        a run state from a plan
 *   next(state)                the steps ready now (all their dependencies done) — independent ones may run in parallel
 *   begin / approve / complete / answer / replan / interrupt / abort / resume   the transitions
 *
 * Step states: pending · running · awaiting_approval · awaiting_answer · done · skipped · failed · blocked.
 * Run statuses: running · awaiting_approval · awaiting_answer · done · failed · blocked (all derived from the
 * steps) and cancelled · paused · interrupted (set by hand, sticky until `resume`). A run resumes only from
 * paused / failed / blocked / interrupted, and a done step is never run twice.
 *
 * Adaptive vs strict. By default a step with a `when` runs only when the facts match (a skipped step is
 * announced with its reason, never silent). `config.workflowStrict` — or rigor `critical` — ignores every `when`;
 * a disabled step stays disabled either way. A `required` step is never skipped by its `when`.
 *
 * Rigor presets (what `rigor` makes required, on top of the `required` the file declares):
 *   prototype  nothing extra
 *   product    tests and review: every `testing` and `quality` step that is not marked (optional)
 *   critical   + security, every other testing step, anything running write-e2e-tests, and a user gate before a
 *              `profile:deliver` step that has none
 * Gates by mode: `manual` asks before every step · `gate:policy` (and any security step) asks in every mode ·
 * `gate:user` asks in manual, semi and autopilot — never in yolo.
 *
 * Machine-checked policy (D87, lib/policy.js; the parsed rules are kept in the run state, so a policy file edited
 * mid-run cannot relax THIS run): a `gate` rule is a policy gate (every mode, yolo included); a `require` rule makes a
 * step mandatory — its `when` cannot skip it and a step switched off in workflow.md runs anyway; a `signoff` rule holds
 * the step in `awaiting_approval` (stage `signoff`) after it finished, until the user signs it off. A `require` rule that
 * picks no step at all is `unmet`: the run is refused (flow/index.js).
 */
const expr = require('./expr');
const askLib = require('../ask');
const policyLib = require('../policy');
const kindLib = require('./kind');

const DEFAULT_MAX = 3;
const RIGORS = ['prototype', 'product', 'critical'];
const MODES = ['manual', 'semi', 'autopilot', 'yolo'];
const RESUMABLE = ['paused', 'failed', 'blocked', 'interrupted'];
const TERMINAL = ['done', 'cancelled'];
const IN_FLIGHT = ['running', 'awaiting_approval', 'awaiting_answer'];

const clone = (o) => JSON.parse(JSON.stringify(o));
const now = () => new Date().toISOString();
const cut = (s, n) => { const t = String(s == null ? '' : s).trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ---- planning ------------------------------------------------------------------------------------------------------

function rigorRequires(node, rigor) {
  if (rigor === 'product') return (node.cap === 'testing' || node.cap === 'quality') && !node.optional;
  if (rigor === 'critical') return node.cap === 'testing' || node.cap === 'quality' || node.cap === 'security' || node.skill === 'write-e2e-tests';
  return false;
}

// The gate a step asks for under this mode and rigor, whether or not it has been approved yet.
function gateFor(node, { mode, rigor, policyGate = false }) {
  let gate = node.gate || (node.policy ? 'policy' : null);
  if (policyGate) gate = 'policy';
  if (!gate && node.cap === 'security') gate = 'policy';
  if (!gate && rigor === 'critical' && node.profile === 'deliver') gate = 'user';
  if (gate === 'policy') return 'policy';
  if (mode === 'manual') return 'user';
  if (gate === 'user') return mode === 'yolo' ? null : 'user';
  return null;
}

// nodes: parse nodes (or the specs a run state keeps). → { active, skipped, required, gates, deps, warnings }
function plan(nodes, rawFacts, opts = {}) {
  const mode = MODES.includes(opts.mode) ? opts.mode : 'semi';
  const rigor = RIGORS.includes(opts.rigor) ? opts.rigor : 'product';
  const strict = opts.strict === true || rigor === 'critical';
  const { facts } = expr.normalizeFacts({ ...(rawFacts || {}), mode, rigor });
  const byId = new Map(nodes.map((n, i) => [n.id, { n, i }]));
  const rules = Array.isArray(opts.policy) ? opts.policy : [];
  const out = { active: [], skipped: [], required: {}, gates: {}, deps: {}, warnings: [], facts, mode, rigor, strict, policy: { why: {}, forced: {}, signoff: {}, unmet: policyLib.unmet(rules, nodes, facts) } };
  const verdict = new Map(); // id → { active, skip }
  for (const n of nodes) {
    const hit = policyLib.forNode(rules, n, facts);
    out.policy.why[n.id] = hit;
    const forced = hit.require.length > 0;
    const must = !!n.required || rigorRequires(n, rigor) || forced;
    if (must) out.required[n.id] = true;
    let skip = null;
    if (!n.enabled && !forced) {
      skip = { code: 'disabled', reason: 'switched off in workflow.md' };
      // Off, but the facts meet its condition: the request calls for it (`next` says so — or switches it on, see lib/flow/index.js).
      if (n.when && expr.evaluate(n.when, facts).value) skip.wanted = true;
    }
    else if (!n.enabled) out.policy.forced[n.id] = true; // off in workflow.md, on by policy
    // A design step switched on after its place in this run had passed (D97d): it is not part of THIS run, whatever its facts say.
    if (!skip && n.enabled && n.skip && n.skip.code === 'enabled-late') skip = { code: 'enabled-late', reason: n.skip.reason };
    if (!skip && n.when && !strict) {
      const r = expr.evaluate(n.when, facts);
      r.warnings.forEach((w) => out.warnings.push(`${n.name}: ${w}`));
      if (!r.value && !must) skip = { code: 'when', reason: `condition not met: ${n.when}${r.used.length ? ` (${r.used.map(expr.describeFact).join(', ')})` : ''}` };
    }
    verdict.set(n.id, { active: !skip, skip });
    if (skip) out.skipped.push({ id: n.id, ...skip }); else out.active.push(n.id);
    out.gates[n.id] = gateFor(n, { mode, rigor, policyGate: hit.gate.length > 0 });
    if (hit.signoff.length) out.policy.signoff[n.id] = true;
  }
  // Effective dependencies: what a step waits for is looked THROUGH a skipped or disabled one, to what that one
  // would have waited for — a straight line with a gap stays a straight line.
  const rawDeps = (n) => (n.needs && n.needs.length ? n.needs.filter((d) => byId.has(d)) : (byId.get(n.id).i > 0 ? [nodes[byId.get(n.id).i - 1].id] : []));
  const expand = (id, seen) => {
    if (seen.has(id)) return [];
    seen.add(id);
    if (verdict.get(id).active) return [id];
    return rawDeps(byId.get(id).n).flatMap((d) => expand(d, seen));
  };
  for (const id of out.active) {
    out.deps[id] = [...new Set(rawDeps(byId.get(id).n).flatMap((d) => expand(d, new Set([id]))))];
  }
  // Keep only the direct edges: a dependency that another dependency already implies is dropped.
  const memo = new Map();
  const above = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, new Set()); // a cycle (reported by the parser) must not recurse forever
    const set = new Set();
    for (const d of out.deps[id] || []) { set.add(d); for (const x of above(d)) set.add(x); }
    memo.set(id, set);
    return set;
  };
  for (const id of out.active) out.deps[id] = out.deps[id].filter((d) => !out.deps[id].some((o) => o !== d && above(o).has(d)));
  return out;
}

// ---- state ------------------------------------------------------------------------------------------------------------

const specOf = (n) => ({
  id: n.id, name: n.name, enabled: n.enabled, optional: !!n.optional, cap: n.cap || null, skill: n.skill || null, policy: !!n.policy,
  gate: n.gate || null, required: !!n.required, check: n.check || null, when: n.when || null,
  onReject: n.onReject || null, max: n.max || DEFAULT_MAX, profile: n.profile || null,
  needs: n.needs ? [...n.needs] : null, line: n.line || null,
});

// A step of a run before it has done anything.
const blank = (n) => ({
  ...specOf(n), state: 'pending', skip: null, deps: [], gateEff: null, attempts: 0, loops: 0, approved: false,
  question: null, ask: null, answers: [], feedback: null, summary: null, artifacts: [], history: [], reason: null, startedAt: null, endedAt: null,
  session: null, runs: [], usage: null, policyWhy: null, signoffEff: false, forced: false, stage: null, signedOff: false,
});

function applyPlan(state, p, { keep }) {
  state.facts = p.facts; state.mode = p.mode; state.rigor = p.rigor; state.strict = p.strict;
  state.warnings = p.warnings;
  state.policy = { rules: (state.policy && state.policy.rules) || [], unmet: p.policy.unmet.map((u) => ({ rule: u.rule.id, message: u.message })) };
  const flips = [];
  const skippedBy = new Map(p.skipped.map((s) => [s.id, s]));
  for (const id of state.order) {
    const nd = state.nodes[id];
    nd.mustRun = !!p.required[id];
    nd.gateEff = p.gates[id];
    nd.policyWhy = p.policy.why[id] && (p.policy.why[id].gate.length || p.policy.why[id].require.length || p.policy.why[id].signoff.length) ? p.policy.why[id] : null;
    nd.signoffEff = !!p.policy.signoff[id];
    nd.forced = !!p.policy.forced[id];
    nd.deps = p.deps[id] || [];
    if (keep(nd)) continue;
    const sk = skippedBy.get(id);
    if (sk) { if (nd.state !== 'skipped') flips.push({ type: 'skipped', node: id, note: sk.reason }); nd.state = 'skipped'; nd.skip = { code: sk.code, reason: sk.reason, ...(sk.wanted ? { wanted: true } : {}) }; }
    else { if (nd.state === 'skipped') flips.push({ type: 'activated', node: id, note: 'the facts now call for it' }); nd.state = 'pending'; nd.skip = null; }
  }
  return flips;
}

// opts: { runId, driver, task, request, facts, mode, rigor, strict }
function create(nodes, opts = {}) {
  const p = plan(nodes, opts.facts, opts);
  const state = {
    v: 1, runId: opts.runId || null, driver: opts.driver || 'agent', task: opts.task || null, request: cut(opts.request, 2000),
    status: 'running', createdAt: now(), updatedAt: now(),
    order: nodes.map((n) => n.id), nodes: {}, warnings: [],
    policy: { rules: Array.isArray(opts.policy) ? opts.policy : [], unmet: [] },
  };
  for (const n of nodes) state.nodes[n.id] = blank(n);
  applyPlan(state, p, { keep: () => false });
  const events = [{ type: 'created', note: `${p.active.length} step(s) active, ${p.skipped.length} skipped`, facts: p.facts, mode: p.mode, rigor: p.rigor, strict: p.strict }];
  for (const s of p.skipped) events.push({ type: 'skipped', node: s.id, note: s.reason });
  settle(state);
  return { state, events };
}

// The run status, from its steps (cancelled / paused / interrupted are set by hand and stay).
function settle(state) {
  state.updatedAt = now();
  if (['cancelled', 'paused', 'interrupted'].includes(state.status)) return state;
  const act = state.order.map((id) => state.nodes[id]).filter((n) => n.state !== 'skipped');
  const has = (s) => act.some((n) => n.state === s);
  if (has('blocked')) state.status = 'blocked';
  else if (has('failed')) state.status = 'failed';
  else if (has('awaiting_answer')) state.status = 'awaiting_answer';
  else if (has('awaiting_approval')) state.status = 'awaiting_approval';
  else if (act.every((n) => n.state === 'done')) state.status = 'done';
  else state.status = 'running';
  return state;
}

const isActive = (n) => n.state !== 'skipped';
function ancestors(state, id, acc = new Set()) {
  for (const d of state.nodes[id].deps) if (!acc.has(d)) { acc.add(d); ancestors(state, d, acc); }
  return acc;
}

// ---- reading the state -------------------------------------------------------------------------------------------

// The gate a pending step asks for right now (null once approved, or when its mode asks nothing).
function gateOf(state, id) {
  const n = state.nodes[id];
  return n.approved ? null : n.gateEff || null;
}

// → { status, ready:[{ id, gate }], inFlight:[ids], done, stopped }
//   ready = pending steps whose dependencies are all done — none while the run is failed / blocked / paused…
function next(state) {
  const live = !['cancelled', 'paused', 'interrupted', 'failed', 'blocked', 'done'].includes(state.status);
  const ready = [];
  if (live) {
    for (const id of state.order) {
      const n = state.nodes[id];
      if (n.state !== 'pending') continue;
      if (n.deps.every((d) => state.nodes[d].state === 'done')) ready.push({ id, gate: gateOf(state, id) });
    }
  }
  return {
    status: state.status, ready,
    inFlight: state.order.filter((id) => IN_FLIGHT.includes(state.nodes[id].state)),
    done: state.status === 'done',
    stopped: ['cancelled', 'paused', 'interrupted', 'failed', 'blocked'].includes(state.status),
  };
}

// ---- transitions -----------------------------------------------------------------------------------------------

function bad(message) { throw new Error(message); }
function node(state, id, ...states) {
  const n = state.nodes[id];
  if (!n) bad(`no step "${id}" in this run`);
  if (states.length && !states.includes(n.state)) bad(`step "${n.name}" is ${n.state}, not ${states.join(' or ')}`);
  return n;
}
const ev = (type, n, extra) => ({ type, node: n.id, ...extra });

// pending → running, or awaiting_approval when a gate applies and was not approved. Throws when not ready.
function begin(state0, id) {
  const state = clone(state0);
  const n = node(state, id, 'pending');
  if (!['running', 'awaiting_approval', 'awaiting_answer'].includes(state.status)) bad(`the run is ${state.status}, no step can start`);
  if (!n.deps.every((d) => state.nodes[d].state === 'done')) bad(`step "${n.name}" waits for ${n.deps.filter((d) => state.nodes[d].state !== 'done').join(', ')}`);
  const gate = gateOf(state, id);
  const events = [];
  if (gate) {
    const why = gate === 'policy' && n.policyWhy && n.policyWhy.gate.length ? n.policyWhy.gate.join('; ') : null;
    n.state = 'awaiting_approval'; n.reason = gate === 'policy' ? `policy gate${why ? ': ' + cut(why, 300) : ''}` : 'waiting for your approval';
    events.push(ev('awaiting_approval', n, { gate, ...(why ? { note: cut(why, 300) } : {}) }));
  } else {
    n.state = 'running'; n.attempts++; n.startedAt = now(); n.endedAt = null; n.reason = null;
    events.push(ev('started', n, { attempt: n.attempts }));
  }
  settle(state);
  return { state, events, awaiting: !!gate };
}

// A decision on a gate: 'approve' → the step runs; 'cancel' / 'deny' → the run is cancelled.
function approve(state0, id, decision = 'approve', note) {
  const state = clone(state0);
  const n = node(state, id, 'awaiting_approval');
  const events = [];
  if (decision === 'approve' && n.stage === 'signoff') {
    n.signedOff = true; n.stage = null; n.state = 'done'; n.reason = null; n.endedAt = now(); n.feedback = null;
    events.push(ev('approved', n, { note: cut(note, 300), stage: 'signoff' }), ev('done', n, { note: n.summary || undefined, artifacts: n.artifacts && n.artifacts.length ? n.artifacts : undefined }));
  } else if (decision === 'approve') {
    n.approved = true; n.state = 'running'; n.attempts++; n.startedAt = now(); n.endedAt = null; n.reason = null;
    events.push(ev('approved', n, { note: cut(note, 300) }), ev('started', n, { attempt: n.attempts }));
  } else {
    const signoff = n.stage === 'signoff';
    n.stage = null; n.state = 'skipped'; n.skip = { code: 'declined', reason: signoff ? 'sign-off declined' : 'declined at the gate' }; n.endedAt = now();
    state.status = 'cancelled';
    events.push(ev('declined', n, { note: cut(note, 300) }));
  }
  settle(state);
  return { state, events };
}

// What a step reports → the next state. result: { ok?, rejected?, reason?, summary?, artifacts?, question?, check? }
//   ok:false           the step itself failed (the process exited badly): the step and the run are `failed`
//   question           the agent needs the user's answer first: `awaiting_answer`
//   rejected | a failed check   a negative verdict: back to on-reject (or retry the step), at most `max` times
function complete(state0, id, result = {}) {
  const state = clone(state0);
  const n = node(state, id, 'running');
  const events = [];
  const summary = cut(result.summary, 1500);
  const artifacts = (Array.isArray(result.artifacts) ? result.artifacts : []).map((a) => cut(a, 300)).filter(Boolean);
  n.endedAt = now();

  if (result.question) {
    // A structured question (lib/ask.js: options, recommended, multi…) or, failing that, plain words.
    const ask = askLib.normalizeAsk(result.ask) || askLib.plainAsk(cut(result.question, 600), `${id}-${(n.answers || []).length + 1}`);
    n.state = 'awaiting_answer'; n.question = cut(result.question, 2000); n.ask = ask; n.reason = 'waiting for your answer';
    if (summary) n.summary = summary;
    events.push(ev('awaiting_answer', n, { note: n.question }));
    settle(state);
    return { state, events };
  }
  if (result.budget && result.ok === false && !result.rejected) {
    // A budget (D87) stopped the step's agent, or would not let it start: not a failure of the step — the run waits, blocked, for a
    // person to raise the budget or accept the stop (`resume` tries the step again).
    n.state = 'blocked'; n.reason = cut(`budget-exceeded: ${result.budget.message || 'a budget was reached'}`, 500); n.budget = { scope: result.budget.scope || null, metric: result.budget.metric || null };
    if (summary) n.summary = summary;
    events.push(ev('blocked', n, { note: n.reason, code: 'budget-exceeded' }));
    settle(state);
    return { state, events };
  }
  if (result.ok === false && !result.rejected) {
    n.state = 'failed'; n.reason = cut(result.reason || 'the step failed', 500);
    if (summary) n.summary = summary;
    events.push(ev('failed', n, { note: n.reason }));
    settle(state);
    return { state, events };
  }
  const check = result.check && result.check.ok === false ? result.check : null;
  const rejected = !!result.rejected || !!check;
  if (!rejected && n.signoffEff && !n.signedOff) {
    // A policy `signoff` rule: the step finished, the user has not yet signed it off — it is not done until they do.
    const why = n.policyWhy && n.policyWhy.signoff.length ? n.policyWhy.signoff.join('; ') : null;
    n.summary = summary || n.summary; n.artifacts = artifacts; n.question = null; n.ask = null; n.feedback = null;
    n.state = 'awaiting_approval'; n.stage = 'signoff'; n.reason = `waiting for your sign-off${why ? ': ' + cut(why, 300) : ''}`;
    events.push(ev('awaiting_approval', n, { gate: 'policy', stage: 'signoff', ...(why ? { note: cut(why, 300) } : {}) }));
    settle(state);
    return { state, events };
  }
  if (!rejected) {
    n.state = 'done'; n.summary = summary || n.summary; n.artifacts = artifacts; n.reason = null; n.feedback = null; n.question = null; n.ask = null;
    events.push(ev('done', n, { note: n.summary || undefined, artifacts: artifacts.length ? artifacts : undefined, check: result.check ? { kind: result.check.kind, ok: true } : undefined }));
    settle(state);
    return { state, events };
  }

  // A negative verdict or a failed check.
  const why = cut(check ? `check failed${check.kind ? ` (${check.kind})` : ''}: ${check.reason || 'no detail'}` : (typeof result.rejected === 'string' ? result.rejected : result.reason) || 'rejected', 1500);
  events.push(ev('rejected', n, { note: why, check: check ? { kind: check.kind, ok: false } : undefined }));
  n.loops++;
  const target = n.onReject && state.nodes[n.onReject] && isActive(state.nodes[n.onReject]) ? n.onReject : n.id;
  if ((check && check.retry === false) || n.loops > n.max) {
    n.state = 'blocked';
    n.reason = (check && check.retry === false) ? why : `rejected ${n.loops} times (max ${n.max}) — ${why}`;
    n.feedback = why;
    events.push(ev('blocked', n, { note: n.reason }));
    settle(state);
    return { state, events };
  }
  // Back to the target: it, and everything between it and this step, are to be done again — with the reason at hand.
  const upstream = ancestors(state, id);
  const reset = state.order.filter((x) => {
    const m = state.nodes[x];
    if (!isActive(m) || (x !== id && !upstream.has(x))) return false;
    return x === target || ancestors(state, x).has(target);
  });
  for (const x of reset) {
    const m = state.nodes[x];
    if (m.summary) m.history.push({ summary: m.summary, artifacts: m.artifacts, rejected: x === id ? why : undefined });
    m.state = 'pending'; m.approved = false; m.signedOff = false; m.stage = null; m.endedAt = null; m.question = null; m.ask = null; m.reason = null;
    m.summary = null; m.artifacts = []; delete m.staleAfter; // it will run again, after what it was stale for
  }
  state.nodes[target].feedback = why;
  if (target !== id) n.feedback = why;
  events.push({ type: 'loop', node: id, to: target, note: `${n.loops}/${n.max}: back to ${state.nodes[target].name}`, reset });
  settle(state);
  return { state, events };
}

// A step that cannot even start (no agent for its capability, a skill that is not installed): failed without running.
function failNode(state0, id, reason) {
  const state = clone(state0);
  const n = node(state, id, 'pending', 'running', 'awaiting_approval');
  n.state = 'failed'; n.reason = cut(reason || 'the step failed', 500); n.endedAt = now();
  const events = [ev('failed', n, { note: n.reason })];
  settle(state);
  return { state, events };
}

// Start the run at a step: everything it depends on counts as done already (`/sf-build` starts at Develop — the
// spec and the plan exist).
function startAt(state0, id, note = 'before this run') {
  const state = clone(state0);
  const n = node(state, id);
  if (!isActive(n)) bad(`step "${n.name}" is skipped (${n.skip && n.skip.reason}) — a run cannot start there`);
  const above = ancestors(state, id);
  const events = [];
  for (const x of state.order) {
    const m = state.nodes[x];
    if (!above.has(x) || m.state !== 'pending') continue;
    m.state = 'done'; m.summary = note; m.endedAt = now();
    events.push(ev('done', m, { note }));
  }
  settle(state);
  return { state, events };
}

// The user answered a question: the step runs again, with the answer in its brief.
function answer(state0, id, text) {
  const state = clone(state0);
  const n = node(state, id, 'awaiting_answer');
  const a = cut(text, 4000);
  if (!a) bad('an answer is required');
  n.answers.push({ question: n.question, answer: a });
  n.question = null; n.ask = null; n.state = 'running'; n.attempts++; n.startedAt = now(); n.endedAt = null; n.reason = null;
  const events = [ev('answered', n, { note: cut(a, 300) }), ev('started', n, { attempt: n.attempts })];
  settle(state);
  return { state, events };
}

// One agent process ran for this step (D84): what it cost, which model, and the agent session it left, so an answer can
// continue that same session. run = { runId, agent, model, sessionId, cwd, sessionCost, usage, resumed, profile }.
// The step's state is untouched: this only keeps books, so there is no event for the log.
const addTotals = (t, u) => {
  const out = t || { runs: 0, costRuns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0, durationMs: 0 };
  out.runs++;
  for (const f of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs']) out[f] += Number(u[f]) || 0;
  if (typeof u.costUsd === 'number') { out.costUsd += u.costUsd; out.costRuns++; }
  return out;
};
function recordRun(state0, id, run = {}) {
  const state = clone(state0);
  const n = node(state, id);
  const usage = run.usage && typeof run.usage === 'object' ? run.usage : null;
  n.runs = [...(n.runs || []), {
    run: cut(run.runId, 40) || null, agent: cut(run.agent, 40) || null, model: cut(run.model, 100) || (usage && cut(usage.model, 100)) || null, at: now(),
    ...(Array.isArray(run.models) && run.models.length ? { models: run.models.slice(0, 8).map((m) => cut(m, 100)).filter(Boolean) } : {}), ...(run.asked ? { asked: cut(run.asked, 100) } : {}),
    ...(run.resumed ? { resumed: true } : {}), ...(run.profile ? { profile: cut(run.profile, 20) } : {}), usage: usage ? {
      inputTokens: Number(usage.inputTokens) || 0, outputTokens: Number(usage.outputTokens) || 0, cacheReadTokens: Number(usage.cacheReadTokens) || 0,
      cacheCreationTokens: Number(usage.cacheCreationTokens) || 0, costUsd: typeof usage.costUsd === 'number' ? usage.costUsd : null, durationMs: Number(usage.durationMs) || 0,
    } : null,
  }].slice(-12);
  if (usage) n.usage = addTotals(n.usage, usage);
  else n.unreported = (n.unreported || 0) + 1;
  if (run.agent && typeof run.sessionId === 'string' && run.sessionId) {
    n.session = { agent: cut(run.agent, 40), id: run.sessionId, cwd: run.cwd || null, at: now(), ...(typeof run.sessionCost === 'number' ? { costUsd: run.sessionCost } : {}), ...(run.asked ? { modelAsked: cut(run.asked, 100) } : {}) };
  }
  state.updatedAt = now();
  return { state, events: [] };
}

// workflow.md is edited while a run goes on (the owner ticks a step in the dashboard, `spectoflow workflow enable`): a step that has not
// started follows the file — on or off — and the event says so (D95a). `nodes`: the graph as the file reads now. A step that already ran, runs,
// waits, failed or was turned down for this run is never touched; neither is a finished or cancelled run. → events (state is changed in place)
//
// A step switched ON whose place in the run has already passed (D97d — some step after it, or that needs it, has started or finished) does not
// replay out of order: a DESIGN step (lib/flow/kind.js) stays skipped, `enabled-late`, and runs in the next request; a CHECK / BUILD step becomes a
// CATCH-UP (see markCatchUp, after the plan): it runs next, for the code as it is now. `events.late` lists the catch-up candidates.
const STARTED = ['running', 'awaiting_approval', 'awaiting_answer', 'done', 'failed', 'blocked'];
function placePassed(state, id) {
  const at = state.order.indexOf(id);
  return state.order.some((k, i) => k !== id && STARTED.includes(state.nodes[k].state) && (i > at || (state.nodes[k].needs || []).includes(id)));
}
const LATE_REASON = 'switched on after its place in this run; it will run in the next request';
function syncEnabled(state, nodes) {
  const events = [];
  events.late = [];
  if (!Array.isArray(nodes) || TERMINAL.includes(state.status)) return events;
  for (const fresh of nodes) {
    const nd = state.nodes[fresh.id];
    if (!nd || nd.enabled === !!fresh.enabled) continue;
    const movable = nd.state === 'pending' || (nd.state === 'skipped' && nd.skip && nd.skip.code !== 'declined');
    if (!movable) continue;
    const wasOn = nd.enabled;
    nd.enabled = !!fresh.enabled;
    if (nd.enabled && !wasOn && placePassed(state, nd.id)) {
      if (kindLib.kindOf(nd) === 'design') {
        // Only when the request calls for it at all (its `when` holds): a step the facts skip stays skipped for its own reason.
        if (state.strict || !nd.when || expr.evaluate(nd.when, state.facts).value) {
          nd.state = 'skipped'; nd.skip = { code: 'enabled-late', reason: LATE_REASON, told: false };
          events.push({ type: 'step-enabled-late', node: nd.id, note: LATE_REASON });
          continue;
        }
      } else { events.late.push(nd.id); continue; } // the event comes with markCatchUp, once the plan says whether it runs
    }
    events.push({ type: 'workflow-synced', node: nd.id, note: nd.enabled ? 'enabled in workflow.md during the run' : 'switched off in workflow.md during the run' });
  }
  return events;
}

// After the plan: a catch-up candidate that the plan left pending is a CATCH-UP step (`catchUp: true`); one the facts skipped is not. Steps that
// already finished after its place are marked `staleAfter` — they ran before it was switched on, and are never re-run by themselves.
function markCatchUp(state, late) {
  const events = [];
  for (const id of late || []) {
    const nd = state.nodes[id];
    if (!nd || nd.state !== 'pending') continue;
    nd.catchUp = true; nd.catchUpAt = now();
    const at = state.order.indexOf(id), stale = [];
    state.order.forEach((k, i) => {
      const o = state.nodes[k];
      if (k !== id && o.state === 'done' && (i > at || (o.needs || []).includes(id))) { o.staleAfter = [...new Set([...(o.staleAfter || []), id])]; stale.push(k); }
    });
    events.push({ type: 'step-catch-up', node: id, note: 'switched on after its place in this run: it runs now, for the code as it is', ...(stale.length ? { stale } : {}) });
  }
  return events;
}

// New facts mid-run (the agent classified the task late, the user said what it touches): steps not started yet are
// re-judged; a step that already ran, runs or waits keeps its state. `opts.nodes` (the graph as workflow.md reads now) also lets a step
// switched on or off since the run began join or leave it (syncEnabled).
function replan(state0, factsPatch, opts = {}) {
  const state = clone(state0);
  const synced = syncEnabled(state, opts.nodes);
  const nodes = state.order.map((id) => state.nodes[id]);
  const merged = { ...state.facts, ...(factsPatch || {}) };
  const p = plan(nodes, merged, { mode: opts.mode || state.mode, rigor: opts.rigor || (factsPatch && factsPatch.rigor) || state.rigor, strict: opts.strict !== undefined ? opts.strict : state.strict, policy: state.policy && state.policy.rules });
  const flips = applyPlan(state, p, { keep: keepOnReplan(p) }).filter((e) => !(e.type === 'activated' && (synced.late || []).includes(e.node)));
  const events = [{ type: 'replanned', note: `facts: ${Object.entries(p.facts).map(([k, v]) => `${k}=${Array.isArray(v) ? (v.join('|') || 'none') : v}`).join(' ')}`, facts: p.facts }, ...synced, ...flips, ...markCatchUp(state, synced.late)];
  settle(state);
  return { state, events };
}
const keepOnReplan = (p) => (nd) => ['done', ...IN_FLIGHT, 'failed', 'blocked'].includes(nd.state)
  || (nd.state === 'skipped' && nd.enabled && nd.skip && nd.skip.code === 'enabled-late')
  || (nd.state === 'skipped' && nd.skip && (nd.skip.code === 'declined' || (nd.skip.code === 'disabled' && !nd.enabled)) && !p.policy.forced[nd.id]);

// Only the file changed: re-judge with the SAME facts, and only when a step actually followed it (no event otherwise).
function syncWorkflow(state0, nodes) {
  const state = clone(state0);
  const synced = syncEnabled(state, nodes);
  if (!synced.length && !synced.late.length) return { state: state0, events: [] };
  const p = plan(state.order.map((id) => state.nodes[id]), state.facts, { mode: state.mode, rigor: state.rigor, strict: state.strict, policy: state.policy && state.policy.rules });
  const flips = applyPlan(state, p, { keep: keepOnReplan(p) }).filter((e) => !(e.type === 'activated' && synced.late.includes(e.node)));
  const caught = markCatchUp(state, synced.late);
  settle(state);
  return { state, events: [...synced, ...flips, ...caught] };
}

// A step the run did not have, added while it goes on (D96b): the agent found the request needs work no step covers (a research phase, say).
// `spec`: { name, reason, after | before (a step id), cap, skill, by, max (how many added steps a run may hold), at }. Only the future changes: the
// step goes before every step that has not started (pending or skipped), never into the past, and no step that started changes. It joins the plan
// like any other — the run's facts, mode, rigor and the policy rules the run was started with apply to it (a `gate` / `signoff` rule that matches
// its capability, skill or name holds it back). Refusals throw an Error with a `code`: no-such-step · run-finished · step-exists · added-steps-limit ·
// too-late · bad-step. → { state, events, node }
const refuse = (code, message) => Object.assign(new Error(message), { code });
function addStep(state0, spec = {}) {
  const state = clone(state0);
  const slugOf = require('./parse').slug;
  if (TERMINAL.includes(state.status)) throw refuse('run-finished', `the run is ${state.status}: a step cannot be added to it`);
  const name = cut(spec.name, 60), reason = cut(spec.reason, 300), id = slugOf(name);
  if (!id) throw refuse('bad-step', 'a step needs a name (letters or digits)');
  if (reason.length < 8) throw refuse('bad-step', 'a step added during a run needs a reason: one short sentence saying why THIS run needs it');
  const added = state.order.filter((x) => state.nodes[x].added).length;
  const max = Number.isInteger(spec.max) ? spec.max : 2;
  if (added >= max) throw refuse('added-steps-limit', `this run already has ${added} added step(s) (the limit is ${max}; config.json → maxAddedSteps)`);
  const twin = state.order.find((x) => x === id || slugOf(state.nodes[x].name) === id
    || (spec.cap && spec.skill && state.nodes[x].cap === spec.cap && state.nodes[x].skill === spec.skill));
  if (twin) throw refuse('step-exists', `the run already has the step "${state.nodes[twin].name}" (${state.nodes[twin].state}) — enable it instead (spectoflow workflow enable "${state.nodes[twin].name}") rather than adding another`);
  if (spec.after && spec.before) throw refuse('bad-step', 'give --after or --before, not both');
  const find = (ref) => { const k = slugOf(ref); return state.order.find((x) => x === k || slugOf(state.nodes[x].name) === k); };
  const future = (x) => ['pending', 'skipped'].includes(state.nodes[x].state);
  const rawDeps = (x) => { const n = state.nodes[x]; const i = state.order.indexOf(x); return n.needs && n.needs.length ? n.needs.filter((d) => state.nodes[d]) : (i > 0 ? [state.order[i - 1]] : []); };
  let pos, pred, y = null, x = null; // y: the step the new one goes before; x: the step it goes after
  if (spec.before) {
    y = find(spec.before);
    if (!y) throw refuse('no-such-step', `--before "${spec.before}": no such step (steps: ${state.order.join(', ')})`);
  } else if (spec.after) {
    x = find(spec.after);
    if (!x) throw refuse('no-such-step', `--after "${spec.after}": no such step (steps: ${state.order.join(', ')})`);
  } else { // by default: right before the next step that has not started
    y = state.order.find((k) => state.nodes[k].state === 'pending') || null;
    if (!y && state.order.length) x = state.order[state.order.length - 1];
  }
  if (y) { pos = state.order.indexOf(y); pred = rawDeps(y); } else { pos = x ? state.order.indexOf(x) + 1 : 0; pred = x ? [x] : []; }
  const late = state.order.slice(pos).find((k) => !future(k));
  if (late) throw refuse('too-late', `"${state.nodes[late].name}" is ${state.nodes[late].state}: a step can only be added before steps that have not started`);
  const by = spec.by && typeof spec.by === 'object' ? { agent: cut(spec.by.agent, 40) || null, label: cut(spec.by.label, 40) || null, model: cut(spec.by.model, 80) || null } : null;
  const node = blank({ id, name, enabled: true, optional: true, cap: spec.cap || null, skill: spec.skill || null, needs: pred.length ? pred : null });
  node.added = { by, reason, at: now(), told: false };
  // What waited for what the new step follows now waits for the new step: an explicit `needs` is rewritten (a step with none follows the one above it).
  for (const k of state.order) {
    const o = state.nodes[k];
    if (!future(k) || !o.needs || !o.needs.length) continue;
    if (y && k === y) o.needs = [id];
    else if (!y && x && o.needs.includes(x)) o.needs = [...new Set(o.needs.map((d) => (d === x ? id : d)))];
  }
  state.order.splice(pos, 0, id);
  state.nodes[id] = node;
  const p = plan(state.order.map((x) => state.nodes[x]), state.facts, { mode: state.mode, rigor: state.rigor, strict: state.strict, policy: state.policy && state.policy.rules });
  const flips = applyPlan(state, p, { keep: keepOnReplan(p) });
  settle(state);
  const at = state.order[pos + 1] ? state.nodes[state.order[pos + 1]].name : null;
  return { state, events: [ev('step-added', node, { note: reason, name, ...(by ? { by } : {}), position: pos, ...(at ? { before: at } : {}) }), ...flips], node: state.nodes[id] };
}

// The user turns ONE step of this run down (the agent asked, they said no): it is skipped, whatever depended on it looks through it, and
// the run goes on. A step the run or the policy requires cannot be turned down this way. (Declining at a gate cancels the whole run.)
function skip(state0, id, note) {
  const state = clone(state0);
  const n = node(state, id, 'pending', 'running', 'awaiting_approval', 'awaiting_answer', 'blocked', 'failed');
  if (n.mustRun || n.forced || n.stage === 'signoff') bad(`step "${n.name}" is required (by the workflow or by policy): it cannot be skipped`);
  if (TERMINAL.includes(state.status)) bad(`the run is ${state.status}`);
  n.state = 'skipped'; n.stage = null; n.question = null; n.ask = null; n.reason = null; n.endedAt = now();
  n.skip = { code: 'declined', reason: cut(note, 200) || "skipped at the user's request" };
  for (const m of state.order) {
    const o = state.nodes[m];
    if (o.deps.includes(id)) o.deps = [...new Set([...o.deps.filter((d) => d !== id), ...n.deps])];
  }
  if (['blocked', 'failed'].includes(state.status)) state.status = 'running'; // settle() decides again below
  const events = [ev('skipped', n, { note: n.skip.reason })];
  settle(state);
  return { state, events };
}

// The process went away with work in flight: every step that was running or waiting goes back to pending.
function interrupt(state0, note) {
  const state = clone(state0);
  if (TERMINAL.includes(state.status)) return { state, events: [] };
  const flying = state.order.some((id) => IN_FLIGHT.includes(state.nodes[id].state));
  if (!flying && !['running', 'awaiting_approval', 'awaiting_answer'].includes(state.status)) return { state, events: [] }; // already stopped and resumable
  const events = [];
  for (const id of state.order) {
    const n = state.nodes[id];
    if (n.stage === 'signoff') continue; // waiting for a person, nothing was running: it keeps waiting
    if (IN_FLIGHT.includes(n.state)) { events.push(ev('interrupted', n, { note: n.state })); n.state = 'pending'; n.question = null; n.ask = null; n.reason = null; n.endedAt = null; }
  }
  state.status = 'interrupted';
  events.push({ type: 'interrupted', note: note || 'the run was interrupted' });
  state.updatedAt = now();
  return { state, events };
}

function pause(state0) {
  const state = clone(state0);
  if (TERMINAL.includes(state.status)) bad(`the run is ${state.status}`);
  state.status = 'paused'; state.updatedAt = now();
  return { state, events: [{ type: 'paused' }] };
}

function abort(state0, note) {
  const state = clone(state0);
  if (TERMINAL.includes(state.status)) return { state, events: [] };
  for (const id of state.order) { const n = state.nodes[id]; if (IN_FLIGHT.includes(n.state)) { n.state = 'pending'; n.question = null; n.ask = null; n.stage = null; } }
  state.status = 'cancelled'; state.updatedAt = now();
  return { state, events: [{ type: 'cancelled', note: cut(note, 300) || undefined }] };
}

// Only from paused / failed / blocked / interrupted. A failed step is tried again, a blocked one gets a fresh loop
// budget; steps that are done are not run again.
function resume(state0) {
  const state = clone(state0);
  if (!RESUMABLE.includes(state.status)) bad(`a run that is ${state.status} cannot be resumed (only ${RESUMABLE.join(', ')})`);
  const events = [{ type: 'resumed', note: `from ${state.status}` }];
  for (const id of state.order) {
    const n = state.nodes[id];
    if (n.state === 'failed' || n.state === 'blocked') {
      events.push(ev('retry', n, { note: n.state }));
      if (n.state === 'blocked') n.loops = 0;
      n.state = 'pending'; n.reason = null; n.budget = null; n.endedAt = null;
    } else if (IN_FLIGHT.includes(n.state) && n.stage !== 'signoff') { n.state = 'pending'; n.question = null; n.ask = null; }
  }
  state.status = 'running';
  settle(state);
  return { state, events };
}

// What an agent (or the dashboard) is told when a step starts: the summaries of everything done, in order, plus
// what was said about this step before (a rejection, an answer). Bounded.
function brief(state, id, { limit = 4000, each = 600 } = {}) {
  const n = state.nodes[id];
  const parts = [];
  for (const x of state.order) {
    const m = state.nodes[x];
    if (x === id || m.state !== 'done') continue;
    const arts = m.artifacts && m.artifacts.length ? ` [${m.artifacts.join(', ')}]` : '';
    parts.push(`- ${m.name}: ${cut(m.summary || '(no summary)', each)}${arts}`);
  }
  let text = parts.join('\n');
  if (text.length > limit) text = '…\n' + text.slice(text.length - limit);
  return { done: text, feedback: n && n.feedback || null, answers: n && n.answers || [] };
}

module.exports = {
  DEFAULT_MAX, RIGORS, MODES, RESUMABLE, TERMINAL, IN_FLIGHT,
  plan, create, next, gateOf, begin, approve, skip, addStep, complete, failNode, startAt, answer, recordRun, replan, syncWorkflow, interrupt, pause, abort, resume, settle, brief, rigorRequires, gateFor,
};
