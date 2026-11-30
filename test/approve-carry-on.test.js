'use strict';
// rc.6 real test: the owner clicked Approve on a gate the dashboard's own chat agent had raised — and nothing moved, because that agent's
// process had ended at the gate. The page now tells it to carry on (the server says when: only for a gate raised inside a chat run, never
// next to an agent the person runs in their own terminal).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
require('./helpers/allow-runners');
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const store = require('../lib/store');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const WORKFLOW = '- [x] Plan {cap:planning skill:write-plan}\n- [x] Ship {cap:implementation skill:implement policy}\n';

let BASE = null;
function project() {
  if (!BASE) {
    BASE = tmpDir('stf-carry-base-');
    const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  const d = tmpDir('stf-carry-');
  fs.cpSync(BASE, d, { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), WORKFLOW);
  return d;
}
async function sf(d, args) { await cli.main(args, { cwd: d, out: () => {} }); }
const ctx = () => ({ emit() {}, remote: false, browser: true });
async function atGate(d) {
  await sf(d, ['next', '--request', 'ship it']);
  await sf(d, ['done', 'plan', '--summary', 'planned']);
  await sf(d, ['next']);
  return flow.active(d, 'agent').id;
}
// A chat run that lived from `from` to `to` (what runner.js records).
function chatRun(d, from, to, extra = {}) {
  store.updateRuntime(d, (rt) => { rt.agents = [...(rt.agents || []), { id: 'r1', tool: 'claude', status: 'done', startedAt: new Date(from).toISOString(), endedAt: new Date(to).toISOString(), ...extra }]; });
}

test('flow.approve: a gate raised during the dashboard chat agent\'s run answers carryOn — the page then tells that agent to continue', async () => {
  const d = project();
  const from = Date.now() - 1000;
  const run = await atGate(d);
  chatRun(d, from, Date.now() + 500);
  const r = await ops['flow.approve'](d, { run, step: 'ship', decision: 'approve' }, ctx());
  assert.deepStrictEqual(r.carryOn, { agent: 'claude' });
});

test('flow.approve: no carryOn for a gate no chat run raised (an agent in the person\'s terminal), for a run that is still going, or for Cancel', async () => {
  const d = project();
  const run = await atGate(d);
  assert.strictEqual((await ops['flow.approve'](d, { run, step: 'ship', decision: 'approve' }, ctx())).carryOn, undefined, 'no chat run at all');
  const e = project();
  const runE = await atGate(e);
  chatRun(e, Date.now() - 600000, Date.now() - 500000); // a chat run long before the gate
  assert.strictEqual((await ops['flow.approve'](e, { run: runE, step: 'ship', decision: 'approve' }, ctx())).carryOn, undefined, 'the gate was not raised during it');
  const f = project();
  const from = Date.now() - 1000;
  const runF = await atGate(f);
  chatRun(f, from, Date.now() + 500);
  assert.strictEqual((await ops['flow.approve'](f, { run: runF, step: 'ship', decision: 'cancel' }, ctx())).carryOn, undefined, 'Cancel does not ask the agent to go on');
});

test('the page: Approve on an agent gate posts the carry-on message through /api/run (localized in six languages), only when the chat is idle', () => {
  const pub = path.join(KIT, 'lib', 'dashboard', 'public');
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  assert.match(app, /j\.carryOn&&!isChatBusy\(\)\) postRunRequest\('\/api\/run'/);
  const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
  assert.strictEqual((i18n.match(/'approval\.carryOn':/g) || []).length, 6);
});
