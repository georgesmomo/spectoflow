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
  'deliver.run',                            // runs docker / ssh on the owner's machine (online deploy is phase 6)
  'meeting.generate',                       // not offered online
  'project.update', 'runners.trust',        // write framework files / trust a command on this machine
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

test('answering a question and resuming a run are relayed as project writes; reading is project.read', () => {
  assert.strictEqual(relayed.get('ask.answer'), 'project.write');
  assert.strictEqual(relayed.get('orchestrate.resume'), 'project.write');
  assert.strictEqual(relayed.get('orchestrate.approve'), 'project.write');
  assert.strictEqual(relayed.get('project.read'), 'project.read');
});
