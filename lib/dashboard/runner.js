'use strict';
/*
 * Agent run pipeline — spawns the configured agent headless and turns its output into the
 * group-chat message log. The user prompt is logged as a message; the agent identifies itself by
 * printing sentinel lines (::spectoflow role=… kind=… msg=…) which become structured messages;
 * any other output streams raw as run-line events. `emit` publishes SSE events to the dashboard.
 *
 * Kept separate from the HTTP layer so the pipeline is unit-testable without a server.
 */
const path = require('path');
const { spawn } = require('child_process');
const store = require('../store');
const adapters = require('../adapters');
const detect = require('../detect');
const brain = require('../brain');
const runnerTrust = require('../runner-trust');
const agentOutput = require('../agent-output');
const usageLib = require('../usage');
const permissions = require('../permissions');
const askLib = require('../ask');
const suggestLib = require('../suggest');
const MAX_SUGGESTIONS = 3; // command cards one run may put in the chat
const agentAccounts = require('../agent-accounts');
const customizePrompts = require('../customize-prompts');
const policyLib = require('../policy');
const runGuard = require('../run-guard');
const budgetLib = require('../budget');
const sandbox = require('../sandbox');
const modelsLib = require('../models');
const expr = require('../flow/expr');
const flowAttr = require('../flow/attribute');

// The command to run `which`: config.json's own runners map first (an explicit user choice always
// wins), falling back to the registry's default for a known, headless-capable, genuinely-installed
// agent — so picking one from a per-message agent list works the first time, before it's ever been
// the project's "active agent" and had a runner seeded into config.json for it.
// opts.remote: a caller on the other side of the online relay (or another machine) gets the registry's own
// command for the agent and nothing else — config.json's runners map is the owner's, and a custom command
// there must never be what a remote caller's prompt is handed to.
function resolveRunnerCommand(root, cfg, which, opts) {
  // A default command of an earlier version is run as the current default (it never was customized).
  if (!(opts && opts.remote) && cfg.runners && cfg.runners[which]) return adapters.currentRunner(which, cfg.runners[which]);
  const known = adapters.knownAgents().find((a) => a.id === which);
  if (known && known.runner && detect.isAgentInstalled(which, root, opts)) return known.runner;
  return null;
}

// The model a run of `which` gets (D97a) → { id, source } or null: the one chosen for this message > models.byStep > models.byPersona >
// models.default > none. Only for the registry's own command (a custom runner string is run as written) and an agent that takes a model flag.
// A remote caller never picks a model for a message (it changes the spend): the project's configured ones apply to its runs too.
function modelFor(cfg, which, cmdStr, ctx) {
  const known = adapters.knownAgents().find((a) => a.id === which);
  if (!known || !known.runner || cmdStr !== known.runner || !adapters.supportsModel(which)) return null;
  const c = ctx || {};
  return modelsLib.resolve(cfg, which, { explicit: c.remote ? undefined : c.explicit, persona: c.persona, step: c.step });
}

