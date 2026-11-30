'use strict';
/*
 * The flow service: the engine (lib/flow/engine.js, pure) + where runs live (runs.js) + the checks (checks.js),
 * glued the way every driver needs them. `spectoflow next` / `done` (an agent working in its own session), the
 * dashboard's orchestrator and the project overview all go through here, so a run is the same run whoever advances
 * it — and a transition is always: lock the run, apply the engine to the stored state, save, log.
 */
const store = require('../store');
const engine = require('./engine');
const expr = require('./expr');
const parse = require('./parse');
const runs = require('./runs');
const checks = require('./checks');
const resolve = require('./resolve');
const environments = require('../environments');
const policyLib = require('../policy');
const path = require('path');
const fs = require('fs');
const modulesLib = require('../modules');
const announce = require('./announce');
const taskSync = require('./task-sync');
const catchup = require('./catchup');

const TERMINAL_RUN = ['done', 'cancelled'];
const UNFINISHED = ['running', 'awaiting_approval', 'awaiting_answer', 'paused', 'interrupted', 'failed', 'blocked'];

class FlowError extends Error { constructor(message, status = 400, code) { super(message); this.status = status; if (code) this.code = code; } }

// How this project runs a flow: the autonomy mode, the rigor preset, and whether `when` is ignored.
function settings(root) {
  const cfg = store.readConfig(root);
  return {
    mode: engine.MODES.includes(cfg.mode) ? cfg.mode : 'semi',
    rigor: engine.RIGORS.includes(cfg.rigor) ? cfg.rigor : 'product',
    strict: cfg.workflowStrict === true,
  };
}

// The task a run is for: its title is the request, its `~level` is the size.
function taskInfo(root, id) {
  for (const pl of store.readPlans(root)) for (const ph of pl.phases) {
    const t = ph.tasks.find((x) => x.id === id);
    if (t) return { id: t.id, title: t.title, size: ['quick', 'standard', 'major'].includes(t.level) ? t.level : null };
  }
  return null;
}

// The steps a run's FACTS may switch on by themselves: what the user asked for by saying where it runs (Deliver), what it touches
// (Security review), or that it is new / a feature (Brainstorm: since D91 it runs the core clarify skill, so a project installed before —
// whose Brainstorm line was switched off because its skill lived in a module — gets it back without anyone editing workflow.md).
// Anything else that is off stays off — the light install is deliberate (Analysis is a module).
const FACT_DRIVEN = new Set(['deliver', 'security-review', 'brainstorm']);

// An agent that starts a run (`spectoflow next --facts target=local`) must not have to know that Deliver is off, nor which module holds its
// skill. While the project's first workflow review is pending (what `init` guessed has not been confirmed yet), or when the owner set
// `workflowAutoEnable`, a FACT_DRIVEN step that is off and whose condition the facts meet is switched on — its module installed first —
// and the run says so. Otherwise nothing changes: the plan flags the step (`wanted`) and the agent asks the user. → { enabled, installed } | null
function prepareSteps(root, nodes, facts) {
  const cfg = store.readConfig(root);
  if (!(cfg.workflowAutoEnable !== false || cfg.workflowReview === 'pending')) return null;
  const wanted = nodes.filter((n) => !n.enabled && n.when && FACT_DRIVEN.has(parse.slug(n.name)) && expr.evaluate(n.when, facts).value).map((n) => n.name);
  if (!wanted.length) return null;
  const r = modulesLib.enableSteps(root, path.join(__dirname, '..', '..', 'templates'), wanted);
  return r.enabled.length || r.installed.length ? { enabled: r.enabled, installed: r.installed } : null;
}

