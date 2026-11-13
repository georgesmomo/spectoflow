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
const agentAccounts = require('../agent-accounts');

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
//
// account (D85): an agent account the online dashboard chose for this run. An API-key account puts its key in THIS child's
// environment, under the variable the agent documents (lib/agent-accounts.js) — a copy, never process.env, never a file, never a
// log; it is gone with the process. A subscription account adds nothing: the CLI on this machine uses whatever it is signed into.
// Only ever for a remote run (the key comes from the server; a local caller has no such account).
function childEnv(remote, account) {
  const env = { ...process.env };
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
function usableSession(root, which, cmdStr, session, cwd) {
  if (!session || typeof session !== 'object' || session.agent !== which || !agentOutput.isSessionId(session.id)) return null;
  const known = adapters.knownAgents().find((a) => a.id === which);
  if (!known || !known.runner || cmdStr !== known.runner || !adapters.canResume(which)) return null;
  if (path.resolve(session.cwd || root) !== path.resolve(cwd || root)) return null;
  const at = Date.parse(session.at);
  if (isFinite(at) && Date.now() - at > SESSION_MAX_AGE_MS) return null;
  return session;
}
// Would a run for `agent` (as startRun would pick it) continue `session`? Lets a caller choose between a compact
// "here is the answer" prompt (resumed) and the full prompt with a hand-off (fresh).
function resumeFor(root, { agent, session, cwd, remote = false } = {}) {
  const cfg = store.readConfig(root);
  const which = agentFor(cfg, agent, remote);
  const cmdStr = resolveRunnerCommand(root, cfg, which, remote ? { remote: true } : undefined);
  return cmdStr ? usableSession(root, which, cmdStr, session, cwd) : null;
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
  for (const child of set) { try { child.kill(); } catch (_) {} }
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
      if (usage) a.usage = usage;
      if (x.sessionId) a.sessionId = x.sessionId;
      if (x.model) a.model = x.model;
    }
    const tool = (a && a.tool) || 'agent';
    if (usage) usageLib.addUsage(rt, tool, usage, a && a.endedAt, { step: x.flow && x.flow.step });
    else if (ok) usageLib.addUnreported(rt, tool, a && a.endedAt);
    if (x.group === 'chat' && !x.flow) {
      rt.sessions = rt.sessions && typeof rt.sessions === 'object' ? rt.sessions : {};
      if (ok && x.sessionId) rt.sessions.chat = { agent: tool, id: x.sessionId, cwd: x.cwd, at: new Date().toISOString(), ...(typeof x.sessionCost === 'number' ? { costUsd: x.sessionCost } : {}) };
      else if (x.resumed || ok) delete rt.sessions.chat; // a resumed run that failed, or a run with no session to keep (a plain-text agent): the next message starts fresh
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
function startRun(root, { prompt, agent, logPrompt = true, display, learn = true, task, cwd, remote = false, profile, session, flow, note, actor, account }, emit) {
  const cfg = store.readConfig(root);
  const which = agentFor(cfg, agent, remote);
  if (remote) learn = false;
  if (account && account.agent !== which) return { error: `This run was given a ${account.agent} account, but it runs ${which}.` };
  const cmdStr = resolveRunnerCommand(root, cfg, which, remote ? { remote: true } : undefined);
  if (!cmdStr) return { error: `No runner configured for "${which}".` };
  const blocked = runnerTrust.blockedMessage(root, which, cmdStr);
  if (blocked) return { error: blocked, untrustedRunner: { agent: which, command: cmdStr } };
  const perm = permissions.forRun({ root, agent: which, command: cmdStr, parts: cmdStr.split(/\s+/).filter(Boolean), mode: cfg.mode, profile, cwd: cwd || root, remote });
  const parts = perm.parts;
  const resumed = usableSession(root, which, cmdStr, session, cwd || root);
  const resumeTail = resumed ? adapters.resumeArgs(which, resumed.id) : null;
  const parser = agentOutput.createParser(resolveRunnerOutput(cfg, which, cmdStr), { priorCostUsd: resumed ? resumed.costUsd : undefined });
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

  const run = { id: runId, tool: which, prompt: p, status: 'running', startedAt: new Date().toISOString(), ...(task ? { task } : {}), ...(perm.applied ? { profile: perm.profile } : {}), ...(resumeTail ? { resumed: true } : {}), ...(flow ? { flow } : {}), ...(remote && actor && actor.userId ? { startedBy: { userId: actor.userId, via: 'online' } } : {}), ...(remote && account ? { account: agentAccounts.publicRef(account) } : {}) };
  const tag = task ? { task } : {};
  runStart(root, run); emit({ type: 'run-start', run, ...tag }); emit({ type: 'change' });

  let child;
  // windowsHide: without it, spawning a .cmd-shimmed CLI (e.g. a global npm install of `claude` on
  // Windows) pops up a real, empty console window on top of the browser — jarring, and pointless
  // since stdout/stderr are already piped and captured below, never read from that window anyway.
  try { child = spawn(parts[0], [...parts.slice(1), ...(resumeTail || []), note ? `${p}\n\n${note}` : p], { cwd: cwd || root, env: childEnv(remote, account), windowsHide: true }); }
  catch (e) {
    runEnd(root, runId, 1, null, null, { group: task ? `task:${task}` : 'chat', flow, resumed: !!resumeTail });
    emit({ type: 'run-line', runId, chunk: 'spawn error: ' + e.message + '\n', ...tag });
    emit({ type: 'run-end', runId, code: 1, ...tag }); emit({ type: 'change' });
    return { runId, spawnError: e.message };
  }
  // End the child's stdin immediately: a child that reads stdin (or a Windows pipe that
  // otherwise keeps 'close' from firing) can't stall the run waiting on input that never comes.
  try { child.stdin && child.stdin.end(); } catch {}
  trackChild(root, child, task ? `task:${task}` : 'chat');

  let askSeen = null; // the last structured question this run put (see lib/ask.js)
  const onLine = (line) => {
    const asked = askLib.parseAskLine(line);
    if (asked) {
      if (!asked.ask) { emit({ type: 'run-line', runId, chunk: line + '\n', ...tag }); return; } // unreadable: shown as plain output
      askSeen = asked.ask;
      const qm = store.appendMessage(root, { role: asked.ask.role || 'agent', kind: 'question', text: asked.ask.question, agent: which, runId, ask: asked.ask });
      emit({ type: 'message', message: qm });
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
    else emit({ type: 'run-line', runId, chunk: line + '\n', ...tag });
  };
  // stdout goes through the agent's output reader (plain text for most agents); stderr is always plain text.
  const out = makeFeeder((l) => { for (const t of parser.line(l)) onLine(t); }), err = makeFeeder(onLine);
  child.stdout && child.stdout.on('data', (d) => out.feed(d));
  child.stderr && child.stderr.on('data', (d) => err.feed(d));
  child.on('error', (e) => emit({ type: 'run-line', runId, chunk: 'error: ' + e.message + '\n', ...tag }));
  child.on('close', (code, signal) => {
    out.flush(); err.flush();
    const usage = parser.usage();
    const sessionId = parser.sessionId(), model = parser.model();
    const sessionCost = parser.sessionCost();
    runEnd(root, runId, code, signal, usage, { sessionId, model, sessionCost: typeof sessionCost === 'number' ? sessionCost : (resumed && typeof resumed.costUsd === 'number' ? resumed.costUsd : undefined), cwd: cwd || root, resumed: !!resumeTail, group: task ? `task:${task}` : 'chat', flow, ask: askSeen });
    const sm = store.appendMessage(root, { role: which, kind: 'status', text: signal ? 'stopped' : `finished (exit ${code})`, agent: which, runId });
    emit({ type: 'message', message: sm });
    emit({ type: 'run-end', runId, code, ...(usage ? { usage } : {}), ...(sessionId ? { sessionId } : {}), ...(model ? { model } : {}), ...(typeof sessionCost === 'number' ? { sessionCost } : {}), cwd: cwd || root, resumed: !!resumeTail, ...tag }); emit({ type: 'change' });
  });
  return { runId, child };
}

module.exports = { startRun, resumeFor, SESSION_MAX_AGE_MS, resolveRunnerCommand, resolveRunnerOutput, agentFor, childEnv, sanitizeDisplay, REMOTE_RUN_ENV, parseLearnLine, trackChild, stopRuns, isRunning, reconcileRunsOnBoot };