// Which agent a call runs: a local caller may pick any; a remote one only ever gets the project's configured one.
function agentFor(cfg, requested, remote) {
  return remote ? (cfg.agent || 'claude') : (requested || cfg.agent || 'claude');
}
// A chat bubble's text is plain text: no control characters or line breaks, bounded. A remote caller's
// also loses angle brackets, so it can never read as markup wherever a client renders it.
function sanitizeDisplay(display, remote) {
  if (typeof display !== 'string') return '';
  let t = display.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");
  if (remote) t = t.replace(/[<>]/g, ' ');
  return t.replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Marks a child process as started on behalf of a remote caller, so anything it records through the
// second-brain MCP tool waits in "To confirm" (memory-store.js reads this).
const REMOTE_RUN_ENV = 'SPECTOFLOW_REMOTE_RUN';
// Marks a child process as a run THE DASHBOARD started (D93): its output is read by the dashboard, so it prints `::spectoflow …` lines
// (progress, structured questions). An agent working in a terminal has no such variable: `spectoflow next` / `ask` read it to tell the
// agent which surface it is on, and a terminal session never prints those lines. Set for every run we spawn; deleted from a user's own env.
const DASHBOARD_RUN_ENV = 'SPECTOFLOW_DASHBOARD_RUN';
//
// account (D85): an agent account the online dashboard chose for this run. An API-key account puts its key in THIS child's
// environment, under the variable the agent documents (lib/agent-accounts.js) — a copy, never process.env, never a file, never a
// log; it is gone with the process. A subscription account adds nothing: the CLI on this machine uses whatever it is signed into.
// Only ever for a remote run (the key comes from the server; a local caller has no such account).
function childEnv(remote, account) {
  const env = { ...process.env, [DASHBOARD_RUN_ENV]: '1' };
  if (remote) env[REMOTE_RUN_ENV] = '1'; else delete env[REMOTE_RUN_ENV];
  if (remote && account && account.kind === 'api_key') Object.assign(env, agentAccounts.envFor(account.agent, account.secret) || {});
  return env;
}

// How `which`'s stdout must be read (lib/agent-output.js): an explicit `config.json → runnerOutput.<agent>`
// wins; otherwise the registry's own format when the command IS the registry default; any other (custom)
// command stays plain text, so an existing user config is never reinterpreted.
function resolveRunnerOutput(cfg, which, cmdStr) {
  const explicit = cfg && cfg.runnerOutput && cfg.runnerOutput[which];
  if (agentOutput.isOutputKind(explicit)) return explicit;
  const known = adapters.knownAgents().find((a) => a.id === which);
  return known && known.runner && cmdStr === known.runner ? known.output : 'text';
}

// A session is only continued when it is plainly the same conversation: the same agent, started by the registry's own
// command (the resume arguments are registry code — a custom runner is never given any), in the same folder, recent, with
// an id that is a plain token. `session` = { agent, id, cwd, at, costUsd }. → the session to resume, or null.
const SESSION_MAX_AGE_MS = 48 * 3600 * 1000;
// `wantModel` (D97a): the model this run would be started with. A session that was started on another one is not resumed — `--resume` could keep
// the old model whatever flag is given — a fresh run with the hand-off is.
function usableSession(root, which, cmdStr, session, cwd, wantModel) {
  if (!session || typeof session !== 'object' || session.agent !== which || !agentOutput.isSessionId(session.id)) return null;
  if ((session.modelAsked || null) !== (wantModel || null)) return null;
  const known = adapters.knownAgents().find((a) => a.id === which);
  if (!known || !known.runner || cmdStr !== known.runner || !adapters.canResume(which)) return null;
  if (path.resolve(session.cwd || root) !== path.resolve(cwd || root)) return null;
  const at = Date.parse(session.at);
  if (isFinite(at) && Date.now() - at > SESSION_MAX_AGE_MS) return null;
  return session;
}
// Would a run for `agent` (as startRun would pick it) continue `session`? Lets a caller choose between a compact
// "here is the answer" prompt (resumed) and the full prompt with a hand-off (fresh).
function resumeFor(root, { agent, session, cwd, remote = false, model, persona, step } = {}) {
  const cfg = store.readConfig(root);
  const which = agentFor(cfg, agent, remote);
  const cmdStr = resolveRunnerCommand(root, cfg, which, remote ? { remote: true } : undefined);
  if (!cmdStr) return null;
  const pick = modelFor(cfg, which, cmdStr, { explicit: model, persona, step, remote });
  return usableSession(root, which, cmdStr, session, cwd, pick && pick.id);
}

// Agent processes in flight, per project and group — so a stuck one can be stopped from the dashboard. Runs,
// summaries and meeting notes share the 'chat' group; a task worked on in isolation (D79) has its own,
// 'task:<id>', so stopping the chat never stops it, and the other way round.
const inFlight = new Map();
const flightKey = (root, group) => `${path.resolve(root)}\n${group || 'chat'}`;
function trackChild(root, child, group) {
  const key = flightKey(root, group);
  if (!inFlight.has(key)) inFlight.set(key, new Set());
  inFlight.get(key).add(child);
  child.on('close', () => { const set = inFlight.get(key); if (set) set.delete(child); });
}
// Stop every agent process of this project's group → how many were signalled.
function stopRuns(root, group) {
  const set = inFlight.get(flightKey(root, group));
  if (!set || !set.size) return 0;
  // Claude Code catches SIGTERM and leaves by itself (exit 143, no signal): flagged here so the run is recorded as stopped, not failed (D97c).
  for (const child of set) { child.stoppedByUser = true; try { child.kill(); } catch (_) {} }
  return set.size;
}
const isRunning = (root, group) => { const set = inFlight.get(flightKey(root, group)); return !!(set && set.size); };
// After a crash or restart, runs recorded as running can't be: mark them interrupted.
function reconcileRunsOnBoot(root) {
  const rt = store.readRuntime(root);
  const stale = (rt.agents || []).filter((a) => a.status === 'running');
  if (!stale.length) return 0;
  const now = new Date().toISOString();
  stale.forEach((a) => { a.status = 'interrupted'; a.endedAt = a.endedAt || now; });
  store.writeRuntime(root, rt);
  return stale.length;
}

// The agent's plain answer kept in runtime.messages (kind 'agent-text', one per run, the END of it when it is long: the conclusion is there).
const AGENT_TEXT_MAX = 8 * 1024;
const SESSION_LOST_RE = /\b(no conversation found|session (?:id )?[^\n]{0,80}(?:not found|does not exist|expired)|thread [^\n]{0,80}not found)/i;
function agentText(lines) {
  const t = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > AGENT_TEXT_MAX ? '…' + t.slice(-(AGENT_TEXT_MAX - 1)) : t;
}

function runStart(root, run) {
  store.updateRuntime(root, (rt) => { rt.agents = rt.agents || []; rt.agents.push(run); });
}
// `usage` (optional): what the run consumed, from lib/agent-output.js — stored on the run record and added to
// the project's rolling totals in the same write. `extra` (optional): { sessionId, model, sessionCost, cwd, resumed,
// group, flow, ask } — the agent session the run left behind (kept for the chat group so the next message continues it),
// and the structured question it ended on (put to the user for a chat run; a flow step's goes through the orchestrator).
function runEnd(root, id, code, signal, usage, extra) {
  const x = extra || {};
  store.updateRuntime(root, (rt) => {
    const a = (rt.agents || []).find((r) => r.id === id);
    const ok = !signal && code === 0;
    if (a) {
      a.status = signal ? 'stopped' : code === 0 ? 'done' : 'failed'; a.endedAt = new Date().toISOString();
      if (usage) { const { modelBreakdown, ...kept } = usage; a.usage = kept; } // the per-model cost breakdown only feeds the price ratios (lib/pricing.js), it is not kept on the record
      if (x.attr) a.flowAt = x.attr; // the workflow step(s) an agent-driven chat run served (lib/flow/attribute.js, D97c)
      if (x.sessionId) a.sessionId = x.sessionId;
      if (x.model) a.model = x.model;
      if (x.modelAsked) a.modelAsked = x.modelAsked;
      // Policy (D87): a run that wrote what the policy forbids is a failed run, whatever its exit code said.
      if (x.policy && x.policy.length) { a.policy = x.policy.slice(0, 12); if (a.status === 'done') a.status = 'failed'; }
      if (x.budget) { a.budget = x.budget; if (x.budget.stopped) a.stopReason = 'budget-exceeded'; }
    }
    if (x.budget) { rt.budget = rt.budget && typeof rt.budget === 'object' ? rt.budget : {}; rt.budget.last = { at: new Date().toISOString(), runId: id, ...x.budget }; }
    const tool = (a && a.tool) || 'agent';
    if (x.sessionId) usageLib.addSession(rt, x.sessionId);
    // Every run is counted: with its usage, as a partial run (what its events showed before it was cut), or as one with no figures — a run
    // that ended badly (a kill, exit 143, a crash) used to be in neither, and the tab said "all reported". A run that never started is not a run.
    if (usage) usageLib.addUsage(rt, tool, usage, a && a.endedAt, { step: (x.flow && x.flow.step) || (x.attr && x.attr.step), task: x.taskKey });
    else if (!x.spawnError) usageLib.addUnreported(rt, tool, a && a.endedAt);
    if (x.group === 'chat' && !x.flow) {
      rt.sessions = rt.sessions && typeof rt.sessions === 'object' ? rt.sessions : {};
      // The session is kept when the agent left one, whatever way the run ended (D97b): a failed or stopped run leaves a valid conversation on
      // disk, and dropping it threw the whole context away at the first hiccup. Only a session the agent says it cannot find is dropped.
      const prev = rt.sessions.chat;
      const cost = typeof x.sessionCost === 'number' ? x.sessionCost : (prev && prev.id === x.sessionId && typeof prev.costUsd === 'number' ? prev.costUsd : undefined);
      if (x.sessionId && !x.sessionLost) rt.sessions.chat = { agent: tool, id: x.sessionId, cwd: x.cwd, at: new Date().toISOString(), ...(typeof cost === 'number' ? { costUsd: cost } : {}), ...(x.modelAsked ? { modelAsked: x.modelAsked, modelSource: x.modelSource } : {}) };
      else if (x.sessionLost || x.resumed || ok) delete rt.sessions.chat; // a session that no longer exists, or a run with no session to keep (a plain-text agent): the next message starts fresh
      if (ok && x.ask) rt.ask = { ...x.ask, source: 'chat', runId: id, agent: tool, at: new Date().toISOString(), request: String((a && a.prompt) || '').slice(0, 1500) };
    }
    return rt;
  });
}
// Buffer a stream into whole lines; flush() emits any trailing partial line at close.
function makeFeeder(onLine) {
  let buf = '';
  return {
    feed(chunk) { buf += chunk.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } },
    flush() { if (buf) { onLine(buf); buf = ''; } },
  };
}

