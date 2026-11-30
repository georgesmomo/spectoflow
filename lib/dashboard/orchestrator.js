'use strict';
/*
 * The dashboard's way of running the workflow: a driver around the flow engine (lib/flow/, phase 3 of the 1.0 plan).
 * The engine decides which steps run, in what order, behind which gates and with which loops; this file launches
 * the agent for each step, waits for the user where a gate or a question needs them, and mirrors the run into
 * `runtime.orchestration` — the shape the dashboard has always read. A run is persisted in .spectoflow/runs/<id>/
 * (state + log) at every transition, so a crash leaves a run that `orchestrate.resume` can continue: steps already
 * done are never run again.
 *
 *   gate            the run waits (in memory) for `submitDecision('approve'|'cancel')`
 *   question        a step whose agent asks the user something (not a failure, not done) waits for
 *                   `submitDecision('answer', text)`; the step then runs again with the answer in its brief
 *   verdict / check a review that rejects, or a failing `check:test`, sends the work back (bounded, see on-reject)
 *   parallel        independent ready steps run side by side up to `config.flowParallel` (default 1: one agent at a
 *                   time in the working tree)
 */
const store = require('../store');
const flow = require('../flow');
const askLib = require('../ask');
const policyLib = require('../policy');
const { startRun, resumeFor } = require('./runner');

// step (from store.readWorkflow) -> { agent, skill } or { error }
const { resolveStep } = flow.resolve;

function saveState(root, o, emit) {
  store.updateRuntime(root, (rt) => { rt.orchestration = o; });
  emit({ type: 'change' });
}
function post(root, role, kind, text, emit) {
  const m = store.appendMessage(root, { role, agent: role, kind, text });
  emit({ type: 'message', message: m });
}

const STOPPED = ['failed', 'blocked', 'cancelled', 'paused', 'interrupted'];