// opts: { request, task, facts (object or "k=v,k=v"), from (a step: start there), driver, mode, rigor, strict }
// → { state, events, unknownFacts }. Throws FlowError when workflow.md cannot be run (with the line numbers).
function startRun(root, opts = {}) {
  let graph = store.readWorkflowGraph(root);
  if (graph.errors.length) throw new FlowError(`.spectoflow/workflow.md has problems:\n${graph.errors.map((e) => '  ' + parse.formatIssue(e)).join('\n')}`);
  const s = settings(root);
  // The machine-checked policy (D87): a rule that cannot be read refuses the run, like a broken workflow.md does.
  const pol = policyLib.load(root);
  const polProblem = policyLib.problemsText(pol);
  if (polProblem) throw new FlowError(polProblem);
  let task = null, request = String(opts.request || '').trim();
  if (opts.task) {
    task = taskInfo(root, opts.task);
    if (!task) throw new FlowError(`task ${opts.task} not found in the plans`, 404);
    if (!request) request = task.title;
  }
  const given = typeof opts.facts === 'string' ? expr.parseFactsArg(opts.facts) : { ...(opts.facts || {}) };
  // `target` (where the result is delivered) comes from the project's environments (config.json, or a compose file)
  // unless the caller says otherwise: `when:target!=none` then runs the Deliver step only where it can.
  const target = environments.defaultTarget(root);
  const givenLc = Object.fromEntries(Object.entries(given).map(([k, v]) => [String(k).toLowerCase(), v]));
  // What the project itself says (no code → a new app) and which facts nobody set: told to the agent, never silently defaulted (D91).
  const inferred = (opts.driver || 'agent') === 'agent' ? require('./infer').infer(root, request, givenLc, { sizeFromTask: !!(task && task.size), targetFromProject: target !== 'none' }) : { facts: {}, assumed: [], hints: [] };
  const normalized = expr.normalizeFacts({ ...inferred.facts, ...(task && task.size ? { size: task.size } : {}), ...(target !== 'none' ? { target } : {}), ...given });
  let prepared = null;
  if ((opts.driver || 'agent') === 'agent' && !graph.errors.length) {
    try { prepared = prepareSteps(root, graph.nodes, normalized.facts); } catch { prepared = null; }
    if (prepared) graph = store.readWorkflowGraph(root);
  }
  let { state, events } = engine.create(graph.nodes, {
    runId: runs.newId(), driver: opts.driver || 'agent', task: task ? task.id : null, request,
    facts: normalized.facts, mode: opts.mode || s.mode, rigor: opts.rigor || s.rigor, strict: opts.strict !== undefined ? opts.strict : s.strict,
    policy: pol.rules,
  });
  if (state.policy.unmet.length) throw new FlowError(`policy refuses this run:\n${state.policy.unmet.map((u) => '  ' + u.message).join('\n')}`, 409);
  if (opts.from) { // start in the middle: what the step depends on is done already
    const want = parse.slug(opts.from);
    const target = state.order.find((id) => id === want || parse.slug(state.nodes[id].name) === want);
    if (!target) throw new FlowError(`--from "${opts.from}": no such step (steps: ${state.order.join(', ')})`);
    try { const r = engine.startAt(state, target, `already done before this run (started at ${state.nodes[target].name})`); state = r.state; events = events.concat(r.events); }
    catch (e) { throw new FlowError(e.message); }
  }
  runs.create(root, state, events);
  return { state, events, unknownFacts: normalized.unknown, warnings: graph.warnings, prepared, assumed: inferred.assumed, hints: inferred.hints };
}

// The unfinished run a driver continues (the newest), or null.
const active = (root, driver) => runs.latest(root, { driver, statuses: UNFINISHED });
const load = (root, id) => { const s = runs.load(root, id); if (!s) throw new FlowError(`no such run: ${id}`, 404); return s; };

