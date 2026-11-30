'use strict';
// A chat run drives the whole flow in ONE process, so it gets the profile of the most demanding step still to come.
// rc.6 real test: the agent reached Deliver inside a `build` chat run, was refused docker / `spectoflow env` / `spectoflow deliver`,
// and asked the person to type them.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
require('./helpers/allow-runners');
const store = require('../lib/store');
const flowRuns = require('../lib/flow/runs');
const flowAttr = require('../lib/flow/attribute');
const { startRun } = require('../lib/dashboard/runner');
const { tmpDir } = require('./helpers/tmp');

function withStubAgent(fn) {
  const bin = tmpDir('stf-pa-bin-');
  const out = path.join(bin, 'argv.json');
  const f = path.join(bin, 'claude');
  fs.writeFileSync(f, `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\nconsole.log('ok');\n`);
  fs.chmodSync(f, 0o755);
  const prev = process.env.PATH;
  process.env.PATH = bin + path.delimiter + prev;
  return Promise.resolve(fn(out)).finally(() => { process.env.PATH = prev; });
}
function project() {
  const root = tmpDir('stf-pa-run-');
  fs.mkdirSync(path.join(root, '.spectoflow'));
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi' }));
  return root;
}
const runToEnd = (root, o) => new Promise((resolve) => { const r = startRun(root, o, (e) => { if (e.type === 'run-end') resolve(r); }); if (r.error) resolve(r); });
const argvOf = (out) => JSON.parse(fs.readFileSync(out, 'utf8'));
function agentFlowRun(root, nodes, status = 'running') {
  const now = new Date().toISOString();
  flowRuns.create(root, { v: 1, runId: 'pa1', driver: 'agent', status, createdAt: now, updatedAt: now, order: nodes.map((n) => n.id), nodes: Object.fromEntries(nodes.map((n) => [n.id, { name: n.id, ...n }])) }, []);
}

test('profileAhead: deliver while a profile:deliver step is enabled and not finished, else null', () => {
  const none = project();
  assert.strictEqual(flowAttr.profileAhead(none), null, 'no flow run');
  const ahead = project();
  agentFlowRun(ahead, [{ id: 'develop', state: 'running' }, { id: 'deliver', state: 'pending', profile: 'deliver' }]);
  assert.strictEqual(flowAttr.profileAhead(ahead), 'deliver');
  const off = project();
  agentFlowRun(off, [{ id: 'deliver', state: 'skipped', profile: 'deliver' }]);
  assert.strictEqual(flowAttr.profileAhead(off), null);
  const done = project();
  agentFlowRun(done, [{ id: 'deliver', state: 'done', profile: 'deliver' }]);
  assert.strictEqual(flowAttr.profileAhead(done), null);
  const ended = project();
  agentFlowRun(ended, [{ id: 'deliver', state: 'pending', profile: 'deliver' }], 'cancelled');
  assert.strictEqual(flowAttr.profileAhead(ended), null, 'a finished run grants nothing');
});

test('startRun: a chat run inside an agent-driven flow run with Deliver to come gets the deliver profile (never for a remote caller)', () => withStubAgent(async (out) => {
  const root = project();
  await runToEnd(root, { prompt: 'hello', agent: 'claude' });
  assert.ok(!argvOf(out).includes('Bash(docker *)'), 'no flow run: the build profile');
  agentFlowRun(root, [{ id: 'develop', state: 'running' }, { id: 'deliver', state: 'pending', profile: 'deliver' }]);
  await runToEnd(root, { prompt: 'carry on', agent: 'claude' });
  const a = argvOf(out);
  assert.ok(a.includes('Bash(docker *)') && a.includes('Bash(spectoflow deliver *)') && a.includes('Bash(spectoflow env *)'), 'docker, deliver and env are allowed');
  assert.strictEqual(store.readRuntime(root).agents.at(-1).profile, 'deliver');
  await runToEnd(root, { prompt: 'carry on', agent: 'claude', remote: true });
  assert.ok(!argvOf(out).includes('Bash(docker *)'), 'a remote caller never gets more than build');
  await runToEnd(root, { prompt: 'review', agent: 'claude', profile: 'read' });
  assert.ok(!argvOf(out).includes('Bash(docker *)'), 'an explicit profile is kept');
}));

test('build profile: the E2E step can install its browsers (`npx playwright install`) — its own skill says to, and the agent used to ask the person to type it', () => {
  const permissions = require('../lib/permissions');
  assert.ok(permissions.BUILD_COMMANDS.includes('npx playwright install') && permissions.BUILD_COMMANDS.includes('npx playwright test'));
  assert.ok(!permissions.BUILD_COMMANDS.some((c) => /sudo|--with-deps/.test(c)), 'nothing that needs administrator rights');
});