async function runOrchestration({ root, request, mode, runStep, confirm, resume, learn = true, remote = false, actor, account, budget, facts, task, maxParallel, checks: checkOpts }, emit) {
  const agents = {};              // step id → the agent persona that runs it (for the dashboard)
  let runId, state;
  if (resume) {
    const prev = store.readRuntime(root).orchestration;
    if (!prev || !prev.runId || ['done', 'cancelled'].includes(prev.status)) return prev || null;
    runId = prev.runId;
    state = flow.resume(root, runId).state;
  } else {
    let started;
    try { started = flow.startRun(root, { request, facts, task, mode, driver: 'dashboard' }); }
    catch (e) {
      if (!(e instanceof flow.FlowError)) throw e;
      post(root, 'orchestrator', 'status', '⚠ ' + e.message, emit);
      const o = { id: 'o' + Date.now().toString(36), request, mode, status: 'failed', currentStep: 0, startedAt: new Date().toISOString(), steps: [], skipped: [], error: e.message };
      saveState(root, o, emit);
      return o;
    }
    state = started.state; runId = state.runId;
    for (const w of started.warnings || []) post(root, 'orchestrator', 'status', `⚠ workflow.md line ${w.line} (${w.step}): ${w.message}`, emit);
    for (const s of state.order.map((id) => state.nodes[id]).filter((n) => n.state === 'skipped' && n.skip.code === 'when')) {
      post(root, 'orchestrator', 'status', `↷ skipped ${s.name} — ${s.skip.reason}`, emit);
    }
  }
  for (const id of state.order) { if (state.nodes[id].state === 'skipped') continue; const r = resolveStep(root, state.nodes[id]); if (!r.error) agents[id] = r.agent; }
  const o = () => flow.orchestration(state, agents);
  const apply = (r) => { state = r.state; saveState(root, o(), emit); return r; };
  const note = (events) => {
    for (const e of events) {
      const n = e.node && state.nodes[e.node];
      if (e.type === 'loop') post(root, 'orchestrator', 'status', `↺ ${n.name} sent the work back to ${state.nodes[e.to].name} (${e.note.split(':')[0]}): ${n.feedback || ''}`.trim(), emit);
      else if (e.type === 'blocked') post(root, 'orchestrator', 'status', `■ ${n.name} blocked — ${e.note}`, emit);
    }
  };
  const cfg = store.readConfig(root);
  const limit = Math.max(1, Math.min(4, Number.isInteger(maxParallel) ? maxParallel : Number.isInteger(cfg.flowParallel) ? cfg.flowParallel : 1));
  apply({ state, events: [] });

  // Gates and questions are asked one at a time (the dashboard holds one pending decision per project).
  let askChain = Promise.resolve();
  const ask = (fn) => { const p = askChain.then(fn, fn); askChain = p.then(() => {}, () => {}); return p; };

  async function runNode(id) {
    const node = state.nodes[id];
    const r = resolveStep(root, node);
    if (r.error) {
      apply(flow.failNode(root, runId, id, r.error));
      post(root, 'orchestrator', 'status', '⚠ ' + r.error, emit);
      return;
    }
    agents[id] = r.agent;
    const b = apply(flow.begin(root, runId, id));
    if (b.awaiting) {
      const gate = state.nodes[id].gateEff;
      const why = gate === 'policy' && state.nodes[id].policyWhy && state.nodes[id].policyWhy.gate.length ? `: ${state.nodes[id].policyWhy.gate.join('; ')}` : '';
      post(root, 'orchestrator', 'question', `Approve step "${node.name}" (${r.agent})${gate === 'policy' ? ' — policy gate' + why : ''}?`, emit);
      const dec = await ask(() => confirm(node, { policy: gate === 'policy', root }));
      post(root, 'orchestrator', 'status', `decision: ${dec.decision}${dec.note ? ' — ' + dec.note : ''}`, emit);
      apply(flow.approve(root, runId, id, dec.decision === 'cancel' ? 'cancel' : 'approve', dec.note));
      if (dec.decision === 'cancel') return;
    }
    let answered = null;                                        // the answer just given → continue the agent's session
    for (;;) {                                                  // again after each answer
      post(root, 'orchestrator', 'status', `→ ${node.name} (${r.agent})`, emit);
      const brief = flow.engine.brief(state, id);
      // runStep resolves with the exit code (as it always did); what the agent said beyond that — summary, artifacts, a
      // question, a verdict — comes back through the `outcome` out-parameter. A stub may also return an object.
      const outcome = {};
      const session = answered ? state.nodes[id].session || null : null;
      const raw = await runStep({ root, step: node, agent: r.agent, skill: r.skill, request: state.request, learn, remote, actor, account, budget, brief, facts: state.facts, flow: { runId, nodeId: id, ...(state.task ? { task: state.task } : {}) }, session, answer: answered, outcome }, emit);
      const out = typeof raw === 'number' ? { code: raw, ...outcome } : { ...outcome, ...(raw || {}) };
      if (out.run) { try { apply(flow.recordRun(root, runId, id, out.run)); } catch (_) { /* the books are not worth a failed step */ } }
      const code = out.code === undefined ? 0 : out.code;
      let result;
      if (out.policy && out.policy.length) { result = { ok: false, reason: policyLib.summarize(out.policy) }; post(root, 'orchestrator', 'status', `⛔ ${node.name} stopped by policy — ${policyLib.summarize(out.policy)}`, emit); }
      else if (code !== 0) { result = { ok: false, reason: out.budget ? `budget-exceeded: ${out.budget.message}` : `exit ${code}`, ...(out.budget ? { budget: out.budget } : {}) }; post(root, 'orchestrator', 'status', `⚠ ${node.name} failed (${out.budget ? out.budget.message : 'exit ' + code})`, emit); }
      else if (out.question) result = { question: out.question, ask: out.ask, summary: out.summary };
      else result = { ok: true, summary: out.summary, artifacts: out.artifacts, rejected: out.rejected };
      const fin = apply(await flow.finish(root, runId, id, result, checkOpts));
      note(fin.events);
      if (state.nodes[id].state === 'awaiting_approval' && state.nodes[id].stage === 'signoff') { await signoffNode(id); return; }
      if (state.nodes[id].state !== 'awaiting_answer') return;
      post(root, 'orchestrator', 'question', `${node.name} (${r.agent}) asks: ${state.nodes[id].question}`, emit);
      const dec = await ask(() => confirm(node, { root, kind: 'answer', question: state.nodes[id].question, ask: state.nodes[id].ask }));
      post(root, 'orchestrator', 'status', dec.decision === 'cancel' ? 'decision: cancel' : `answer: ${dec.note || ''}`, emit);
      if (dec.decision === 'cancel') { apply(flow.abort(root, runId, 'cancelled while a step waited for an answer')); return; }
      answered = { question: state.nodes[id].question, answer: dec.note };
      apply(flow.answer(root, runId, id, dec.note));
    }
  }

  // A policy `signoff` rule: the step has finished and waits for the user to sign its result off (every mode).
  async function signoffNode(id) {
    const node = state.nodes[id];
    const why = node.policyWhy && node.policyWhy.signoff.length ? `: ${node.policyWhy.signoff.join('; ')}` : '';
    post(root, 'orchestrator', 'question', `Sign off "${node.name}"${why ? ' — policy' + why : ''}? ${node.summary ? 'It reported: ' + String(node.summary).slice(0, 300) : ''}`.trim(), emit);
    const dec = await ask(() => confirm(node, { policy: true, root, kind: 'approval' }));
    post(root, 'orchestrator', 'status', `decision: ${dec.decision}${dec.note ? ' — ' + dec.note : ''}`, emit);
    apply(flow.approve(root, runId, id, dec.decision === 'cancel' ? 'cancel' : 'approve', dec.note));
  }

  const inflight = new Map();
  for (;;) {
    if (!STOPPED.includes(state.status)) {
      // A sign-off left waiting by an earlier process (the run was resumed): ask again.
      for (const id of state.order) {
        const n = state.nodes[id];
        if (n.state === 'awaiting_approval' && n.stage === 'signoff' && !inflight.has(id)) {
          inflight.set(id, signoffNode(id).then(() => {}, (e) => { post(root, 'orchestrator', 'status', `⚠ ${n.name}: ${e.message}`, emit); }).finally(() => inflight.delete(id)));
        }
      }
      const nx = flow.engine.next(state);
      for (const r of nx.ready) {
        if (inflight.size >= limit) break;
        if (inflight.has(r.id)) continue;
        inflight.set(r.id, runNode(r.id).then(() => {}, (e) => { post(root, 'orchestrator', 'status', `⚠ ${state.nodes[r.id].name}: ${e.message}`, emit); try { apply(flow.failNode(root, runId, r.id, e.message)); } catch (_) {} }).finally(() => inflight.delete(r.id)));
      }
    }
    if (!inflight.size) break;
    await Promise.race(inflight.values());
  }
  state = flow.load(root, runId);
  saveState(root, o(), emit);
  if (state.status === 'done') post(root, 'orchestrator', 'status', '■ workflow complete', emit);
  return o();
}

