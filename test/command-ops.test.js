'use strict';
// The Run button through the dashboard's operations (D98c): local only, a browser click only, never in a snapshot online, a real run of
// the harmless `spectoflow-version` entry — and the `::spectoflow suggest` line through a real agent run.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const store = require('../lib/store');
const { ops } = require('../lib/dashboard/ops');
const { startRun } = require('../lib/dashboard/runner');
const routes = require('../lib/dashboard/routes');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');

function project() { const d = tmpDir('stf-cmdops-'); execFileSync('node', [BIN, 'init', d], { stdio: 'pipe' }); return d; }
const LOCAL = { remote: false, browser: true };
const mk = (extra = {}) => { const events = []; return { events, emit: (e) => events.push(e), ...LOCAL, ...extra }; };
const status = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status; } };

test('routes: the four operations exist', () => {
  assert.strictEqual(routes.findRoute('POST', '/api/command/offer')[2], 'command.offer');
  assert.strictEqual(routes.findRoute('POST', '/api/command/run')[2], 'command.run');
  assert.strictEqual(routes.findRoute('POST', '/api/command/escalate')[2], 'command.escalate');
  assert.strictEqual(routes.findRoute('GET', '/api/connections')[2], 'connections.status');
});

test('a remote caller (the online relay) cannot offer, run, escalate or read the connections: 404, as if the operation did not exist', async () => {
  const root = project();
  for (const [op, args] of [['command.offer', { id: 'spectoflow-version' }], ['command.run', { offerId: 'a.b.c' }], ['command.escalate', { offerId: 'a.b.c', how: 'terminal' }], ['connections.status', {}]]) {
    assert.strictEqual(await status(() => ops[op](root, args, mk({ remote: true }))), 404, op);
    assert.strictEqual(await status(() => ops[op](root, args, mk({ remote: true, browser: true }))), 404, op + ' even with a browser header');
  }
});

test('a script that is not a browser page\'s own fetch (an agent\'s curl) is refused: 403', async () => {
  const root = project();
  for (const [op, args] of [['command.offer', { id: 'spectoflow-version' }], ['command.run', { offerId: 'a.b.c' }], ['command.escalate', { offerId: 'a.b.c', how: 'terminal' }]]) {
    assert.strictEqual(await status(() => ops[op](root, args, mk({ browser: false }))), 403, op);
  }
});

test('a real run of spectoflow-version: the offer, the click, the live output, the end, the audit line — and nothing a remote reader gets', async () => {
  const root = project();
  const ctx = mk();
  const offer = await ops['command.offer'](root, { id: 'spectoflow-version' }, ctx);
  assert.strictEqual(offer.display, 'spectoflow --version');
  const started = await ops['command.run'](root, { offerId: offer.offerId }, ctx);
  assert.strictEqual(started.started, true);
  const end = await new Promise((resolve) => { const t = setInterval(() => { const e = ctx.events.find((x) => x.type === 'command-end'); if (e) { clearInterval(t); resolve(e); } }, 20); });
  assert.strictEqual(end.code, 0);
  const out = ctx.events.filter((e) => e.type === 'command-line').map((e) => e.chunk).join('');
  assert.strictEqual(out.trim(), 'spectoflow v' + require('../package.json').version);
  assert.ok(ctx.events.filter((e) => e.type.startsWith('command-')).every((e) => e.localOnly === true), 'the hub never relays these');
  // the page reads the audit through project.read — locally. Online it is not in the snapshot.
  const local = await ops['project.read'](root, {}, mk());
  assert.strictEqual(local.runtime.commands.at(-1).display, 'spectoflow --version');
  const remote = await ops['project.read'](root, {}, mk({ remote: true, browser: false }));
  assert.ok(!('commands' in remote.runtime), 'the commands run on this computer stay here');
  // a second use of the same offer is refused
  assert.strictEqual(await status(() => ops['command.run'](root, { offerId: offer.offerId }, mk())), 410);
});

test('bad input is a 400, not a crash', async () => {
  const root = project();
  for (const body of [{ id: 'rm' }, { id: 'install-cli', params: { tool: 'x; id' } }, {}]) assert.strictEqual(await status(() => ops['command.offer'](root, body, mk())), 400);
  assert.strictEqual(await status(() => ops['command.run'](root, { offerId: 'nope' }, mk())), 400);
  assert.strictEqual(await status(() => ops['command.escalate'](root, { offerId: 'a.b.c', how: 'x' }, mk())), 400);
});

test('connections.status answers locally with every service and docker', async () => {
  const root = project();
  const r = await ops['connections.status'](root, {}, mk());
  assert.deepStrictEqual(r.services.map((s) => s.id), ['github', 'gitlab', 'vercel', 'netlify', 'cloudflare']);
  for (const s of r.services) { assert.strictEqual(typeof s.installed, 'boolean'); assert.strictEqual(typeof s.connected, 'boolean'); assert.ok(!('token' in s)); }
  assert.strictEqual(typeof r.docker.installed, 'boolean');
  assert.ok(Array.isArray(r.environments));
});

test('the hub keeps command events off the online feed, and the relay does not list the operations', () => {
  const hub = fs.readFileSync(path.join(KIT, 'lib', 'dashboard', 'hub-server.js'), 'utf8');
  assert.match(hub, /connector && publishedIds\.has\(id\) && !obj\.localOnly/);
  const relay = fs.readFileSync(path.join(KIT, 'server', 'src', 'relay.js'), 'utf8');
  for (const op of ['command.offer', 'command.run', 'command.escalate', 'connections.status']) assert.ok(!relay.includes(`'${op}'`), op);
});

// ---- the `::spectoflow suggest` line, through a real agent run --------------------------------------------------------------
test('suggest lines: a catalog command becomes a card message (at most three); an unknown id, shell syntax and plain commands stay text', async () => {
  const root = project();
  const cfgPath = path.join(root, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.agent = 'claude'; cfg.runners = { claude: `node ${path.join(KIT, 'test', 'fixtures', 'suggest-agent.js').split(path.sep).join('/')}` };
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); allowRunners(root);
  const events = await new Promise((resolve) => { const ev = []; startRun(root, { prompt: 'go', agent: 'claude' }, (e) => { ev.push(e); if (e.type === 'run-end') resolve(ev); }); });
  const cards = store.readRuntime(root).messages.filter((m) => m.kind === 'suggest');
  assert.deepStrictEqual(cards.map((m) => m.suggest), [
    { id: 'connect', params: { service: 'github' } },
    { id: 'install-cli', params: { tool: 'vercel' } },
    { id: 'docker-start', params: {} },
  ]);
  for (const c of cards) assert.deepStrictEqual(Object.keys(c.suggest).sort(), ['id', 'params'], 'a card carries only an id and params — the words are worked out by the server');
  const raw = events.filter((e) => e.type === 'run-line').map((e) => e.chunk).join('');
  assert.match(raw, /rm/, 'the refused line is shown as plain output');
  assert.match(raw, /gh auth login/, 'a command in prose stays text');
  assert.ok(!raw.includes('"id":"connect","params":{"service":"github"}}'), 'a card line is not echoed as raw output');
});
