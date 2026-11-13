'use strict';
// Delivery in the dashboard (D83, D86): project.read carries the state; deliver.run is open to this machine's own dashboard, and online only behind the owner's opt-in and project.deliver.
const { test } = require('node:test');
const assert = require('node:assert');
require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ops, OpError } = require('../lib/dashboard/ops');
const { findRoute } = require('../lib/dashboard/routes');
const store = require('../lib/store');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
function project(environments, files = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-ddash-'));
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', environments }));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(d, f), text);
  return d;
}
const local = (events = []) => ({ emit: (e) => events.push(e) });
const remote = () => ({ emit: () => {}, remote: true });
const rejects = async (p, status) => { try { await p; } catch (e) { assert.ok(e instanceof OpError, String(e)); assert.strictEqual(e.status, status); return e; } assert.fail('expected an OpError'); };

test('project.read carries the delivery state: environments, the last result, whether one is running', async () => {
  const d = project({ local: { type: 'compose', url: 'http://localhost:3000', health: '/health' }, vps: { type: 'ssh', host: 'bad host', user: 'u', path: '/srv/a' } });
  let p = await ops['project.read'](d);
  assert.deepStrictEqual(p.delivery.environments.map((e) => [e.name, e.type, e.url]), [['local', 'compose', 'http://localhost:3000']]);
  assert.deepStrictEqual(p.delivery.errors.map((e) => e.name), ['vps']);
  assert.deepStrictEqual([p.delivery.last, p.delivery.running], [null, false]);
  store.updateRuntime(d, (rt) => { rt.delivery = { env: 'local', ok: true, status: 'healthy', url: 'http://localhost:3000', steps: [{ name: 'build', ok: true, ms: 5 }] }; });
  p = await ops['project.read'](d);
  assert.strictEqual(p.delivery.last.status, 'healthy');
});

test('deliver.run: validated; a remote caller needs the owner\'s opt-in; the route exists and the relay carries it behind project.deliver (D86)', async () => {
  const d = project({ local: { type: 'compose' } }, { 'docker-compose.yml': '' });
  const off = await rejects(ops['deliver.run'](d, { env: 'local' }, remote()), 403);
  assert.match(off.message, /turned off/, 'online: refused unless the owner allowed remote runs (the rest is test/remote-deliver.test.js)');
  await rejects(ops['deliver.run'](d, { env: '../etc' }, local()), 400);
  await rejects(ops['deliver.run'](d, { env: 'Prod' }, local()), 400);
  const e = await rejects(ops['deliver.run'](d, { env: 'prod' }, local()), 400);
  assert.match(e.message, /no environment named "prod"/);
  await rejects(ops['deliver.run'](project(undefined), {}, local()), 400);
  const route = findRoute('POST', '/api/deliver');
  assert.strictEqual(route[2], 'deliver.run');
  const relay = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'relay.js'), 'utf8');
  assert.deepStrictEqual([...relay.matchAll(/['"](deliver\.[a-z]+)['"]\s*:\s*['"]([a-z_.]+)['"]/g)].map((m) => [m[1], m[2]]), [['deliver.run', 'project.deliver']], 'the relay carries deliver.run, gated by project.deliver alone');
});

test('deliver.run starts the delivery and returns at once; the result lands in runtime.delivery (here: no docker on PATH)', async () => {
  const d = project({ local: { type: 'compose', url: 'http://localhost:3000' } }, { 'docker-compose.yml': '' });
  const events = [];
  const prev = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-ddash-nopath-')); // nothing on it: docker cannot be found
  try {
    const r = await ops['deliver.run'](d, { env: 'local' }, local(events));
    assert.deepStrictEqual(r, { started: true, env: 'local' });
    for (let i = 0; i < 100 && !(store.readRuntime(d).delivery || {}).endedAt; i++) await new Promise((res) => setTimeout(res, 20));
    const last = store.readRuntime(d).delivery;
    assert.deepStrictEqual([last.env, last.ok, last.status, last.code, last.failedStep], ['local', false, 'failed', 'docker-missing', 'docker']);
    assert.ok(events.some((e) => e.type === 'change'), 'the page is told');
    const p = await ops['project.read'](d);
    assert.strictEqual(p.delivery.last.code, 'docker-missing'); assert.strictEqual(p.delivery.running, false);
  } finally { process.env.PATH = prev; }
});

test('the Info tab shows the delivery (local button, read-only online) in every language', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /function deliveryBox\(\)/);
  assert.match(app, /if\(!REMOTE \|\| \(d\.remote && d\.remote\.enabled && \(d\.remote\.envs\|\|\[\]\)\.includes\(e\.name\)\)\)\{\s*const b=el\('button','btn btn-xs deliver-go'/, 'online, the Deliver button is offered only for the environments the machine says may be delivered from here');
  assert.match(app, /fetch\(withProject\('\/api\/deliver'\)/);
  const i18n = fs.readFileSync(path.join(PUB, 'i18n.js'), 'utf8');
  for (const k of ['deliver.title', 'deliver.none', 'deliver.run', 'deliver.running', 'deliver.last', 'deliver.healthy', 'deliver.failed', 'deliver.inProgress', 'deliver.localOnly', 'deliver.noUrl', 'deliver.detected', 'deliver.error', 'docs.cmd.deliver', 'docs.cmd.env']) {
    assert.strictEqual((i18n.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} once per language`);
  }
  assert.ok(fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8').includes('.deliver-section'));
});