const apply = (root, runId, fn) => {
  try { return runs.update(root, runId, fn); } catch (e) { throw e instanceof FlowError || e.status ? e : new FlowError(e.message, 409, e.code); }
};
// The implementation step starts / ends: the plan's task statuses follow (lib/flow/task-sync.js, D91). The step itself never fails because of it.
// `by` ({ agent, label, model }, lib/flow/who.js): which agent and model does the work, kept on the run and on the step (D94).
const begin = (root, runId, nodeId, { by } = {}) => {
  const out = apply(root, runId, (s) => { const r = engine.begin(s, nodeId); if (by) { r.state.by = by; r.state.nodes[nodeId].by = by; } return r; });
  if (taskSync.isImplementation(out.state, nodeId) && out.state.nodes[nodeId].state === 'running') out.tasks = taskSync.onBegin(root, out.state, nodeId);
  return out;
};
// The agent said who it is (`next --by --model`): on the run, and on the step it is working on.
const setBy = (root, runId, by, nodeId) => apply(root, runId, (s) => {
  if (!by) return null;
  const state = JSON.parse(JSON.stringify(s));
  state.by = by;
  if (nodeId && state.nodes[nodeId] && state.nodes[nodeId].state === 'running') state.nodes[nodeId].by = by;
  return { state, events: [] };
});
const approve = (root, runId, nodeId, decision, note) => apply(root, runId, (s) => engine.approve(s, nodeId, decision, note));
const answer = (root, runId, nodeId, text) => apply(root, runId, (s) => engine.answer(s, nodeId, text));
const recordRun = (root, runId, nodeId, run) => apply(root, runId, (s) => engine.recordRun(s, nodeId, run));
// New facts mid-run. Like startRun, an agent's run may switch on the steps the facts now call for (Deliver once target=local arrives, Security
// review once touches=auth does...), their module installed first (prepareSteps); and the run follows workflow.md as it reads NOW, so those
// steps — and any the owner switched on or off meanwhile — join or leave it (D95a). → { state, events, prepared }
function replan(root, runId, facts, opts = {}) {
  const s0 = load(root, runId);
  const merged = expr.normalizeFacts(facts, s0.facts).facts;
  let prepared = null;
  if (s0.driver === 'agent' && !TERMINAL_RUN.includes(s0.status)) {
    try { prepared = prepareSteps(root, store.readWorkflowGraph(root).nodes, merged); } catch { prepared = null; }
  }
  const graph = store.readWorkflowGraph(root);
  const out = apply(root, runId, (s) => engine.replan(s, expr.normalizeFacts(facts, s.facts).facts, { ...opts, ...(graph.errors.length ? {} : { nodes: graph.nodes }) }));
  return { ...out, prepared };
}
// The run follows workflow.md (D95a): a step not started yet that was switched on / off since joins / leaves the run, with an event in the log.
// Nothing changes (and nothing is written) when the file and the run agree. → { state, events }
function sync(root, runId) {
  const graph = store.readWorkflowGraph(root);
  if (graph.errors.length) return { state: load(root, runId), events: [] };
  return apply(root, runId, (s) => { const r = engine.syncWorkflow(s, graph.nodes); return r.events.length ? r : null; });
}

// ---- catch-up (D97d, lib/flow/catchup.js) ---------------------------------------------------------------------------
// No run is open and the newest finished one did not do a check / build step that is ON now (end-to-end tests switched on after the code was
// generated): a run holding ONLY those steps, with the facts of the finished run, for the agent to do at its next turn. null when there is none.
function startCatchUp(root) {
  const p = catchup.pending(root);
  if (!p) return null;
  const pol = policyLib.load(root);
  const polProblem = policyLib.problemsText(pol);
  if (polProblem) throw new FlowError(polProblem);
  const s = settings(root);
  const nodes = p.steps.map((n) => ({ ...n, needs: null, onReject: null, line: null }));
  const names = nodes.map((n) => n.name);
  const { state, events } = engine.create(nodes, {
    runId: runs.newId(), driver: 'agent', task: null, request: `Catch-up: ${names.join(', ')} switched on after the last run`,
    facts: p.baseline.facts, mode: s.mode, rigor: s.rigor, strict: s.strict, policy: pol.rules,
  });
  state.catchUpRun = true; state.catchUpOf = p.baseline.runId;
  for (const id of state.order) {
    if (state.nodes[id].state === 'skipped') continue;
    state.nodes[id].catchUp = true; state.nodes[id].catchUpAt = state.createdAt;
    events.push({ type: 'step-catch-up', node: id, note: `switched on after the run ${p.baseline.runId}: it runs now, for the code as it is` });
  }
  if (!state.order.some((id) => state.nodes[id].state !== 'skipped')) return null; // the plan skipped them all (their condition): nothing to do
  runs.create(root, state, events);
  return { state, events, steps: names };
}
// `next` told the user (once) that a design step switched on late waits for the next request.
const markLateTold = (root, runId, ids) => apply(root, runId, (s) => {
  if (!ids.some((x) => s.nodes[x] && s.nodes[x].skip && s.nodes[x].skip.code === 'enabled-late' && !s.nodes[x].skip.told)) return null;
  const state = JSON.parse(JSON.stringify(s));
  for (const x of ids) if (state.nodes[x] && state.nodes[x].skip && state.nodes[x].skip.code === 'enabled-late') state.nodes[x].skip.told = true;
  return { state, events: [] };
});

