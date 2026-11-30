'use strict';
/*
 * Turns a browser's HTTP request into an `op` frame for the owning machine, and a machine's upward
 * frames into what a browser sees: the same ROUTES table the local hub uses (lib/dashboard/routes.js),
 * so the online HTTP surface stays identical to the local one by construction (spec §2). Never
 * requires ops.js — this process executes nothing itself.
 */
const crypto = require('crypto');
const { findRoute } = require('../../lib/dashboard/routes');
const { resolveRunAccount } = require('./accounts-resolve');
const { dayOf, monthOf } = require('./models/budgets');

const REPLY_TIMEOUT_MS = Number(process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS) || 30000;

// Every op's required permission — the same 20 op names lib/dashboard/routes.js's ROUTES table
// defines (server/src/relay.js never hardcodes a second copy of that table; this maps each of ITS
// names to the ONE permission that gates it, kept in sync with routes.js by the fact that an
// unrecognized op name below fails closed — see checkAccess's `required` lookup).
// The second brain's `brain.*` routes are deliberately NOT listed: they are the machine owner's personal
// data, never a project's, so they must fail closed here for everyone, the project owner included.
const OP_PERMISSIONS = {
  'project.read': 'project.read', 'agentfile.read': 'project.read', 'files.tree': 'project.read', 'files.read': 'project.read',
  'files.write': 'project.write', 'files.mkdir': 'project.write', 'task.add': 'project.write', 'task.update': 'project.write',
  'task.comment': 'project.write', 'task.validate': 'project.write', 'workflow.toggle': 'project.write', 'workflow.suggest': 'project.read', 'models.list': 'project.read', 'workflow.apply': 'project.write', 'run.stop': 'project.write',
  'chat.clear': 'project.write', 'chat.history': 'project.read', 'costs.runs': 'project.read',
  // Everything that starts an agent needs project.run_agents (D85) — separate from project.write, so a role can edit tasks and files
  // without being able to spend an agent account.
  'run.start': 'project.run_agents', 'chat.summarize': 'project.run_agents',
  'orchestrate.start': 'project.run_agents', 'orchestrate.approve': 'project.run_agents', 'orchestrate.resume': 'project.run_agents', 'ask.answer': 'project.run_agents',
  // Delivering from the online dashboard (D86): its own permission, audited with the actor. The machine decides what may be delivered
  // (an ssh environment, or compose on a team runner, and only when the owner allowed remote runs: lib/dashboard/ops.js).
  'deliver.run': 'project.deliver',
  'settings.save': 'project.manage_settings',
  'attention.add': 'project.write', 'attention.promote': 'project.write', 'attention.update': 'project.write', 'attention.remove': 'project.write',
  // The project memory is the project's; `memory.move` is not listed (it touches the owner's second brain).
  // A task worked on in isolation (D79); `worktree.merge` and `worktree.pr` are not listed: they change the owner's
  // branches or push from their machine.
  'worktree.start': 'project.run_agents', 'worktree.feedback': 'project.run_agents', 'worktree.diff': 'project.read', 'worktree.stop': 'project.write', 'worktree.discard': 'project.write',
  'memory.read': 'project.read', 'memory.add': 'project.write', 'memory.update': 'project.write', 'memory.remove': 'project.write', 'memory.confirm': 'project.write',
};
// The ops that START an agent: the relay picks the agent account the run uses (accounts-resolve.js) and hands it to the machine.
const RUN_OPS = new Set(['run.start', 'chat.summarize', 'orchestrate.start', 'orchestrate.resume', 'ask.answer', 'worktree.start', 'worktree.feedback']);
// What a machine reports of a finished run → a ledger entry (D87), or null when it says nothing a budget could count. `src` is a `run-end`
// event or a run record from a snapshot; ids are plain tokens or dropped, numbers are numbers or dropped.
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
function ledgerEntry(src) {
  if (!src || typeof src !== 'object') return null;
  const u = src.usage;
  if (!u || typeof u !== 'object') return null;
  const n = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
  const runId = typeof (src.runId || src.id) === 'string' ? String(src.runId || src.id).slice(0, 60) : null;
  if (!runId) return null;
  return {
    runId, at: src.endedAt || src.at || undefined,
    actorUserId: src.startedBy && ID_RE.test(String(src.startedBy.userId || '')) ? String(src.startedBy.userId) : null,
    accountId: src.account && ID_RE.test(String(src.account.id || '')) ? String(src.account.id) : null,
    agent: typeof (src.agent || src.tool) === 'string' ? String(src.agent || src.tool).slice(0, 30) : null,
    model: typeof (src.model || u.model) === 'string' ? String(src.model || u.model).slice(0, 100) : null,
    costUsd: typeof u.costUsd === 'number' && isFinite(u.costUsd) && u.costUsd >= 0 ? u.costUsd : null, costEstimated: !!u.costEstimated,
    tokens: n(u.inputTokens) + n(u.outputTokens) + n(u.cacheReadTokens) + n(u.cacheCreationTokens),
    status: typeof src.status === 'string' ? src.status : (src.code === 0 ? 'done' : undefined),
  };
}
const FINISHED = new Set(['done', 'failed', 'stopped', 'interrupted']);