// Detect an attention sentinel: `::spectoflow attention msg=<text>` (kind=… optional).
// Agents raise points that deserve the user's eye; they surface in the Attention tab.
function parseAttentionLine(line) {
  const m = /^::spectoflow\s+attention\b(.*)$/.exec(String(line).trim());
  if (!m) return null;
  const rest = m[1];
  const msg = (/\bmsg=([\s\S]+)$/.exec(rest) || [])[1];
  if (!msg || !msg.trim()) return null;
  return msg.trim();
}
function pushAttention(root, text, by) {
  const item = { id: 'att' + Date.now().toString(36) + Math.floor(Math.random() * 1e3).toString(36), at: new Date().toISOString(), by: by || 'agent', source: 'agent', status: 'open', text };
  store.updateRuntime(root, (rt) => { rt.attention = rt.attention || []; rt.attention.unshift(item); });
  return item;
}

// Detect a second-brain line: `::spectoflow learn category=<id> msg=<text>` — the fallback an agent uses
// when its brain_learn MCP tool is unavailable or refused (non-interactive runs often refuse MCP tools).
function parseLearnLine(line) {
  const m = /^::spectoflow\s+learn\b(.*)$/.exec(String(line).trim());
  if (!m) return null;
  const msg = (/\bmsg=([\s\S]+)$/.exec(m[1]) || [])[1];
  if (!msg || !msg.trim()) return null;
  const category = (/\bcategory=(\S+)/.exec(m[1].slice(0, m[1].indexOf('msg='))) || [])[1];
  return { category, text: msg.trim() };
}

