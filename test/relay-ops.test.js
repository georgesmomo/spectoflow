'use strict';
// The online relay (server/src/relay.js) only forwards the operations it lists in OP_PERMISSIONS. Every operation the
// dashboard has is either listed there with the permission it needs, or named below as local-only on purpose — so a new
// operation cannot be added to the dashboard without someone deciding which it is (orchestrate.resume was once left out
// by omission; the online "Resume" button did nothing).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ROUTES } = require('../lib/dashboard/routes');

const LOCAL_ONLY = [
  'worktree.merge', 'worktree.pr',          // change the owner's branches / push from their machine
  'meeting.generate',                       // not offered online
  'flow.approve',                           // the gate of a run the owner's own agent started (D90): approved at this machine, by a click in its dashboard
  'costs.refresh',                          // read this machine's agent transcripts for the Costs tab's terminal sessions (D97c): files outside the project, never from the relay
  'command.offer', 'command.run', 'command.escalate', // the Run button (D98c): run a catalog command on the owner's computer, by a click in the page
  'connections.status',                     // which CLIs / accounts this computer is signed in to (D98c)
  'repo.status', 'repo.create', 'repo.commit', // the project's git remote, and creating + pushing the GitHub / GitLab repository with this computer's own gh / glab login (D100a)
  'ci.detect', 'ci.write',                  // the CI file written into the project from a click (D100a)
  'secret.set',                             // a CI secret typed in the page, sent to gh / glab on stdin on this computer (D100a): never through a server
  'follow.bring',                           // merge the branch the agent worked on in its own worktree into the owner's branch (D94): local, by a click
  'project.update', 'runners.trust',       // write framework files / trust a command on this machine
  'brain.read', 'brain.add', 'brain.settings', 'brain.confirm', 'brain.update', 'brain.remove', 'memory.move', // the owner's personal second brain
];

const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'relay.js'), 'utf8');
const start = src.indexOf('const OP_PERMISSIONS = {');
const table = src.slice(start, src.indexOf('};', start));
const relayed = new Map([...table.matchAll(/'([a-z]+\.[a-zA-Z]+)':\s*'([a-z_.]+)'/g)].map((m) => [m[1], m[2]]));
const ops = [...new Set(ROUTES.map((r) => r[2]))];

test('every dashboard operation is relayed with a permission, or local-only on purpose', () => {
  const unclassified = ops.filter((o) => !relayed.has(o) && !LOCAL_ONLY.includes(o));
  assert.deepStrictEqual(unclassified, [], `add to OP_PERMISSIONS in server/src/relay.js, or to LOCAL_ONLY here with the reason: ${unclassified.join(', ')}`);
  for (const o of LOCAL_ONLY) { assert.ok(ops.includes(o), `${o} is not an operation any more`); assert.ok(!relayed.has(o), `${o} is local-only: it must not be relayed`); }
  for (const o of relayed.keys()) assert.ok(ops.includes(o), `${o} is relayed but is no route`);
});

test('everything that starts an agent needs project.run_agents (D85); editing needs project.write; reading is project.read', () => {
  const STARTS_AGENTS = ['run.start', 'chat.summarize', 'orchestrate.start', 'orchestrate.resume', 'orchestrate.approve', 'ask.answer', 'worktree.start', 'worktree.feedback'];
  for (const o of STARTS_AGENTS) assert.strictEqual(relayed.get(o), 'project.run_agents', o);
  // Nothing else may require it: an op that does not start an agent is not gated on running one.
  assert.deepStrictEqual([...relayed].filter(([, p]) => p === 'project.run_agents').map(([o]) => o).sort(), [...STARTS_AGENTS].sort());
  assert.strictEqual(relayed.get('files.write'), 'project.write');
  assert.strictEqual(relayed.get('run.stop'), 'project.write', 'stopping a run is a write, not a run');
  assert.strictEqual(relayed.get('project.read'), 'project.read');
});

test('deliver.run is relayed (D86), gated by project.deliver alone: no agent account, no other permission', () => {
  assert.strictEqual(relayed.get('deliver.run'), 'project.deliver');
  assert.deepStrictEqual([...relayed].filter(([, p]) => p === 'project.deliver').map(([o]) => o), ['deliver.run']);
  const m = src.match(/const RUN_OPS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(!m[1].includes('deliver.run'), 'a delivery starts no agent, so it resolves no agent account');
});

test('the team server\'s repository operations are not routes: nothing a browser can reach through the relay leads to them', () => {
  const routed = new Set(ROUTES.map((r) => r[2]));
  for (const o of ['repo.sync', 'repo.push', 'repo.pr']) { assert.ok(!routed.has(o), `${o} must not be a dashboard route`); assert.ok(!relayed.has(o), `${o} must not be in OP_PERMISSIONS`); }
});

test('every relayed op that spawns an agent resolves an agent account in the relay (RUN_OPS), and only those', () => {
  const m = src.match(/const RUN_OPS = new Set\(\[([^\]]*)\]\)/);
  assert.ok(m, 'RUN_OPS is declared in server/src/relay.js');
  const runOps = [...m[1].matchAll(/'([a-z.A-Z]+)'/g)].map((x) => x[1]).sort();
  // orchestrate.approve releases a gate on a run that already has its account; it does not start an agent itself.
  assert.deepStrictEqual(runOps, ['chat.summarize', 'ask.answer', 'orchestrate.resume', 'orchestrate.start', 'run.start', 'worktree.feedback', 'worktree.start'].sort());
  for (const o of runOps) assert.strictEqual(relayed.get(o), 'project.run_agents', o);
});
