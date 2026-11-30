'use strict';
/*
 * The dashboard's HTTP route table — method + path → op name + args extraction — with NO reference
 * to ops.js. Two consumers share it: handlers.js (local hub, calls ops directly) and the online
 * relay server (server/src/relay.js), which turns the same rows into `op` frames sent to the machine.
 * Keeping it dependency-free is what lets the server require it without loading ops.js (which
 * would drag in the runner, the orchestrator, agent detection… none of which exist server-side).
 */
const seg = (p, i) => decodeURIComponent(p.split('/')[i] || '');
const q = (u, k) => u.searchParams.get(k) || '';
// [method, matcher, op, args(u, body, pathname)]
const ROUTES = [
  ['GET', '/api/project', 'project.read', () => ({})],
  ['GET', '/api/agentfile', 'agentfile.read', (u) => ({ path: q(u, 'path') })],
  ['GET', '/api/files/tree', 'files.tree', () => ({})],
  ['GET', '/api/files/read', 'files.read', (u) => ({ path: q(u, 'path') })],
  ['POST', '/api/files/write', 'files.write', (_u, b) => b],
  ['POST', '/api/files/mkdir', 'files.mkdir', (_u, b) => b],
  ['POST', '/api/task', 'task.add', (_u, b) => b],
  ['PATCH', /^\/api\/task\/[^/]+$/, 'task.update', (_u, b, p) => ({ id: seg(p, 3), patch: b })],
  ['POST', /^\/api\/task\/[^/]+\/comment$/, 'task.comment', (_u, b, p) => ({ id: seg(p, 3), text: b.text, action: b.action })],
  ['POST', /^\/api\/task\/[^/]+\/validate$/, 'task.validate', (_u, b, p) => ({ id: seg(p, 3), decision: b.decision, comment: b.comment })],
  ['POST', '/api/workflow/toggle', 'workflow.toggle', (_u, b) => b],
  ['GET', '/api/workflow/suggest', 'workflow.suggest', () => ({})],
  ['POST', '/api/workflow/apply', 'workflow.apply', (_u, b) => b],
  ['POST', '/api/run', 'run.start', (_u, b) => b],
  ['POST', '/api/run/stop', 'run.stop', () => ({})],
  // Local only (reads this machine's agent transcripts): the Costs tab's terminal sessions, read now.
  ['POST', '/api/costs/refresh', 'costs.refresh', () => ({})],
  // The Costs tab's run history, a page at a time (D99b): read-only, relayed with project.read.
  ['GET', '/api/costs/runs', 'costs.runs', (u) => ({ offset: Number(q(u, 'offset')) || 0, limit: Number(q(u, 'limit')) || undefined })],
  // A task worked on in isolation (D79). merge and pr are local only — absent from server/src/relay.js.
  ['POST', /^\/api\/task\/[^/]+\/isolate$/, 'worktree.start', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['POST', /^\/api\/task\/[^/]+\/isolate\/feedback$/, 'worktree.feedback', (_u, b, p) => ({ id: seg(p, 3), text: b.text })],
  ['GET', /^\/api\/task\/[^/]+\/isolate\/diff$/, 'worktree.diff', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['POST', /^\/api\/task\/[^/]+\/isolate\/stop$/, 'worktree.stop', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['POST', /^\/api\/task\/[^/]+\/isolate\/discard$/, 'worktree.discard', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['POST', /^\/api\/task\/[^/]+\/isolate\/merge$/, 'worktree.merge', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['POST', /^\/api\/task\/[^/]+\/isolate\/pr$/, 'worktree.pr', (_u, _b, p) => ({ id: seg(p, 3) })],
  // Delivery (D83) — local only, absent from server/src/relay.js's OP_PERMISSIONS (deploying online is phase 6).
  ['POST', '/api/deliver', 'deliver.run', (_u, b) => b],
  ['POST', '/api/chat/summarize', 'chat.summarize', (_u, b) => b],
  ['POST', '/api/meeting/generate', 'meeting.generate', (_u, b) => b],
  ['POST', '/api/chat/clear', 'chat.clear', () => ({})],
  // Older chat messages, a page at a time (D98a): read-only, relayed with project.read.
  ['GET', '/api/chat/history', 'chat.history', (u) => ({ before: q(u, 'before'), limit: Number(q(u, 'limit')) || undefined })],
  ['POST', '/api/orchestrate', 'orchestrate.start', (_u, b) => b],
  ['POST', '/api/orchestrate/resume', 'orchestrate.resume', () => ({})],
  ['POST', '/api/orchestrate/approve', 'orchestrate.approve', (_u, b) => b],
  // The gate of a run the user's agent started with `spectoflow next` (D90) — local only, a browser click only.
  ['POST', '/api/flow/approve', 'flow.approve', (_u, b) => b],
  ['POST', '/api/follow/bring', 'follow.bring', (_u, b) => b],
  // The Run button (D98c) and the Connections tab — local only, a browser click only; absent from server/src/relay.js's OP_PERMISSIONS.
  ['POST', '/api/command/offer', 'command.offer', (_u, b) => b],
  ['POST', '/api/command/run', 'command.run', (_u, b) => b],
  ['POST', '/api/command/escalate', 'command.escalate', (_u, b) => b],
  ['GET', '/api/connections', 'connections.status', (u) => ({ refresh: q(u, 'refresh') === '1' })],
  ['GET', '/api/repo', 'repo.status', () => ({})],
  ['POST', '/api/repo/create', 'repo.create', (_u, b) => b],
  ['POST', '/api/repo/commit', 'repo.commit', (_u, b) => b],
  ['GET', '/api/ci', 'ci.detect', (u) => ({ provider: q(u, 'provider') || undefined })],
  ['POST', '/api/ci/write', 'ci.write', (_u, b) => b],
  ['POST', '/api/secret/set', 'secret.set', (_u, b) => b],
  // A structured question (D84): the answer to the one a step or the last chat run ended on.
  ['POST', '/api/ask/answer', 'ask.answer', (_u, b) => b],
  ['POST', '/api/settings', 'settings.save', (_u, b) => b],
  // Which models an agent can be given (D97a): read-only; the relay answers from the static list and the cache only.
  ['GET', '/api/models', 'models.list', (u) => ({ agent: q(u, 'agent'), refresh: q(u, 'refresh') === '1' })],
  // Local only — deliberately absent from server/src/relay.js's OP_PERMISSIONS (D76, D77).
  ['POST', '/api/project/update', 'project.update', () => ({})],
  ['POST', '/api/runners/trust', 'runners.trust', (_u, b) => b],
  ['POST', '/api/attention', 'attention.add', (_u, b) => b],
  ['POST', /^\/api\/attention\/[^/]+\/promote$/, 'attention.promote', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['PATCH', /^\/api\/attention\/[^/]+$/, 'attention.update', (_u, b, p) => ({ id: seg(p, 3), patch: b })],
  ['DELETE', /^\/api\/attention\/[^/]+$/, 'attention.remove', (_u, _b, p) => ({ id: seg(p, 3) })],
  // Second brain — deliberately absent from server/src/relay.js's OP_PERMISSIONS: local only.
  ['GET', '/api/brain', 'brain.read', () => ({})],
  ['POST', '/api/brain', 'brain.add', (_u, b) => b],
  ['POST', '/api/brain/settings', 'brain.settings', (_u, b) => b],
  ['POST', /^\/api\/brain\/[^/]+\/confirm$/, 'brain.confirm', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['PATCH', /^\/api\/brain\/[^/]+$/, 'brain.update', (_u, b, p) => ({ id: seg(p, 3), patch: b })],
  ['DELETE', /^\/api\/brain\/[^/]+$/, 'brain.remove', (_u, _b, p) => ({ id: seg(p, 3) })],
  // Project memory (.spectoflow/memory.md) — a project's, so online too. `memory.move` touches the personal
  // brain: local only, absent from the relay.
  ['GET', '/api/memory', 'memory.read', () => ({})],
  ['POST', '/api/memory', 'memory.add', (_u, b) => b],
  ['POST', '/api/memory/move', 'memory.move', (_u, b) => b],
  ['POST', /^\/api\/memory\/[^/]+\/confirm$/, 'memory.confirm', (_u, _b, p) => ({ id: seg(p, 3) })],
  ['PATCH', /^\/api\/memory\/[^/]+$/, 'memory.update', (_u, b, p) => ({ id: seg(p, 3), patch: b })],
  ['DELETE', /^\/api\/memory\/[^/]+$/, 'memory.remove', (_u, _b, p) => ({ id: seg(p, 3) })],
];
const matches = (m, p) => (typeof m === 'string' ? m === p : m.test(p));
const findRoute = (method, pathname) => ROUTES.find(([m, matcher]) => m === method && matches(matcher, pathname));

module.exports = { ROUTES, seg, q, matches, findRoute };