// Start an agent run. Returns { runId, child } or { error } if no runner is configured.
// learn:false ignores `::spectoflow learn` lines — for runs a remote caller started (the online relay, or
// another machine on the network): nobody but the machine's owner may write into their second brain.
// logPrompt:false suppresses echoing the prompt as a user bubble — used by the orchestrator,
// whose priming prompt ("You are the …") is machinery the user shouldn't have to read.
// display: when a non-empty string, the chat bubble shows this while the child still receives prompt.
// task + cwd: a task worked on in isolation (D79) — the agent runs in the task's worktree, its run and events
// carry the task id (the chat stays free), and it is stopped with its own group.
// remote: started on behalf of a remote caller — the project's configured agent with its registry command
// only (no agent choice, no custom runner), `::spectoflow learn` lines ignored, MCP learns held for confirmation.
// session: an earlier session of this agent to continue (see usableSession — dropped, and a fresh run started, when it
// cannot be). flow: { runId, nodeId, step } when the run is a workflow step (costs are attributed to it, and a question
// it asks belongs to the orchestrator, not to the chat).
// note: text appended to the prompt the agent receives (never to what the chat shows or the run record keeps).
// profile: the permission profile the step asked for (read | build | deliver; default build). With the project's
// autonomy mode and where the run happens (an isolated worktree or not) it decides which extra permission arguments
// the registry's command gets (lib/permissions.js, D83). A custom runner command is run as written.
// actor + account (D85, remote runs): who started it ({userId}) and the agent account it runs on ({id, kind, agent, secret?}). The
// run record keeps the user id and the account's id/kind/agent — never the secret — and an API key goes into the child's
// environment only (childEnv). An account for another agent than the one this run uses is refused.
// Said once per project and per `key` (kept in runtime.budget.warned, which the Costs tab shows): a limit that cannot be enforced.
function budgetWarn(root, key, text, emit) {
  saidOnce(root, 'budget', key, 'budget', text, emit);
}
// A notice said once per project and `key`, kept in runtime (`budget.warned` for budgets — the Costs tab lists it — `notices` for the
// rest) so a restart does not say it again, and posted in the chat as a status line.
function saidOnce(root, bucket, key, role, text, emit) {
  let first = false;
  store.updateRuntime(root, (rt) => {
    const holder = bucket === 'budget' ? (rt.budget = rt.budget && typeof rt.budget === 'object' ? rt.budget : {}) : rt;
    const field = bucket === 'budget' ? 'warned' : 'notices';
    holder[field] = holder[field] && typeof holder[field] === 'object' ? holder[field] : {};
    if (!holder[field][key]) {
      first = true;
      holder[field][key] = { at: new Date().toISOString(), text: text.slice(0, 400) };
      const keys = Object.keys(holder[field]);
      if (keys.length > 30) delete holder[field][keys[0]];
    }
  });
  if (!first) return;
  const m = store.appendMessage(root, { role, kind: 'status', text });
  emit({ type: 'message', message: m });
}

// Governance (D87) — every run, from here:
//   policy   `.spectoflow/policy.md`'s machine-checked rules (lib/policy.js): a policy that cannot be read refuses the run; what the
//            agent writes is watched (lib/run-guard.js) and a forbidden write fails the run (`run-end` carries `policy`).
//   budget   `config.json → budgets` (+ `budget` from the team server, a remote run's own ceilings): no room left = the run does not
//            start (`budgetExceeded`); a meter on the agent's usage events stops it when the cap is crossed (`run-end.budget.stopped`).
//   sandbox  remote and yolo runs run contained when they can (lib/sandbox.js); `sandboxUnavailable` when that was required and not possible.
// facts: what is known about the task (the flow's facts) — which policy rules apply. budget: { perRunUsd, remainingUsd, remainingTokens }.
// model (D97a): the model chosen for this message (a local caller only); persona / step: which persona and which workflow step id the run
// serves, for config.json → models.byPersona / byStep. See modelFor for the precedence.
// Live events of a run (lib/agent-stream.js) → SSE `run-delta`, batched: typed text arrives in many tiny pieces, the page gets at most one
// event per kind every DELTA_MS. Adjacent pieces of the same kind merge; a run's streamed text is bounded (the whole answer is kept
// by the run-end `agent-text` message whatever was dropped here).
const DELTA_MS = 50;
const DELTA_TEXT_MAX = 600 * 1024;
function createDeltaSender(emit, runId, tag) {
  let pending = [], timer = null, textBytes = 0;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    const items = pending; pending = [];
    for (const it of items) emit({ type: 'run-delta', runId, ...it, ...tag });
  };
  return {
    push(items) {
      for (const it of items) {
        if (it.kind === 'text' || it.kind === 'thinking') {
          textBytes += it.text.length;
          if (textBytes > DELTA_TEXT_MAX && it.text) continue;
          const last = pending[pending.length - 1];
          if (last && last.kind === it.kind && !it.start) { last.text += it.text; continue; }
        }
        pending.push({ ...it });
      }
      if (pending.length && !timer) { timer = setTimeout(flush, DELTA_MS); if (timer.unref) timer.unref(); }
    },
    flush,
  };
}