function buildPrompt({ step, agent, skill, request, brief, facts }) {
  const skillLine = skill
    ? `Run the "${skill}" skill (.spectoflow/skills/${skill}/SKILL.md) for this request.`
    : `Apply your role's mandate for this request.`;
  const lines = [
    `You are the ${agent} (capability: ${step.cap}). ${skillLine}`,
    `Request: ${request}`,
    `Context: the current specs/ and plans/ in this project.`,
  ];
  if (facts) lines.push(`Task facts: ${Object.entries(facts).map(([k, v]) => `${k}=${Array.isArray(v) ? (v.join('|') || 'none') : v}`).join(' ')}`);
  if (brief && brief.done) lines.push(`Already done in this run (what the steps before you reported):\n${brief.done}`);
  if (brief && brief.feedback) lines.push(`This step was sent back — fix what it says before anything else: ${brief.feedback}`);
  if (brief && brief.answers && brief.answers.length) lines.push(`The user already answered:\n${brief.answers.map((a) => `- ${a.question || 'question'} → ${a.answer}`).join('\n')}`);
  lines.push(`Work to the project standard and post progress as ::spectoflow role=${step.cap} kind=… msg=… lines.`);
  lines.push(`When you finish, print ::spectoflow role=${step.cap} kind=summary msg=<two sentences: what you did and decided> and one ::spectoflow role=${step.cap} kind=artifact msg=<path> per file you produced. If a review finds a defect that must be fixed, say so plainly and end with REJECTED: <reason>.`);
  lines.push(askLib.PROTOCOL_NOTE);
  lines.push(`(If you cannot print that line, end your output with ONE question (a line ending with "?") — it is put to the user the same way.)`);
  return lines.join('\n');
}

