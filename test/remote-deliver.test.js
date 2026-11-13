'use strict';
// Delivering from the online dashboard (D86), the machine's side: `deliver.run` for a remote caller needs the owner's remote-runs
// opt-in, an environment that is named, and an ssh environment — or compose on a team runner. The relay (server/) has already
// checked project.deliver. Local callers keep what they had.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const deliver = require('../lib/deliver');
const { ops, OpError } = require('../lib/dashboard/ops');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const USER = { userId: 'user_1' };
const savedPath = process.env.PATH, savedRunner = process.env.SPECTOFLOW_RUNNER;
const NOTHING = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-nopath-'));

function project({ remoteRuns }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-rdeliver-'));
  const r = spawnSync('node', [BIN, 'init', root, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const file = path.join(root, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.environments = {
    vps: { type: 'ssh', host: 'app.example.com', user: 'deploy', path: '/srv/app', url: 'https://app.example.com', health: '/health' },
    stage: { type: 'compose', file: 'docker-compose.yml' },
  };
  if (remoteRuns) cfg.remoteRuns = true;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  return root;
}
const remote = () => ({ emit() {}, remote: true, actor: USER });
const local = () => ({ emit() {} });
// No ssh, rsync or docker is reachable while a delivery runs here: it fails at its first step, which is all these tests need.
async function runWithoutTools(fn) {
  process.env.PATH = NOTHING;
  try {
    const out = await fn();
    for (let i = 0; i < 200 && deliver.status(out.root).running; i++) await new Promise((r) => setTimeout(r, 25));
    return out;
  } finally { process.env.PATH = savedPath; }
}
const lastDelivery = (root) => store.readRuntime(root).delivery;
before(() => { delete process.env.SPECTOFLOW_RUNNER; });
after(() => { process.env.PATH = savedPath; if (savedRunner === undefined) delete process.env.SPECTOFLOW_RUNNER; else process.env.SPECTOFLOW_RUNNER = savedRunner; });

test('from the online dashboard: refused unless the owner turned remote runs on', async () => {
  const root = project({ remoteRuns: false });
  await assert.rejects(ops['deliver.run'](root, { env: 'vps' }, remote()), (e) => e instanceof OpError && e.status === 403 && /turned off/.test(e.message));
  assert.strictEqual(lastDelivery(root), undefined, 'nothing started');
});

test('from the online dashboard: an ssh environment is delivered, with who started it recorded in the result', async () => {
  const root = project({ remoteRuns: true });
  const { started } = await runWithoutTools(async () => ({ root, started: await ops['deliver.run'](root, { env: 'vps' }, remote()) }));
  assert.deepStrictEqual(started, { started: true, env: 'vps' });
  const d = lastDelivery(root);
  assert.strictEqual(d.env, 'vps');
  assert.strictEqual(d.code, 'ssh-missing', 'it ran: the first step looked for ssh');
  assert.deepStrictEqual(d.startedBy, { userId: 'user_1', via: 'online' });
  assert.strictEqual(deliver.status(root).last.startedBy.userId, 'user_1', 'the Delivery section reads the same record');
});

test('from the online dashboard: a compose environment is refused on a member\'s machine and allowed on a team runner', async () => {
  const root = project({ remoteRuns: true });
  await assert.rejects(ops['deliver.run'](root, { env: 'stage' }, remote()), (e) => e.status === 403 && /compose environment/.test(e.message) && /ssh server, or on a team runner/.test(e.message));
  assert.strictEqual(lastDelivery(root), undefined);
  process.env.SPECTOFLOW_RUNNER = '1';
  try {
    await runWithoutTools(async () => { await ops['deliver.run'](root, { env: 'stage' }, remote()); return { root }; });
  } finally { delete process.env.SPECTOFLOW_RUNNER; }
  assert.strictEqual(lastDelivery(root).env, 'stage');
  assert.strictEqual(lastDelivery(root).code, 'docker-missing');
  assert.deepStrictEqual(lastDelivery(root).startedBy, { userId: 'user_1', via: 'online' });
});

test('from the online dashboard the environment must be named and must exist; nothing is picked for the caller', async () => {
  const root = project({ remoteRuns: true });
  await assert.rejects(ops['deliver.run'](root, {}, remote()), (e) => e.status === 400 && /which environment/i.test(e.message));
  await assert.rejects(ops['deliver.run'](root, { env: 'nope' }, remote()), (e) => e.status === 400 && /no environment named/.test(e.message));
  await assert.rejects(ops['deliver.run'](root, { env: '../x' }, remote()), (e) => e.status === 400);
  await assert.rejects(ops['deliver.run'](root, { env: ['vps'] }, remote()), (e) => e.status === 400);
  assert.strictEqual(lastDelivery(root), undefined);
});

test('on this machine nothing changed: any environment, no opt-in needed, no actor recorded', async () => {
  const root = project({ remoteRuns: false });
  await runWithoutTools(async () => { await ops['deliver.run'](root, { env: 'stage' }, local()); return { root }; });
  const d = lastDelivery(root);
  assert.strictEqual(d.code, 'docker-missing');
  assert.ok(!('startedBy' in d));
});

test('project.read says what the online dashboard may deliver here: nothing without the opt-in, ssh with it, compose too on a runner', async () => {
  const off = project({ remoteRuns: false });
  assert.deepStrictEqual((await ops['project.read'](off)).delivery.remote, { enabled: false, envs: ['vps'] });
  const on = project({ remoteRuns: true });
  assert.deepStrictEqual((await ops['project.read'](on)).delivery.remote, { enabled: true, envs: ['vps'] });
  process.env.SPECTOFLOW_RUNNER = '1';
  try { assert.deepStrictEqual((await ops['project.read'](on)).delivery.remote, { enabled: true, envs: ['vps', 'stage'] }); }
  finally { delete process.env.SPECTOFLOW_RUNNER; }
});