function startRun(root, { prompt, agent, logPrompt = true, display, learn = true, task, cwd, remote = false, profile, session, flow, note, actor, account, facts, budget, model, persona, step }, emit) {
  const cfg = store.readConfig(root);
  const which = agentFor(cfg, agent, remote);
  if (remote) learn = false;
  if (model !== undefined && model !== null && model !== '' && !modelsLib.validId(model)) return { error: `"${String(model).slice(0, 40)}" is not a valid model id.` };
  if (account && account.agent !== which) return { error: `This run was given a ${account.agent} account, but it runs ${which}.` };
  const cmdStr = resolveRunnerCommand(root, cfg, which, remote ? { remote: true } : undefined);
  if (!cmdStr) return { error: `No runner configured for "${which}".` };
  const blocked = runnerTrust.blockedMessage(root, which, cmdStr);
  if (blocked) return { error: blocked, untrustedRunner: { agent: which, command: cmdStr } };
  const runCwd = cwd || root;
  // A chat run drives the whole flow in one process: it gets the profile of the most demanding step still to come (see flow/attribute profileAhead).
  if (!profile && !flow && !task && !remote) profile = flowAttr.profileAhead(root) || undefined;
  // Policy: read it now (a rule that cannot be read refuses the run — a typo must never quietly weaken it).
  const pol = policyLib.load(root);
  const polProblem = policyLib.problemsText(pol);
  if (polProblem) return { error: polProblem, policyProblems: pol.errors };
  const policyFacts = expr.normalizeFacts({ mode: cfg.mode, rigor: cfg.rigor, ...(facts && typeof facts === 'object' ? facts : {}) }).facts;
  // Sandbox: decided before the profile (yolo needs one), and again with the profile it ended up with.
  const known0 = adapters.knownAgents().find((a) => a.id === which);
  const registryCmd = !!(known0 && known0.runner && cmdStr === known0.runner);
  const asked = profile === 'read' ? 'read' : (cfg.mode === 'yolo' ? 'yolo' : (profile || 'build'));
  const sb0 = sandbox.decide({ cfg, agent: which, remote, profile: asked, projectMode: cfg.mode, custom: !registryCmd });
  const perm = permissions.forRun({ root, agent: which, command: cmdStr, parts: cmdStr.split(/\s+/).filter(Boolean), mode: cfg.mode, profile, cwd: runCwd, remote, sandbox: sb0 });
  const sbd = perm.profile === asked ? sb0 : sandbox.decide({ cfg, agent: which, remote, profile: perm.profile, projectMode: cfg.mode, custom: !registryCmd });
  const sb = sandbox.prepare({ decision: sbd, agent: which, perm, cwd: runCwd });
  if (sb.refuse) return { error: sb.refuse, sandboxUnavailable: true };
  // The sandbox a run did NOT get when it should have is said, once, and kept on the run record: never a silent downgrade.
  const fellBack = /^sandbox-unavailable/.test(perm.reason || '');
  const sandboxRecord = sb.record || (fellBack ? { kind: 'none', code: 'sandbox-unavailable', reason: sb0.reason } : null);
  if (fellBack) saidOnce(root, 'notices', `yolo:${which}`, 'sandbox', `⚠ yolo mode needs a sandbox and none can be used here (sandbox-unavailable: ${sb0.reason}) — runs use the deliver profile instead.`, emit);
  else if (sb.record && sb.record.code) saidOnce(root, 'notices', `none:${which}`, 'sandbox', `⚠ ${remote ? 'Runs from the online dashboard' : 'Runs'} are not sandboxed here (sandbox-unavailable: ${sb.record.reason}).`, emit);
  // Lean runs (D97b): the person's own Claude Code setup (plugins, MCP servers, user hooks) is not loaded for a dashboard run — see permissions.leanArgs.
  const lean = sb.docker ? null : permissions.leanArgs({ root, cwd: runCwd, agent: which, command: cmdStr, cfg });
  // Live streaming (D98a): Claude Code only types its answer in pieces with --include-partial-messages; asked for the registry's own command only,
  // never for isolated task work (nobody watches it type). The page also gets the steps (tool calls) without it.
  const outputKind = resolveRunnerOutput(cfg, which, cmdStr);
  const live = !task && (outputKind === 'claude-stream-json' || outputKind === 'codex-jsonl');
  const streamArgs = live && registryCmd ? adapters.streamArgs(which) : [];
  const parts0 = (lean || streamArgs.length) ? [sb.parts[0], ...(lean ? lean.args : []), ...streamArgs, ...sb.parts.slice(1)] : sb.parts;
  // The model (D97a) goes in after the lean flags, before the prompt flag (applyModel keeps a trailing prompt flag last).
  const modelPick = modelFor(cfg, which, cmdStr, { explicit: model, persona, step, remote });
  const parts = modelPick ? adapters.applyModel(parts0, which, modelPick.id) : parts0;
  const resumed = sb.docker && !sb.docker.settings.shareLogin ? null : usableSession(root, which, cmdStr, session, runCwd, modelPick && modelPick.id);
  const resumeTail = resumed ? adapters.resumeArgs(which, resumed.id) : null;
  const parser = agentOutput.createParser(outputKind, { priorCostUsd: resumed ? resumed.costUsd : undefined, cwd: runCwd });
  // Budget: the room this run has (what was already spent today and on this task, the team server's own ceilings).
  const taskKey = task || (flow && flow.task) || null;
  const rt0 = store.readRuntime(root);
  const gate = budgetLib.gate(root, { task: taskKey, remote: budget, runtime: rt0, reportsUsage: outputKind !== 'text' });
  if (!gate.ok) {
    const hit = { reason: 'budget-exceeded', scope: gate.blocked.scope, metric: gate.blocked.metric, message: gate.blocked.message, phase: 'start', stopped: false };
    store.updateRuntime(root, (rt) => { rt.budget = rt.budget && typeof rt.budget === 'object' ? rt.budget : {}; rt.budget.last = { at: new Date().toISOString(), ...hit }; });
    emit({ type: 'change' });
    return { error: `budget-exceeded: ${gate.blocked.message}`, budgetExceeded: hit };
  }
  // A budget that cannot be watched is said once, never pretended: the agent reports no usage, or Claude Code has no earlier
  // run of this model to learn the cost per token from (its cost arrives only when the run ends).
  if (gate.room.active && outputKind === 'text') budgetWarn(root, `agent:${which}`, `⚠ Budgets cannot be enforced for ${which}: it reports no usage (only agents that do — Claude Code, Codex — can be metered). The run goes ahead unmetered.`, emit);
  else if (gate.meter && gate.room.usd !== null && outputKind === 'codex-jsonl') budgetWarn(root, `usd:${which}`, '⚠ Codex reports tokens, never a cost: only token budgets apply to it (budgets.tokens); the USD budgets are not enforced for its runs.', emit);
  const runId = 'r' + Date.now().toString(36);
  const p = String(prompt).trim();
  // The chat bubble can show a shorter, friendlier text than what the agent actually receives — e.g.
  // a slash-command invocation "/rapport_jour focus bugs" instead of the full expanded instruction.
  // The child (line ~84) always spawns with `p`, the real prompt.
  const shown = sanitizeDisplay(display, remote) || p;

  if (logPrompt) {
    const um = store.appendMessage(root, { role: 'user', kind: 'message', text: shown, agent: which, runId });
    emit({ type: 'message', message: um });
  }

  const flowAtStart = flow ? null : flowAttr.current(root); // an agent-driven chat run: the step the agent's own flow run is in now
  const run = { id: runId, tool: which, prompt: p, status: 'running', startedAt: new Date().toISOString(), ...(task ? { task } : {}), ...(perm.applied ? { profile: perm.profile } : {}), ...(modelPick ? { modelAsked: modelPick.id, modelSource: modelPick.source } : {}), ...(sandboxRecord ? { sandbox: sandboxRecord } : {}), ...(resumeTail ? { resumed: true } : {}), ...(lean ? { lean: lean.info } : {}), ...(flow ? { flow } : {}), ...(!flow && flowAtStart ? { flowAt: flowAtStart } : {}), ...(remote && actor && actor.userId ? { startedBy: { userId: actor.userId, via: 'online' } } : {}), ...(remote && account ? { account: agentAccounts.publicRef(account) } : {}) };
  const tag = task ? { task } : {};
  runStart(root, run); emit({ type: 'run-start', run, ...(live ? { stream: true } : {}), ...tag }); emit({ type: 'change' });
  const deltas = live ? createDeltaSender(emit, runId, tag) : null;

  // What the agent is told, besides the prompt: the caller's note, and what the policy forbids (so it does not try).
  const polNote = resumeTail ? '' : policyLib.promptNote(pol.rules, policyFacts); // a resumed session was told when it began
  // A "Create a new skill: …" / "Add a custom dashboard: …" sentence (the Customize page, `spectoflow … create`, a chat message) becomes the
  // full brief — the exact format and the check to run, from this package (lib/customize-prompts.js, D91). Anything else is unchanged.
  const fullPrompt = [customizePrompts.expand(p), note, polNote].filter(Boolean).join('\n\n');
  const guard = runGuard.begin({ cwd: runCwd, rules: pol.rules, facts: policyFacts });
  const startedAtMs = Date.now();
  let command = parts[0], argv = [...parts.slice(1), ...(resumeTail || []), fullPrompt];
  const env = childEnv(remote, account);
  let dockerName = null;
  if (sb.docker) {
    // The whole agent process in a container: only the working folder, only the variables the run needs (named, never valued here).
    dockerName = `stf-run-${runId}`;
    const names = ['TERM', 'LANG', 'LC_ALL', DASHBOARD_RUN_ENV, ...(remote ? [REMOTE_RUN_ENV] : []), ...Object.keys((remote && account && account.kind === 'api_key' && agentAccounts.envFor(account.agent, account.secret)) || {}), ...(remote ? [] : sandbox.passEnv(which))].filter((n) => env[n] !== undefined);
    const d = sandbox.dockerRun({ parts: [parts[0], ...argv], cwd: runCwd, repo: sb.docker.repo, settings: sb.docker.settings, env: names, agent: which, uid: typeof process.getuid === 'function' ? process.getuid() : undefined, gid: typeof process.getgid === 'function' ? process.getgid() : undefined, name: dockerName });
    command = d.command; argv = d.args;
  }
  let child;
  // windowsHide: without it, spawning a .cmd-shimmed CLI (e.g. a global npm install of `claude` on
  // Windows) pops up a real, empty console window on top of the browser — jarring, and pointless
  // since stdout/stderr are already piped and captured below, never read from that window anyway.
  try { child = spawn(command, argv, { cwd: runCwd, env, windowsHide: true }); }
  catch (e) {
    runEnd(root, runId, 1, null, null, { group: task ? `task:${task}` : 'chat', flow, resumed: !!resumeTail, taskKey, spawnError: true });
    emit({ type: 'run-line', runId, chunk: 'spawn error: ' + e.message + '\n', ...tag });
    emit({ type: 'run-end', runId, code: 1, ...tag }); emit({ type: 'change' });
    return { runId, spawnError: e.message };
  }
  // End the child's stdin immediately: a child that reads stdin (or a Windows pipe that
  // otherwise keeps 'close' from firing) can't stall the run waiting on input that never comes.
  try { child.stdin && child.stdin.end(); } catch {}
  trackChild(root, child, task ? `task:${task}` : 'chat');

  let askSeen = null; // the last structured question this run put (see lib/ask.js)
  let suggestCount = 0;
  let sessionLost = false; // the agent said the session it was asked to resume does not exist
  const said = []; // the agent's plain answer, line by line (kept as ONE message when the run ends: the chat's memory, D97b)
  const onLine = (line, fromStderr) => {
    if (resumeTail && !sessionLost && SESSION_LOST_RE.test(line)) sessionLost = true;
    const asked = askLib.parseAskLine(line);
    if (asked) {
      if (!asked.ask) { emit({ type: 'run-line', runId, chunk: line + '\n', ...tag }); return; } // unreadable: shown as plain output
      askSeen = asked.ask;
      const qm = store.appendMessage(root, { role: asked.ask.role || 'agent', kind: 'question', text: asked.ask.question, agent: which, runId, ask: asked.ask });
      emit({ type: 'message', message: qm });
      return;
    }
    // `::spectoflow suggest {…}` (D98c): a catalog command the person can run with one click. A few per run; unreadable → plain output.
    const suggested = suggestLib.parseSuggestLine(line);
    if (suggested) {
      if (!suggested.suggest || suggestCount >= MAX_SUGGESTIONS) { emit({ type: 'run-line', runId, chunk: line + '\n', ...tag }); return; }
      suggestCount++;
      const sm = store.appendMessage(root, { role: 'agent', kind: 'suggest', text: suggested.suggest.title, agent: which, runId, suggest: { id: suggested.suggest.id, params: suggested.suggest.params } });
      emit({ type: 'message', message: sm });
      return;
    }
    // A learn line is swallowed either way. When recorded, it ALWAYS waits in "To confirm", whatever
    // brain.autoAdd says: this is raw stdout/stderr, which also carries command output and file contents
    // an agent echoes, so a line in a cloned repo could otherwise plant a standing instruction. And the
    // fact is never written into the chat log — that log is part of project.read, which a published
    // project sends to the relay. The page learns about it from the hub's local-only brain watcher.
    const learned = parseLearnLine(line);
    if (learned) {
      if (learn) { try { brain.add({ ...learned, by: 'agent', status: 'pending' }); } catch (_) {} }
      return;
    }
    const att = parseAttentionLine(line);
    if (att) { pushAttention(root, att, which); emit({ type: 'change' }); return; }
    const m = store.parseAgentLine(line);
    if (m) { const full = store.appendMessage(root, { ...m, agent: which, runId }); emit({ type: 'message', message: full }); }
    else { said.push(line); emit({ type: 'run-line', runId, chunk: line + '\n', ...(live && !fromStderr ? { stream: true } : {}), ...tag }); }
  };
  // The budget meter watches the agent's usage events as they come (lib/budget.js); crossing the cap stops the agent cleanly.
  let budgetHit = null, rateWarned = false;
  const stopForBudget = (hit) => {
    budgetHit = { ...hit, stopped: true, phase: 'run' };
    const m = store.appendMessage(root, { role: 'budget', kind: 'status', text: `⛔ budget-exceeded — ${hit.message}; the agent was stopped.`, agent: which, runId });
    emit({ type: 'message', message: m });
    try { child.kill('SIGTERM'); } catch (_) {}
    if (dockerName) sandbox.dockerKill(dockerName);
    setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 5000).unref();
  };
  const meterTick = () => {
    if (!gate.meter || budgetHit || parser.usage()) return; // once the final result is in the run is over: the close handler checks it, there is nothing left to stop
    const prog = parser.progress();
    if (!prog) return;
    if (!rateWarned && prog.model && gate.room.usd !== null && !gate.meter.canWatchUsd(prog.model)) {
      rateWarned = true;
      budgetWarn(root, `rate:${prog.model}`, `⚠ No earlier run of ${prog.model} reported its cost, so the USD budget cannot be watched during a run yet — it is checked when the run ends (token budgets are watched live).`, emit);
    }
    const hit = gate.meter.check(prog);
    if (hit) stopForBudget(hit);
  };
  // stdout goes through the agent's output reader (plain text for most agents); stderr is always plain text.
  // The agent's session id is known as soon as it starts: recorded on the run right away, so the terminal-session import (lib/terminal-usage.js)
  // leaves this session out even while the run is still going — it is counted here, not as a "terminal" session.
  let sessionNoted = false;
  const noteSession = () => {
    if (sessionNoted) return;
    const sid = parser.sessionId();
    if (!sid) return;
    sessionNoted = true;
    try { store.updateRuntime(root, (rt) => { const a = (rt.agents || []).find((r) => r.id === runId); if (a) a.sessionId = sid; usageLib.addSession(rt, sid); }); } catch (_) {}
  };
  const out = makeFeeder((l) => { for (const t of parser.line(l)) onLine(t); if (deltas) deltas.push(parser.events()); noteSession(); meterTick(); }), err = makeFeeder((l) => onLine(l, true));
  child.stdout && child.stdout.on('data', (d) => out.feed(d));
  child.stderr && child.stderr.on('data', (d) => err.feed(d));
  let spawnFailed = false; // the command could not even be started (not found, not executable): the run consumed nothing
  child.on('error', (e) => { if (e && e.syscall && String(e.syscall).startsWith('spawn')) spawnFailed = true; emit({ type: 'run-line', runId, chunk: 'error: ' + e.message + '\n', ...tag }); });
  child.on('close', (code0, signal0) => {
    out.flush(); err.flush();
    if (deltas) { deltas.push(parser.events()); deltas.flush(); }
    // An agent that catches SIGTERM and exits by itself (Claude Code leaves with 143) was still stopped by us: a run stopped by a budget is
    // `stopped`, whatever way the process left.
    const stoppedByBudget = !!(budgetHit && budgetHit.stopped);
    const code = code0, signal = signal0 || ((stoppedByBudget || child.stoppedByUser) ? 'SIGTERM' : null);
    let usage = parser.usage();
    // A run stopped before it could report (a budget stop, the Stop button) still spent something: what its events showed, with a
    // cost only when this project's earlier runs of the model tell what a token costs — flagged as an estimate, never as reported.
    // Same for any run that ends without its final report — a kill, exit 143, a crash, a Stop that Claude Code caught: not only a signalled one (D97c).
    if (!usage) {
      const prog = parser.progress();
      usage = agentOutput.partialUsage(prog, { durationMs: Date.now() - startedAtMs, costUsd: budgetLib.estimateUsd(prog, budgetLib.rateFor(rt0, prog && prog.model), budgetLib.ratiosFor(rt0, prog && prog.model)) });
    }
    const sessionId = parser.sessionId(), model = parser.model();
    const sessionCost = parser.sessionCost();
    // A budget crossed with no chance to stop the agent (its cost only arrived with the final result): recorded, not blocking.
    if (!budgetHit && !signal && gate.meter) { const late = gate.meter.check(parser.progress()); if (late) budgetHit = { ...late, stopped: false, phase: 'end' }; }
    const g = guard.finish();
    for (const u of g.unchecked) budgetWarn(root, `guard:${u}`, `⚠ Policy could not check this run: ${u}.`, emit);
    const violations = g.violations;
    runEnd(root, runId, code, signal, usage, { attr: flow ? null : flowAttr.attribute(root, { from: run.startedAt }), spawnError: spawnFailed && !usage, sessionId, model, sessionCost: typeof sessionCost === 'number' ? sessionCost : (resumed && typeof resumed.costUsd === 'number' ? resumed.costUsd : undefined), cwd: runCwd, resumed: !!resumeTail, group: task ? `task:${task}` : 'chat', flow, ask: askSeen, taskKey, policy: violations, budget: budgetHit || undefined, sessionLost, modelAsked: modelPick ? modelPick.id : undefined, modelSource: modelPick ? modelPick.source : undefined });
    // What the agent answered, kept once per run (a chat run only: a task's or a flow step's output is not the conversation).
    if (!task && !flow) {
      const text = agentText(said);
      // What the agent did (tool calls, compact) goes with its answer, so a reload still shows the steps (D98a). An answer that was only steps is kept too.
      const st = parser.steps();
      if (text || st.steps.length) { const am = store.appendMessage(root, { role: which, agent: which, kind: 'agent-text', runId, run: runId, text, ...(st.steps.length ? { steps: st.steps, stepsTotal: st.total } : {}) }); emit({ type: 'message', message: am }); }
    }
    if (violations.length) {
      const pm = store.appendMessage(root, { role: 'policy', kind: 'status', text: `⛔ ${policyLib.summarize(violations)}${task ? '' : ' — review what changed before going on'}`, agent: which, runId });
      emit({ type: 'message', message: pm });
    }
    if (budgetHit && !budgetHit.stopped) {
      const bm = store.appendMessage(root, { role: 'budget', kind: 'status', text: `⚠ budget-exceeded — ${budgetHit.message} (the run had already finished).`, agent: which, runId });
      emit({ type: 'message', message: bm });
    }
    const sm = store.appendMessage(root, { role: which, kind: 'status', text: signal ? 'stopped' : `finished (exit ${code})`, agent: which, runId });
    emit({ type: 'message', message: sm });
    emit({ type: 'run-end', runId, code, agent: which, ...(usage ? { usage } : {}), ...(sessionId ? { sessionId } : {}), ...(model ? { model } : {}), ...(modelPick ? { modelAsked: modelPick.id, modelSource: modelPick.source } : {}), ...(typeof sessionCost === 'number' ? { sessionCost } : {}), cwd: runCwd, resumed: !!resumeTail, ...(violations.length ? { policy: violations } : {}), ...(budgetHit ? { budget: budgetHit } : {}), ...(run.startedBy ? { startedBy: run.startedBy } : {}), ...(run.account ? { account: run.account } : {}), ...(sandboxRecord ? { sandbox: sandboxRecord } : {}), ...(flow ? { flow } : {}), ...tag }); emit({ type: 'change' });
  });
  return { runId, child };
}

module.exports = { startRun, resumeFor, modelFor, agentText, AGENT_TEXT_MAX, SESSION_LOST_RE, SESSION_MAX_AGE_MS, resolveRunnerCommand, resolveRunnerOutput, agentFor, childEnv, sanitizeDisplay, REMOTE_RUN_ENV, DASHBOARD_RUN_ENV, parseLearnLine, trackChild, stopRuns, isRunning, reconcileRunsOnBoot };