// What a resumed step is told: the agent's own session already holds the instructions, so only the answer goes in — with
// the question and the request alongside, so even a session that could not be continued is not left without context.
function buildResumePrompt({ step, request, answer }) {
  return [
    `The user answered your question.`,
    `Question: ${answer.question}`,
    `Answer: ${answer.answer}`,
    `Carry on with the step "${step.name}" for the request: ${request}`,
    `Finish as before (::spectoflow … kind=summary / kind=artifact lines, or REJECTED: <reason>); ask again only if you truly must, in the same ::spectoflow ask format.`,
  ].join('\n');
}

// What a finished run said, from the events it emitted: its last line of plain output, the summary and artifacts it
// reported, and whether it ended on a question (an explicit `kind=question` line, or a final line ending with "?")
// or on a negative verdict (a final `REJECTED: <reason>` line).
function readOutcome(events) {
  let summary = null, last = '', question = null, ask = null;
  const artifacts = [];
  for (const e of events) {
    if (e.type === 'run-line') {
      for (const l of String(e.chunk).split('\n')) if (l.trim()) { last = l.trim(); question = ask ? question : null; }
    } else if (e.type === 'message' && e.message) {
      const m = e.message;
      if (m.kind === 'summary') summary = m.text;
      else if (m.kind === 'artifact' && m.text) artifacts.push(m.text);
      else if (m.kind === 'question' && m.ask) { ask = askLib.normalizeAsk(m.ask) || ask; if (ask) { question = ask.question; last = ask.question; } }
      else if (m.kind === 'question' && m.text) { question = m.text; last = m.text; }
      else if (m.kind !== 'status' && m.text) { last = m.text; question = ask ? question : null; }
    }
  }
  // A structured question is explicit: what the agent printed after it does not take it back.
  const tail = last.replace(/[\s"'`*_)\]]+$/g, '');
  if (!question && tail.endsWith('?') && tail.length <= 600) question = last.replace(/^[\s>*_`-]+/, '').replace(/[\s*_`]+$/, '');
  const rej = last.match(/^\W*REJECTED:\s*(.+)$/i);
  return { summary: summary || (last && !rej && !question ? last.slice(0, 400) : null), artifacts, question, ...(ask ? { ask } : {}), rejected: rej && !ask ? rej[1].trim() : null };
}

function defaultRunStep({ root, step, agent, skill, request, learn = true, remote = false, actor, account, budget, brief, facts, flow: flowRef, session, answer, outcome }, emit) {
  return new Promise((resolve) => {
    const tool = store.readConfig(root).agent;
    // An answer continues the agent's own session when that is possible (same agent, registry command, same folder —
    // runner.resumeFor); otherwise a fresh run gets the whole brief, answers included (the hand-off).
    const resume = answer && session ? resumeFor(root, { agent: tool, session, remote, persona: agent, step: step.id }) : null;
    const prompt = resume ? buildResumePrompt({ step, request, answer }) : buildPrompt({ step, agent, skill, request, brief, facts });
    const mine = []; let runId = null;
    // logPrompt:false — the orchestrator already posts a clean "→ step (agent)" line; the raw
    // priming prompt would otherwise show as a noisy user bubble.
    const r = startRun(root, { prompt, agent: tool, logPrompt: false, learn, remote, actor, account, budget, profile: step.profile, session: resume || undefined, facts, persona: agent, step: step.id, flow: flowRef ? { ...flowRef, step: step.name } : undefined }, (e) => {
      emit(e);
      if (e.type === 'run-start') runId = e.run.id;
      if (runId && (e.runId === runId || (e.message && e.message.runId === runId))) mine.push(e);
      if (e.type === 'run-end' && e.runId === runId) {
        if (outcome) {
          Object.assign(outcome, readOutcome(mine));
          if (e.policy && e.policy.length) outcome.policy = e.policy;
          if (e.budget && e.budget.stopped) outcome.budget = e.budget;
          outcome.run = { runId, agent: tool, model: e.model || (e.usage && e.usage.model) || null, models: (e.usage && e.usage.models) || null, asked: e.modelAsked || null, sessionId: e.sessionId || null, cwd: e.cwd, sessionCost: e.sessionCost, usage: e.usage || null, resumed: !!e.resumed, profile: step.profile || null };
        }
        // A run that ended on a signal (the Stop button, a budget stop) has no exit code: it did not finish, so the step did not either.
        resolve(typeof e.code === 'number' ? e.code : 1);
      }
    });
    if (r.error) {
      post(root, 'orchestrator', 'status', r.error, emit);
      if (r.budgetExceeded && outcome) outcome.budget = { ...r.budgetExceeded, stopped: false };
      resolve(1);
    }
  });
}

// Keyed by project root — before this hub shared one orchestrator.js instance across every project
// (D64), a single module-level `pending` here was a real cross-project leak: approving in one
// project could resolve (or silently overwrite) another project's pending gate.
const pending = new Map(); // root -> { resolve, kind }
function defaultConfirm(step, reason) { return new Promise((resolve) => { pending.set(reason && reason.root, { resolve, kind: (reason && reason.kind) || 'approval', ask: (reason && reason.ask) || null }); }); }
// What the project is waiting on, if anything: { kind: 'approval' | 'answer', ask } — the ask is the structured question a
// step put (ask.answer checks an answer against it).
function pendingInfo(root) { const p = pending.get(root); return p ? { kind: p.kind, ask: p.ask } : null; }
// A gate takes 'approve' or 'cancel'; a question takes 'answer' (with the text) or 'cancel'.
function submitDecision(decision, note, root) {
  const p = pending.get(root);
  if (!p) return false;
  if (p.kind === 'answer') {
    if (decision === 'answer') { if (!note || !String(note).trim()) return false; note = String(note).trim().slice(0, 4000); }
    else if (decision !== 'cancel') return false;
  } else if (decision === 'answer') return false;
  pending.delete(root);
  p.resolve({ decision, note });
  return true;
}
// Drops any pending approval for `root` — called when a project is reloaded (its whole in-flight
// session is considered gone) so a stale resolver can never be sitting around after the fact.
function clearPending(root) { pending.delete(root); }

// Boot-time reconcile: a process restart loses the in-flight orchestration (the driver's call stack and the
// in-memory pending decision) even though runtime.json still records it as running or waiting. That stale status
// would wedge the 409 guard of orchestrate.start forever. The run is marked `interrupted` — steps that were in
// flight go back to pending, finished ones stay finished — and `orchestrate.resume` can continue it.
function reconcileOnBoot(root) {
  const rt = store.readRuntime(root);
  const o = rt.orchestration;
  if (!o || !['running', 'awaiting_approval', 'awaiting_answer'].includes(o.status)) return false;
  let next = null;
  if (o.runId) {
    try { next = flow.orchestration(flow.interrupt(root, o.runId, 'the dashboard restarted while this ran').state); } catch (_) { next = null; }
  }
  if (!next) { // a run recorded before runs were persisted: nothing to resume, but it must not look alive
    next = { ...o, status: 'interrupted', steps: (o.steps || []).map((s) => (['running', 'awaiting_approval', 'awaiting_answer'].includes(s.status) ? { ...s, status: 'pending' } : s)) };
  }
  rt.orchestration = next;
  store.writeRuntime(root, rt);
  return true;
}

module.exports = { resolveStep, runOrchestration, defaultRunStep, defaultConfirm, submitDecision, pendingInfo, clearPending, reconcileOnBoot, buildPrompt, buildResumePrompt, readOutcome };