// ---- a step added while the run goes on (D96b) ---------------------------------------------------------------------
// Not lightly: the owner can switch it off (`dynamicSteps: false`), a run holds at most `maxAddedSteps` of them (default 2, 0-10), and the
// step needs a reason the user is told. -> { enabled, max }
function dynamicSettings(root) {
  const cfg = store.readConfig(root);
  const m = cfg.maxAddedSteps;
  return { enabled: cfg.dynamicSteps !== false, max: Number.isInteger(m) && m >= 0 && m <= 10 ? m : 2 };
}
// The line `--keep` adds to workflow.md: before the step the new one comes before in the file (the next step the file knows), at the end when
// there is none. When that step names what it waits for, it waits for the new one now and the new one waits for what it waited for - the same
// rewiring the run did. Nothing is written when the result would not read back as a valid workflow. -> { kept, why }
function keepInWorkflow(root, node, nextId) {
  const fp = path.join(root, '.spectoflow', 'workflow.md');
  let text;
  try { text = fs.readFileSync(fp, 'utf8'); } catch { return { kept: false, why: 'no workflow.md' }; }
  const before = parse.parseWorkflow(text);
  if (before.errors.length) return { kept: false, why: 'workflow.md has problems' };
  if (before.nodes.some((n) => n.id === node.id)) return { kept: false, why: 'workflow.md already has this step' };
  const lines = text.split('\n');
  const stepLines = lines.map((l, i) => (parse.STEP_RE.test(l) ? i : -1)).filter((i) => i >= 0);
  const target = nextId ? before.nodes.find((n) => n.id === nextId) : null;
  const ann = [node.cap ? `cap:${node.cap}` : null, node.skill ? `skill:${node.skill}` : null];
  if (target && target.needsRaw && target.needsRaw.length) {
    ann.push(`needs:${target.needsRaw.length > 1 || /\s/.test(target.needsRaw[0]) ? `"${target.needsRaw.join(',')}"` : target.needsRaw[0]}`);
    const i = target.line - 1;
    lines[i] = lines[i].replace(/needs:("[^"]*"|\S+)/, `needs:${node.id}`);
  }
  const note = ann.filter(Boolean);
  const line = `- [x] ${node.name} (optional)${note.length ? ` {${note.join(' ')}}` : ''}`;
  const at = target ? target.line - 1 : (stepLines.length ? stepLines[stepLines.length - 1] + 1 : lines.length);
  lines.splice(at, 0, line);
  const out = lines.join('\n');
  const after = parse.parseWorkflow(out);
  if (after.errors.length || after.nodes.length !== before.nodes.length + 1) return { kept: false, why: 'it would not read back as a valid workflow' };
  fs.writeFileSync(fp, out);
  return { kept: true };
}

// spec: { name, reason, after, before, cap, skill, by, keep }. Refusals: FlowError with a `code` (dynamic-steps-off, added-steps-limit, step-exists,
// too-late, no-such-step, run-finished, bad-step, unknown-capability, unknown-skill). -> { state, events, node, kept, installed }
function addStep(root, runId, spec = {}) {
  const dyn = dynamicSettings(root);
  if (!dyn.enabled) throw new FlowError('adding steps to a run is switched off in this project (config.json -> dynamicSteps: false)', 409, 'dynamic-steps-off');
  load(root, runId);
  const cap = spec.cap ? String(spec.cap).trim() : null;
  const skill = spec.skill ? String(spec.skill).trim() : null;
  const skillFile = () => path.join(root, '.spectoflow', 'skills', skill, 'SKILL.md');
  let installed = null;
  if (skill && !fs.existsSync(skillFile())) {
    // A skill of the kit whose module is not installed: bring the module, as `spectoflow workflow enable` does.
    const mod = modulesLib.moduleOfSkill(skill);
    if (mod) { try { modulesLib.add(root, path.join(__dirname, '..', '..', 'templates'), mod); installed = mod; } catch { installed = null; } }
    if (!fs.existsSync(skillFile())) throw new FlowError(`skill "${skill}" is not installed in this project (spectoflow skills lists them)`, 400, 'unknown-skill');
  }
  if (cap && !store.readAgents(root).some((a) => a.capability === cap)) {
    const known = [...new Set(store.readAgents(root).map((a) => a.capability).filter(Boolean))];
    throw new FlowError(`no agent has the capability "${cap}" (known: ${known.join(', ') || 'none'}) - or leave --cap out: the step is then done with your own judgment`, 400, 'unknown-capability');
  }
  const out = apply(root, runId, (s) => engine.addStep(s, { ...spec, cap, skill, max: dyn.max }));
  let kept = null;
  if (spec.keep) {
    const i = out.state.order.indexOf(out.node.id);
    const next = out.state.order.slice(i + 1).find((x) => !out.state.nodes[x].added && parse.slug(out.state.nodes[x].name) === x);
    try { kept = keepInWorkflow(root, out.node, next || null); } catch (e) { kept = { kept: false, why: e.message }; }
  }
  return { ...out, kept, installed };
}
// `next` told the user (once): the step stops being "new" for the agent.
const markAddedTold = (root, runId, ids) => apply(root, runId, (s) => {
  if (!ids.some((x) => s.nodes[x] && s.nodes[x].added && !s.nodes[x].added.told)) return null;
  const state = JSON.parse(JSON.stringify(s));
  for (const x of ids) if (state.nodes[x] && state.nodes[x].added) state.nodes[x].added.told = true;
  return { state, events: [] };
});
const interrupt = (root, runId, note) => apply(root, runId, (s) => engine.interrupt(s, note));
const resume = (root, runId) => apply(root, runId, (s) => engine.resume(s));
const skip = (root, runId, nodeId, note) => apply(root, runId, (s) => engine.skip(s, nodeId, note));
const abort = (root, runId, note) => apply(root, runId, (s) => engine.abort(s, note));
const pause = (root, runId) => apply(root, runId, (s) => engine.pause(s));
const failNode = (root, runId, nodeId, reason) => apply(root, runId, (s) => engine.failNode(s, nodeId, reason));

// A step reports its outcome. A step that declares `check:` is verified by code before it counts as done (a failed
// check is a rejection); the check runs outside the run's lock, the transition inside it.
async function finish(root, runId, nodeId, result = {}, opts = {}) {
  const s0 = load(root, runId);
  const n = s0.nodes[nodeId];
  if (!n) throw new FlowError(`no step "${nodeId}" in run ${runId}`, 404);
  const r = { ...result };
  if (!r.rejected && !r.question && r.ok !== false && n.check) {
    const c = await checks.run(root, n, r, opts);
    r.check = c;
    if (c && c.ok && Array.isArray(c.artifacts) && !(r.artifacts && r.artifacts.length)) r.artifacts = c.artifacts;
  }
  const out = apply(root, runId, (s) => engine.complete(s, nodeId, r));
  const tasks = taskSync.isImplementation(out.state, nodeId) && out.state.nodes[nodeId].state === 'done' ? taskSync.onDone(root, out.state, nodeId) : null;
  return { ...out, check: r.check || null, ...(tasks ? { tasks } : {}) };
}

// ---- views -----------------------------------------------------------------------------------------------------------

// A run for people (and the CLI's --json): every step with its state, why, gate, dependencies and who runs it.
function view(root, state) {
  return {
    runId: state.runId, status: state.status, driver: state.driver, task: state.task, request: state.request, by: state.by || null,
    facts: state.facts, mode: state.mode, rigor: state.rigor, strict: state.strict, warnings: state.warnings || [],
    steps: state.order.map((id) => {
      const n = state.nodes[id];
      const loc = n.state === 'skipped' ? {} : resolve.locate(root, n);
      if (n.added && !n.cap && !n.skill) delete loc.error; // a free step: no persona, no procedure - the agent does it with its own judgment
      return {
        id, name: n.name, state: n.state, reason: n.state === 'skipped' ? (n.skip && n.skip.reason) || null : n.reason,
        skipCode: n.skip ? n.skip.code : null, skipWanted: !!(n.skip && n.skip.wanted), gate: engine.gateOf(state, id) || (n.state === 'awaiting_approval' ? (n.stage === 'signoff' ? 'policy' : n.gateEff) : null),
        required: !!n.mustRun, needs: n.deps, when: n.when, check: n.check, onReject: n.onReject, max: n.max, profile: n.profile,
        by: n.by || null, loops: n.loops, attempts: n.attempts, summary: n.summary, artifacts: n.artifacts, question: n.question, feedback: n.feedback,
        stage: n.stage || null, signoff: !!n.signoffEff, forced: !!n.forced, policy: n.policyWhy || null,
        ...(n.added ? { added: { by: n.added.by || null, reason: n.added.reason, at: n.added.at } } : {}),
        ...(n.catchUp ? { catchUp: true } : {}), ...(n.staleAfter && n.staleAfter.length ? { staleAfter: n.staleAfter } : {}),
        agent: loc.agent || null, agentFile: loc.agentFile || null, skill: loc.skill || null, skillFile: loc.skillFile || null,
        ...(loc.error ? { unresolved: loc.error } : {}),
      };
    }),
  };
}

// The shape the dashboard already reads from runtime.orchestration (steps in run order, one status each), now with
// what the graph adds: the steps skipped by their condition and why, loop counters, the facts, and the question a step is waiting on.
const STEP_STATUS = { pending: 'pending', running: 'running', awaiting_approval: 'awaiting_approval', awaiting_answer: 'awaiting_answer', done: 'done', failed: 'failed', blocked: 'blocked', skipped: 'skipped' };
function orchestration(state, agents = {}) {
  const shown = state.order.filter((id) => { const n = state.nodes[id]; return n.state !== 'skipped' || (n.skip && ['declined', 'enabled-late'].includes(n.skip.code)); });
  const steps = shown.map((id) => {
    const n = state.nodes[id];
    return {
      id, name: n.name, cap: n.cap, skill: n.skill, policy: !!n.policy, agent: agents[id] || null, status: STEP_STATUS[n.state] || n.state,
      ...(n.gateEff ? { gate: n.gateEff } : {}), ...(n.mustRun ? { required: true } : {}), ...(n.loops ? { loops: n.loops } : {}),
      ...(n.stage === 'signoff' ? { stage: 'signoff' } : {}), ...(n.signoffEff ? { signoff: true } : {}), ...(n.forced ? { forced: true } : {}),
      ...(n.reason ? { reason: n.reason } : {}), ...(n.question ? { question: n.question } : {}), ...(n.added ? { added: true } : {}), ...(n.catchUp ? { catchUp: true } : {}),
      ...(n.usage ? { usage: n.usage } : {}),
    };
  });
  let current = steps.findIndex((s) => ['running', 'awaiting_approval', 'awaiting_answer', 'failed', 'blocked'].includes(s.status));
  if (current < 0) current = steps.findIndex((s) => s.status === 'pending');
  if (current < 0) current = steps.length;
  const waiting = shown.map((id) => state.nodes[id]).find((n) => n.state === 'awaiting_answer');
  return {
    id: state.runId, runId: state.runId, request: state.request, mode: state.mode, rigor: state.rigor, status: state.status, currentStep: current,
    startedAt: state.createdAt, facts: state.facts, steps,
    skipped: state.order.filter((id) => state.nodes[id].state === 'skipped' && state.nodes[id].skip.code === 'when')
      .map((id) => ({ id, name: state.nodes[id].name, code: state.nodes[id].skip.code, reason: state.nodes[id].skip.reason })),
    ...(waiting ? { question: waiting.question, questionStep: waiting.name, ...(waiting.ask ? { ask: waiting.ask } : {}) } : {}),
  };
}

// One step of a run, as the dashboard shows it (read-only): where it stands, the plain reason it was skipped, the hand-off note
// it left, what it produced and when.
const cut = (v, n) => { const t = typeof v === 'string' ? v : ''; return t.length > n ? t.slice(0, n - 1) + '…' : t; };
function nodeView(root, s, id, checks, waiting) {
  const n = s.nodes[id];
  let why = null, whyCode = null;
  if (n.state === 'skipped') {
    const code = n.skip && n.skip.code;
    if (code === 'when') { whyCode = 'when'; why = announce.whyWhenFailed(n.when, s.facts) || 'not needed for this request'; }
    else if (code === 'enabled-late') { whyCode = 'enabled-late'; why = cut(n.skip.reason, 200); }
    else if (code === 'disabled' && waiting && waiting.has(id)) { whyCode = 'catch-up-pending'; why = 'switched on after this run: it runs at the next agent turn'; }
    else if (code === 'disabled') {
      let installed = true;
      try { installed = modulesLib.stepResolves(root, { cap: n.cap, skill: n.skill }); } catch { installed = true; }
      whyCode = installed ? 'disabled' : 'module-missing';
      why = installed ? 'switched off in your workflow' : 'optional, not installed in this project';
    } else if (n.skip) { whyCode = code === 'declined' ? 'declined' : 'other'; why = cut(n.skip.reason, 200); }
  }
  return {
    name: n.name, state: n.state, ...(n.by ? { by: n.by } : {}), reason: n.state === 'skipped' ? (n.skip && n.skip.reason) : n.reason, loops: n.loops, max: n.max, attempts: n.attempts,
    gate: n.gateEff || null, required: !!n.mustRun, ...(n.stage === 'signoff' ? { stage: 'signoff' } : {}), ...(n.forced ? { forced: true } : {}), ...(n.question ? { question: n.question } : {}), ...(n.usage ? { usage: n.usage } : {}),
    ...(why ? { why, whyCode, skipCode: n.skip && n.skip.code } : {}),
    ...(n.when ? { when: cut(n.when, 300) } : {}),
    ...(n.added ? { added: { reason: cut(n.added.reason, 300), at: n.added.at, ...(n.added.by ? { by: n.added.by } : {}), cap: n.cap || null, skill: n.skill || null } } : {}),
    ...(n.catchUp ? { catchUp: true } : {}),
    ...(n.staleAfter && n.staleAfter.length ? { staleAfter: n.staleAfter.map((x) => (s.nodes[x] ? s.nodes[x].name : x)) } : {}),
    ...(n.startedAt ? { startedAt: n.startedAt } : {}), ...(n.endedAt ? { endedAt: n.endedAt } : {}),
    ...(n.summary ? { summary: cut(n.summary, 1200) } : {}),
    ...(Array.isArray(n.artifacts) && n.artifacts.length ? { artifacts: n.artifacts.slice(0, 20).map((a) => cut(String(a), 240)) } : {}),
    ...(checks[id] ? { check: checks[id] } : {}),
    ...modelView(n),
  };
}
// The models a step's runs really used, and the one asked for (D97a): from the last run that reported a model.
function modelView(n) {
  const runs = Array.isArray(n.runs) ? n.runs : [];
  const used = [...new Set(runs.flatMap((r) => (Array.isArray(r.models) && r.models.length ? r.models : r.model ? [r.model] : [])))].slice(0, 8);
  const asked = (runs.slice().reverse().find((r) => r.asked) || {}).asked;
  return used.length || asked ? { models: { ...(used.length ? { used } : {}), ...(asked ? { asked } : {}) } } : {};
}

// For project.read: the graph's layout (a level per step), its problems, and the newest run — every step with its state and what it left
// behind, and the tail of its log. This is what the dashboard shows of a run an agent drives from its own terminal (`spectoflow next` /
// `done`): the hub watches .spectoflow/runs/ and tells the tabs, which read this.
function overview(root) {
  const graph = store.readWorkflowGraph(root);
  let run = null;
  try {
    const last = runs.latest(root);
    let s = last && runs.load(root, last.id);
    // A finished catch-up run holds ONE step; shown alone, the Board's strip said "1 of 1 steps done" and dimmed the whole pipeline the person had
    // just watched (rc.6 real test). The view is the run it completed, with the catch-up steps ticked.
    if (s && s.catchUpRun && s.catchUpOf && s.status === 'done') {
      try {
        const base = runs.load(root, s.catchUpOf);
        if (base && base.nodes) {
          const nodes = JSON.parse(JSON.stringify(base.nodes));
          for (const id of s.order || []) { const n = s.nodes[id]; if (n && n.catchUp && nodes[id]) nodes[id] = { ...nodes[id], ...n }; }
          s = { ...base, runId: s.runId, status: s.status, updatedAt: s.updatedAt, nodes, catchUpRun: true };
        }
      } catch { /* the catch-up run alone is shown */ }
    }
    if (s && !graph.errors.length) s = engine.syncWorkflow(s, graph.nodes).state; // what the run WILL be at its next `next`: pending steps follow workflow.md (read-only here)
    if (s) {
      const log = runs.log(root, s.runId, { limit: 200 });
      const checks = {};
      let waiting = null;
      try { const cp = !s.catchUpRun || s.status === 'done' ? catchup.pending(root) : null; waiting = cp && cp.baseline.runId === s.runId ? new Set(cp.steps.map((x) => x.id)) : null; } catch { waiting = null; }
      for (const e of log) if (e.node && e.check && e.check.kind) checks[e.node] = { kind: e.check.kind, ok: e.check.ok !== false };
      run = {
        id: s.runId, status: s.status, driver: s.driver, task: s.task, request: s.request, createdAt: s.createdAt, updatedAt: s.updatedAt, facts: s.facts, mode: s.mode,
        ...(s.by ? { by: s.by } : {}), order: s.order,
        nodes: Object.fromEntries(s.order.map((id) => [id, nodeView(root, s, id, checks, waiting)])),
        ...(s.catchUpRun ? { catchUpRun: true } : {}), ...(waiting && waiting.size ? { catchUpPending: [...waiting] } : {}),
        log: log.slice(-40).map((e) => ({ at: e.at, type: e.type, ...(e.node ? { node: e.node } : {}), ...(e.note ? { note: cut(String(e.note), 300) } : {}) })),
      };
    }
  } catch { /* an unreadable run is not worth a failed refresh */ }
  return { layout: parse.layout(graph.nodes), errors: graph.errors, warnings: graph.warnings, run };
}

module.exports = {
  FACT_DRIVEN,
  UNFINISHED, FlowError, settings, taskInfo, startRun, active, load, begin, approve, answer, recordRun, setBy, replan, sync, addStep, markAddedTold, markLateTold, startCatchUp, catchup, dynamicSettings, interrupt, resume, abort, skip, pause, failNode, finish,
  view, orchestration, overview, engine, expr, parse, runs, checks, resolve,
};