// The agent a remote run uses is always the project's configured one (lib/dashboard/runner.js agentFor): read it from the cached snapshot.
function agentOf(row) {
  try {
    const cfg = row && row.last_snapshot ? JSON.parse(row.last_snapshot).config : null;
    return (cfg && typeof cfg.agent === 'string' && cfg.agent) || 'claude';
  } catch (_) { return 'claude'; }
}
// What the audit log keeps of an op: a short target and a few harmless facts — never a file's content or a prompt.
function summarizeOp(op, args) {
  const a = args && typeof args === 'object' ? args : {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
  if (op === 'files.write') return { target: str(a.path), detail: { bytes: typeof a.content === 'string' ? a.content.length : 0 } };
  if (op === 'files.mkdir') return { target: str(a.path) };
  if (op === 'task.add') return { target: str(a.title) };
  if (op === 'workflow.toggle') return { target: str(a.name) };
  if (op === 'settings.save') return { detail: { keys: Object.keys(a).slice(0, 30) } };
  if (op === 'run.start') return { detail: { promptChars: typeof a.prompt === 'string' ? a.prompt.length : 0 } };
  if (op === 'orchestrate.start') return { detail: { requestChars: typeof a.request === 'string' ? a.request.length : 0 } };
  if (op === 'orchestrate.approve') return { detail: { decision: str(a.decision) } };
  if (op === 'deliver.run') return { target: str(a.env) };
  if (a.id !== undefined) return { target: str(String(a.id)) };
  return {};
}

function registerRelay(app, { db, registry, vault, audit }) {
  const pending = new Map();        // reqId -> {resolve,timer,machineId} — a reply is only honoured from machineId
  const sse = new Map();            // serverId -> Set<reply.raw>
  const sseBySession = new Map();   // sessionId -> Set<reply.raw> — closed the moment the session is revoked
  const localIdOf = new Map();      // serverId -> {machineId, localId}
  const chains = new Map();         // machineId -> tail promise of its frame-processing chain

  function fanoutSSE(serverId, obj) {
    const set = sse.get(serverId);
    if (!set) return;
    const line = 'data: ' + JSON.stringify(obj) + '\n\n';
    for (const res of set) res.write(line);
  }

  // registerConnector (connector.js) calls onFrame(machineId, frame) once per frame WITHOUT awaiting
  // it, so a `hello` immediately followed by a `snapshot` (the common real-world case — announce the
  // project, then push its current state) would otherwise
  // race: the snapshot's lookup of the just-announced project could run before the hello's own
  // await chain has registered it. Serialize per machine so each frame is fully processed, in
  // arrival order, before the next one starts — regardless of whether the caller awaits.
  //
  // safeProcessFrame() never rejects: if a frame's processing throws (e.g. a transient DB error),
  // that must not (a) block subsequent frames from that machine from still being processed, and —
  // just as importantly — (b) leave a rejected promise at the tail of the chain with nothing ever
  // attached to it. (b) matters because nothing ever calls .then()/.catch() on the chain's own tail
  // once a machine goes quiet (onFrame's caller in connector.js doesn't await it either), so a bare
  // rejection there would surface as an unhandled promise rejection — which crashes the whole
  // process under Node's default --unhandled-rejections=throw, taking down every connected machine
  // and browser tab, not just the one whose frame failed. Catching inside safeProcessFrame (so the
  // chain itself only ever resolves) closes that hole without changing the ordering guarantee above.
  function onFrame(machineId, frame) {
    const prev = chains.get(machineId) || Promise.resolve();
    const next = prev.then(() => safeProcessFrame(machineId, frame));
    chains.set(machineId, next);
    return next;
  }

  async function safeProcessFrame(machineId, frame) {
    try { await processFrame(machineId, frame); }
    catch (e) { console.error(`relay: error processing ${frame.type} frame from machine ${machineId}:`, e); }
  }

  async function processFrame(machineId, frame) {
    if (frame.type === 'hello') {
      registry.entry(machineId).runner = frame.runner === true; // a team runner (SPECTOFLOW_RUNNER=1) — the only machine that accepts `provision`
      const seen = new Set();
      for (const p of frame.projects || []) {
        const row = await db.upsertProject({ machineId, localId: p.localId, name: p.name, kind: p.kind || 'spectoflow' });
        await db.setPublished(row.id, true); // a project sent in `hello` is, by construction, published
        // First publish only: the machine's owning account becomes this project's protected Owner
        // member. Idempotent — upsertProject/hello re-run on every reconnect, so only insert once.
        if (!(await db.getProjectOwnerUserId(row.id))) {
          const machine = await db.knex('machines').where({ id: machineId }).first();
          if (machine && machine.owner_user_id) {
            await db.addProjectMember(row.id, machine.owner_user_id, db.SYSTEM_ROLE_IDS.OWNER);
          } else {
            // Diagnostic-only: this project has no Owner member and never will until its machine
            // gets an owner_user_id — resulting in every /api/* call 404ing as "Unknown project."
            // for everyone, with nothing else in the logs to explain why. Should not happen in
            // practice (createMachine always takes an ownerUserId) but a stale/hand-edited row could
            // hit this, and it would otherwise be completely undiagnosable.
            app.log.warn(`project "${row.id}" (${p.name}) was published but its machine "${machineId}" has no owner_user_id — no Owner member was created, so this project will answer 404 to everyone.`);
          }
        }
        localIdOf.set(row.id, { machineId, localId: p.localId });
        seen.add(p.localId);
        registry.entry(machineId).projects = registry.entry(machineId).projects || new Map();
        registry.entry(machineId).projects.set(p.localId, { serverId: row.id, name: p.name, kind: p.kind, stats: p.stats || null });
      }
      // A project that was published before but is absent from this hello (unpublished, or the
      // machine no longer has it) is marked unpublished here — its row and last snapshot are kept.
      for (const row of await db.listPublishedByMachine(machineId)) if (!seen.has(row.local_id)) await db.setPublished(row.id, false);
      return;
    }
    const known = registry.entry(machineId).projects && registry.entry(machineId).projects.get(frame.p);
    if (frame.type === 'event') {
      if (!known) return; // unannounced localId — dropped, never stored/fanned out (spec §2 ordering note)
      const ev = frame.event;
      if (ev && ev.type === 'run-end') {
        // What the run cost goes to the project's ledger (D87) — and who started it and on which account stays on the server: the copy browsers get has neither.
        const entry = ledgerEntry(ev);
        if (entry) await db.recordUsage({ projectId: known.serverId, ...entry });
        const { startedBy, account, ...pub } = ev; // eslint-disable-line no-unused-vars
        fanoutSSE(known.serverId, pub);
        return;
      }
      fanoutSSE(known.serverId, ev);
      return;
    }
    if (frame.type === 'snapshot') {
      if (!known) return;
      // A snapshot carries the machine's last run records: whatever its events did not already tell (a run that ended while it was
      // offline) is added to the ledger — (project, run) is unique, so nothing is counted twice.
      const runs = frame.project && frame.project.runtime && Array.isArray(frame.project.runtime.agents) ? frame.project.runtime.agents.slice(-100) : [];
      for (const r of runs) {
        if (!r || !FINISHED.has(r.status)) continue;
        const entry = ledgerEntry(r);
        if (entry) await db.recordUsage({ projectId: known.serverId, ...entry });
      }
      await db.saveSnapshot(known.serverId, frame.project);
      const cached = registry.entry(machineId).projects.get(frame.p);
      if (cached) cached.stats = statsOf(frame.project);
      fanoutSSE(known.serverId, { type: 'change' });
      return;
    }
    if (frame.type === 'reply') {
      const p = pending.get(frame.reqId);
      if (!p) return;
      // Only the machine the op was sent to may answer it: any other connected machine knowing or
      // guessing a reqId must not be able to forge another user's response.
      if (p.machineId !== machineId) return;
      pending.delete(frame.reqId); clearTimeout(p.timer);
      p.resolve(frame);
    }
  }
  function statsOf(project) {
    if (!project || !Array.isArray(project.plans)) return null;
    let total = 0, done = 0;
    for (const pl of project.plans) for (const ph of pl.phases || []) for (const t of ph.tasks || []) { total++; if (t.status === 'done') done++; }
    return { total, done };
  }

  // machineId/localId never change for a given serverId once assigned, so those are safe to cache
  // forever — but `published` can flip at any time (an unpublish must take effect immediately, not
  // just for calls that happen to miss the cache), so it is always re-read fresh from the DB rather
  // than memoized alongside the rest of the row.
  async function ownerOf(serverId) {
    const cached = localIdOf.get(serverId);
    if (cached) {
      const row = await db.findProject(serverId);
      if (!row) return null;
      return { ...cached, published: row.published };
    }
    const row = await db.findProject(serverId);
    if (!row) return null;
    const found = { machineId: row.machine_id, localId: row.local_id };
    localIdOf.set(serverId, found);
    return { ...found, published: row.published };
  }
  function sendOp(machineId, frame) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(frame.reqId); resolve({ timedOut: true }); }, REPLY_TIMEOUT_MS);
      pending.set(frame.reqId, { resolve, timer, machineId });
      const delivered = registry.send(machineId, frame);
      if (!delivered) { clearTimeout(timer); pending.delete(frame.reqId); resolve({ offline: true }); }
    });
  }

  // The server's own calls to a machine (D86: provision a runner, push a branch, sync): a frame the server builds itself, never
  // one a browser caused through the ROUTES table. → { result } | { error: {status,message} } | { offline } | { timedOut }.
  async function callMachine(machineId, frame) {
    const reqId = crypto.randomUUID();
    const out = await sendOp(machineId, { ...frame, reqId });
    return out.error || out.offline || out.timedOut ? out : { result: out.result === undefined ? {} : out.result };
  }

  // Budgets (D87): may a run start on this project, on this agent account? → { refuse: { scope, metric, message, limit, spent } } or
  // { frame: { perRunUsd?, remainingUsd?, remainingTokens? } | null } — the room that is left, which the machine turns into a cap for the
  // run (it stops the agent mid-run when it is crossed). The project's ceilings apply to every run; an account's, to the runs on it.
  async function budgetVerdict(serverId, account) {
    const b = await db.getBudgets(serverId);
    const scopes = [{ label: 'project', limits: b.project, accountId: null }];
    if (account && b.accounts[account.id]) scopes.push({ label: `account "${account.label || account.id}"`, limits: b.accounts[account.id], accountId: account.id });
    const now = Date.now(), day = dayOf(now), month = monthOf(now);
    const frame = {};
    const tighter = (k, v) => { if (frame[k] === undefined || v < frame[k]) frame[k] = v; };
    for (const s of scopes) {
      if (!s.limits) continue;
      const refuse = (metric, limit, spent, window) => ({ refuse: { scope: s.accountId ? 'account' : 'project', accountId: s.accountId, metric, limit, spent, window, message: `${s.label} ${window} ${metric === 'usd' ? 'budget' : 'token budget'} reached (${metric === 'usd' ? '$' + spent.toFixed(2) + ' of $' + limit.toFixed(2) : Math.round(spent) + ' of ' + Math.round(limit) + ' tokens'})` } });
      if (s.limits.perRunUsd !== null) tighter('perRunUsd', s.limits.perRunUsd);
      const needDay = s.limits.perDayUsd !== null || s.limits.perDayTokens !== null, needMonth = s.limits.perMonthUsd !== null || s.limits.perMonthTokens !== null;
      const d = needDay ? await db.sumUsage(serverId, { day, accountId: s.accountId }) : null;
      const m = needMonth ? await db.sumUsage(serverId, { month, accountId: s.accountId }) : null;
      if (s.limits.perDayUsd !== null) { if (d.usd >= s.limits.perDayUsd) return refuse('usd', s.limits.perDayUsd, d.usd, 'daily'); tighter('remainingUsd', s.limits.perDayUsd - d.usd); }
      if (s.limits.perMonthUsd !== null) { if (m.usd >= s.limits.perMonthUsd) return refuse('usd', s.limits.perMonthUsd, m.usd, 'monthly'); tighter('remainingUsd', s.limits.perMonthUsd - m.usd); }
      if (s.limits.perDayTokens !== null) { if (d.tokens >= s.limits.perDayTokens) return refuse('tokens', s.limits.perDayTokens, d.tokens, 'daily'); tighter('remainingTokens', s.limits.perDayTokens - d.tokens); }
      if (s.limits.perMonthTokens !== null) { if (m.tokens >= s.limits.perMonthTokens) return refuse('tokens', s.limits.perMonthTokens, m.tokens, 'monthly'); tighter('remainingTokens', s.limits.perMonthTokens - m.tokens); }
    }
    return { frame: Object.keys(frame).length ? frame : null };
  }
  // The same check as a reply to the browser: 402 with the reason, written to the audit log.
  async function refuseOverBudget(req, reply, serverId, opName, verdict, extra) {
    await audit.record(req, { action: 'run.refused', projectId: serverId, target: opName, detail: { reason: 'budget-exceeded', scope: verdict.refuse.scope, metric: verdict.refuse.metric, window: verdict.refuse.window, limit: verdict.refuse.limit, spent: verdict.refuse.spent, ...(verdict.refuse.accountId ? { account: verdict.refuse.accountId } : {}), ...(extra || {}) } });
    return reply.code(402).send({ error: `budget-exceeded: ${verdict.refuse.message}. A project admin can raise it.`, budget: { scope: verdict.refuse.scope, metric: verdict.refuse.metric } });
  }

  // Resolves to exactly one of 'ok' | 'forbidden' | 'not-member'. A real member missing the specific
  // permission an op requires is 'forbidden' (403) — a real, distinguishable account with the wrong
  // role. Someone who isn't a member at all is 'not-member' (404) — indistinguishable from an
  // unpublished/nonexistent project, matching C1's existing pattern for unpublished projects, UNLESS
  // they hold platform.view_all_projects, which grants read-only ('project.read' only) visibility
  // regardless of membership.
  async function checkAccess(userId, serverId, requiredPermission) {
    const perms = await db.resolveProjectPermissions(userId, serverId);
    if (perms.has(requiredPermission)) return 'ok';
    if (perms.size > 0) return 'forbidden';
    // platform.view_all_projects makes a non-member's presence on this project visible/real (not
    // 'not-member'/404) even for a non-read op — they just lack that op's specific permission, so a
    // write is 'forbidden' (403), same as a real member with the wrong role would get.
    if (await db.hasPlatformPermission(userId, 'platform.view_all_projects')) return requiredPermission === 'project.read' ? 'ok' : 'forbidden';
    return 'not-member';
  }

  app.get('/api/hub/projects', async (req) => {
    const rows = await db.listPublishedProjectsForUser(req.user.id);
    const projects = await Promise.all(rows.map(async (r) => {
      const m = await db.knex('machines').where({ id: r.machine_id }).first();
      const st = registry.status(r.machine_id);
      const cached = registry.entry(r.machine_id).projects && registry.entry(r.machine_id).projects.get(r.local_id);
      return { id: r.id, name: r.name, kind: r.kind, machine: m ? m.name : 'unknown', online: st.connected, lastSeen: st.lastSeen, stats: (cached && cached.stats) || null, lastOpened: r.snapshot_at || r.created_at, groupId: r.group_id || null };
    }));
    return { mode: 'remote', projects };
  });

  app.get('/api/events', async (req, reply) => {
    const serverId = req.query.p;
    const owner = serverId && await ownerOf(serverId);
    // An unpublished project (or one that never existed) is indistinguishable to the caller — both
    // 404 as "Unknown project.", so unpublishing takes a cached serverId out of circulation for SSE
    // exactly like reads below, not just for writes.
    if (!owner || !owner.published) return reply.code(404).send({ error: 'Unknown project.' });
    const access = await checkAccess(req.user.id, serverId, 'project.read');
    if (access === 'not-member') return reply.code(404).send({ error: 'Unknown project.' });
    if (access === 'forbidden') return reply.code(403).send({ error: 'You do not have permission to view this project.' });
    // reply.raw bypasses Fastify's onSend hook, so the security headers are added by hand here.
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...app.securityHeaders });
    reply.raw.write('data: ' + JSON.stringify({ type: 'hello' }) + '\n\n');
    if (!sse.has(serverId)) sse.set(serverId, new Set());
    sse.get(serverId).add(reply.raw);
    if (req.sessionId) {
      if (!sseBySession.has(req.sessionId)) sseBySession.set(req.sessionId, new Set());
      sseBySession.get(req.sessionId).add(reply.raw);
    }
    req.raw.on('close', () => {
      const set = sse.get(serverId); if (set) set.delete(reply.raw);
      const bySession = sseBySession.get(req.sessionId); if (bySession) { bySession.delete(reply.raw); if (!bySession.size) sseBySession.delete(req.sessionId); }
    });
    return reply;
  });

  // Logging out, changing the password or revoking a device must cut that session's live event
  // streams at once — a revoked cookie must not keep receiving a project's events.
  const onSessionRevoked = (sessionId) => {
    const set = sseBySession.get(sessionId);
    if (!set) return;
    for (const res of [...set]) { try { res.end(); } catch (_) { /* already closed */ } }
    sseBySession.delete(sessionId);
  };
  db.events.on('session-revoked', onSessionRevoked);
  app.addHook('onClose', (_i, done) => { db.events.off('session-revoked', onSessionRevoked); done(); });

  app.all('/api/*', async (req, reply) => {
    if (req.raw.url.startsWith('/api/hub/') || req.raw.url.startsWith('/api/events')) return reply.callNotFound();
    const serverId = req.query.p;
    const owner = serverId && await ownerOf(serverId);
    // An unpublished project must 404 exactly like an unknown one, for every op including
    // `project.read`'s cache-only special case below — otherwise unpublishing would stop a project
    // from being listed in /api/hub/projects while its last-known snapshot stayed readable forever
    // to anyone who still has (or guesses) its serverId.
    if (!owner || !owner.published) return reply.code(404).send({ error: 'Unknown project.' });
    const route = findRoute(req.method, req.raw.url.split('?')[0]);
    if (!route) return reply.callNotFound();
    const [, , opName, argsFn] = route;
    const required = OP_PERMISSIONS[opName];
    if (!required) return reply.callNotFound(); // unrecognized op — fail closed, never silently allow
    const access = await checkAccess(req.user.id, serverId, required);
    if (access === 'not-member') return reply.code(404).send({ error: 'Unknown project.' });
    if (access === 'forbidden') return reply.code(403).send({ error: 'You do not have permission to do that on this project.' });
    const u = new URL(req.raw.url, 'http://x');
    const args = argsFn(u, req.body || {}, u.pathname);
    const st = registry.status(owner.machineId);
    // project.read always answers from the stored snapshot — never a live round trip — so a browser
    // opening a project doesn't have to wait out a full round trip (and possibly the reply timeout)
    // just to read data that a `snapshot` frame already delivered. Writes still go live below, and
    // correctly time out (504) if the machine never answers.
    if (opName === 'project.read') {
      const row = await db.findProject(serverId);
      const snapshot = row && row.last_snapshot ? JSON.parse(row.last_snapshot) : {};
      // The repository linked to this project (D86): what the shared dashboard needs to offer "open a pull request".
      const link = await db.getProjectRepo(serverId);
      const perms = link ? await db.resolveProjectPermissions(req.user.id, serverId) : null;
      const repo = link ? { provider: link.provider, fullName: link.fullName, webUrl: link.webUrl, defaultBranch: link.defaultBranch, canPr: perms.has('project.write') } : undefined;
      // The team's own budget for this project (D87), next to what the machine reports: the ceilings, and what the ledger says was spent.
      const sb = await serverBudgetView(serverId, req.user.id);
      return { ...snapshot, online: st.connected, lastSeen: st.lastSeen, ...(repo ? { repo } : {}), ...(sb ? { serverBudget: sb } : {}) };
    }
    if (!st.connected) return reply.code(503).send({ error: `${owner.localId} is offline (last seen ${st.lastSeen || 'never'}).` });
    const audited = required !== 'project.read';
    const note = (status, extra) => {
      if (!audited) return null;
      const s = summarizeOp(opName, args);
      return audit.record(req, { action: 'op.' + opName, projectId: serverId, target: s.target, detail: { status, ...(s.detail || {}), ...extra } });
    };

    // An op that starts an agent runs on an agent account: the member's own or one shared on the project (accounts-resolve.js).
    // The machine gets a reference — and, for an API key, the key itself, decrypted only now, on the authenticated machine
    // socket. The browser never sees it.
    let ref = null, account = null, source = null, agent = null, budgetFrame = null;
    // Approving a gate lets the next step's agent run: it answers to the project's budget too (cancelling does not).
    if (opName === 'orchestrate.approve' && args.decision !== 'cancel') {
      const verdict = await budgetVerdict(serverId, null);
      if (verdict.refuse) return refuseOverBudget(req, reply, serverId, opName, verdict);
      budgetFrame = verdict.frame;
    }
    if (RUN_OPS.has(opName)) {
      const row = await db.findProject(serverId);
      agent = agentOf(row);
      const picked = await resolveRunAccount(db, { userId: req.user.id, project: row, agent });
      if (!picked.ok) {
        await audit.record(req, { action: 'run.refused', projectId: serverId, target: opName, detail: { agent, reason: 'agent accounts policy', status: picked.status } });
        return reply.code(picked.status).send({ error: picked.error });
      }
      account = picked.account; source = picked.source;
      // Budgets come before anything is decrypted: a run over the project's (or this account's) budget does not start.
      const verdict = await budgetVerdict(serverId, account);
      if (verdict.refuse) return refuseOverBudget(req, reply, serverId, opName, verdict, { agent });
      budgetFrame = verdict.frame;
      if (account) {
        ref = { id: account.id, kind: account.kind, agent: account.agent };
        if (account.kind === 'api_key') {
          try { ref.secret = vault.decrypt(await db.getSecretEnvelope(account.id), 'agent-account', account.id); }
          catch (e) {
            app.log.warn({ accountId: account.id, code: e.code }, 'relay: an agent account key could not be opened');
            await audit.record(req, { action: 'run.refused', projectId: serverId, target: opName, detail: { agent, account: account.id, reason: 'secret unreadable', code: e.code } });
            return reply.code(409).send({ error: 'The key of the account this run would use cannot be read by the server (the vault key may have changed). Its owner should add it again.' });
          }
        }
      }
    }
    const runNote = RUN_OPS.has(opName) ? { agent, account: account ? { id: account.id, kind: account.kind, source } : 'machine login' } : {};

    const reqId = crypto.randomUUID(); // unguessable: replies are matched on it (and on the machine)
    const result = await sendOp(owner.machineId, { type: 'op', reqId, p: owner.localId, op: opName, args, actor: { userId: req.user.id }, ...(ref ? { account: ref } : {}), ...(budgetFrame ? { budget: budgetFrame } : {}) });
    if (result.timedOut) { await note(504, runNote); return reply.code(504).send({ error: 'The machine did not respond in time.' }); }
    if (result.offline) { await note(503, runNote); return reply.code(503).send({ error: `${owner.localId} is offline.` }); }
    if (result.error) { await note(result.error.status || 500, runNote); return reply.code(result.error.status || 500).send({ error: result.error.message }); }
    if (account) db.touchAccountUsed(account.id).catch(() => {});
    await note(200, runNote);
    return result.result === undefined ? {} : result.result;
  });

  // For project.read: the team's budgets on this project and what was spent (UTC day and month) — null when there is nothing to show.
  async function serverBudgetView(serverId, userId) {
    const b = await db.getBudgets(serverId);
    const perms = await db.resolveProjectPermissions(userId, serverId);
    const has = !!b.project || Object.keys(b.accounts).length > 0;
    if (!has && !perms.has('project.manage_budgets')) return null;
    const now = Date.now();
    const day = await db.sumUsage(serverId, { day: dayOf(now) }), month = await db.sumUsage(serverId, { month: monthOf(now) });
    return { limits: b.project, accounts: Object.keys(b.accounts).length, spent: { day, month }, canManage: perms.has('project.manage_budgets'), url: `/projects/${serverId}/budgets` };
  }

  // Read-only access to a project's cached config, gated by the exact same check the `/api/*`
  // catch-all above applies to `project.read` (owner.published + checkAccess(..., 'project.read')) —
  // used by app.js's page route to decide what design to stamp into the served HTML without ever
  // exposing a project's real cached snapshot to a caller who couldn't read it via the API either.
  // Returns null (never throws) for a nonexistent/unpublished/not-visible project — indistinguishable
  // from an unregistered id, on purpose.
  async function getVisibleConfig(userId, serverId) {
    if (!serverId) return null;
    const owner = await ownerOf(serverId);
    if (!owner || !owner.published) return null;
    const access = await checkAccess(userId, serverId, 'project.read');
    if (access !== 'ok') return null;
    const row = await db.findProject(serverId);
    const snapshot = row && row.last_snapshot ? JSON.parse(row.last_snapshot) : null;
    return (snapshot && snapshot.config) || {};
  }

  return { onFrame, getVisibleConfig, callMachine };
}

module.exports = { registerRelay };
