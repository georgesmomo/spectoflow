'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const deliver = require('../lib/deliver');
const store = require('../lib/store');
const { tmpDir } = require('./helpers/tmp');

const SSH = { type: 'ssh', host: 'app.example.com', user: 'deploy', path: '/srv/app', url: 'https://app.example.com', health: '/health' };
const LOCAL = { type: 'compose', url: 'http://localhost:3000', health: '/health' };

function project(environments, files = { 'docker-compose.yml': 'services: {}\n' }) {
  const d = tmpDir('stf-deliver-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', environments }));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), text); }
  return d;
}
// A fake clock: sleeping moves time, nothing waits.
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
// Stub executor: `rules` is a list of [predicate(cmdline), result]; the first match answers, the default is success.
function stubExec(rules = []) {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    const line = [cmd, ...args].join(' ');
    calls.push({ cmd, args, line, opts });
    for (const [match, res] of rules) if (match(line)) return { code: 0, output: '', ...(typeof res === 'function' ? await res(line) : res) };
    return { code: 0, output: '' };
  };
  exec.calls = calls;
  return exec;
}
// Stub http: answers by url, or by a function (url, n) with the n-th call for that url.
function stubHttp(answer) {
  const seen = {};
  const fn = async (url, o) => { seen[url] = (seen[url] || 0) + 1; return typeof answer === 'function' ? answer(url, seen[url], o) : (answer[url] || { error: 'ECONNREFUSED' }); };
  fn.seen = seen;
  return fn;
}
const OK = { status: 200, length: 12 };
const run = (d, o = {}) => deliver.run(d, { ...clock(), ...o });
const names = (r) => r.steps.map((s) => s.name + (s.ok ? '' : '!'));

// ---- compose ------------------------------------------------------------------------------------------------------

test('compose: checks docker, builds, brings it up with --wait, checks health, smoke-tests, reports every step', async () => {
  const d = project({ local: LOCAL });
  const exec = stubExec();
  const http = stubHttp({ 'http://localhost:3000/health': OK, 'http://localhost:3000': OK });
  const r = await run(d, { exec, http });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.status, 'healthy'); assert.strictEqual(r.code, null);
  assert.deepStrictEqual(names(r), ['docker', 'compose-file', 'build', 'up', 'health', 'smoke']);
  assert.deepStrictEqual(exec.calls.map((c) => c.line), [
    'docker --version', 'docker info --format {{.ServerVersion}}', 'docker compose version',
    'docker compose -f docker-compose.yml build', 'docker compose -f docker-compose.yml up -d --wait --wait-timeout 120',
  ]);
  assert.ok(exec.calls.every((c) => c.opts.cwd === d), 'run in the project');
  assert.deepStrictEqual([r.health.ok, r.health.status, r.smoke.kind, r.smoke.ok], [true, 200, 'http', true]);
  const saved = store.readRuntime(d).delivery;
  assert.deepStrictEqual([saved.env, saved.status, saved.ok, saved.url, saved.health.ok], ['local', 'healthy', true, 'http://localhost:3000', true]);
  assert.ok(saved.steps.every((s) => s.ok) && !JSON.stringify(saved).includes('output":"x'));
});

test('compose: a compose file other than the default and a custom wait come from the environment', async () => {
  const d = project({ local: { type: 'compose', file: 'deploy/compose.prod.yml', timeoutSec: 30 } }, { 'deploy/compose.prod.yml': '' });
  const exec = stubExec();
  const r = await run(d, { exec });
  assert.strictEqual(r.ok, true);
  assert.ok(exec.calls.some((c) => c.line === 'docker compose -f deploy/compose.prod.yml up -d --wait --wait-timeout 30'));
});

test('compose without a url: relies on --wait, skips health and smoke, says so', async () => {
  const d = project({ local: { type: 'compose' } });
  const r = await run(d, { exec: stubExec(), http: stubHttp({}) });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.steps.filter((s) => s.skipped).map((s) => s.name), ['health', 'smoke']);
  assert.strictEqual(r.health, null);
});

test('an implicit local environment (a compose file, nothing configured) is delivered too', async () => {
  const d = project(undefined);
  const r = await run(d, { exec: stubExec(), http: stubHttp({}) });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.env, 'local');
});

test('docker-missing: no docker binary → a clear code and nothing else runs', async () => {
  const d = project({ local: LOCAL });
  const exec = stubExec([[(l) => l === 'docker --version', { code: null, notFound: true, error: 'spawn docker ENOENT' }]]);
  const r = await run(d, { exec });
  assert.deepStrictEqual([r.ok, r.code, r.failedStep], [false, 'docker-missing', 'docker']);
  assert.match(r.reason, /Docker is not installed/);
  assert.strictEqual(exec.calls.length, 1);
  assert.strictEqual(store.readRuntime(d).delivery.code, 'docker-missing');
});

test('docker-daemon: docker is there but its daemon does not answer', async () => {
  const d = project({ local: LOCAL });
  const exec = stubExec([[(l) => /^docker info/.test(l), { code: 1, output: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' }]]);
  const r = await run(d, { exec });
  assert.strictEqual(r.code, 'docker-daemon'); assert.match(r.reason, /Cannot connect to the Docker daemon/);
});

test('compose-missing: docker without the compose plugin', async () => {
  const d = project({ local: LOCAL });
  const r = await run(d, { exec: stubExec([[(l) => l === 'docker compose version', { code: 1, output: "docker: 'compose' is not a docker command" }]]) });
  assert.deepStrictEqual([r.code, r.failedStep], ['compose-missing', 'docker']);
});

test('no-compose-file: the environment points at a file that is not there', async () => {
  const d = project({ local: { type: 'compose', file: 'nope.yml' } });
  const exec = stubExec();
  const r = await run(d, { exec });
  assert.deepStrictEqual([r.code, r.failedStep], ['no-compose-file', 'compose-file']);
  assert.match(r.reason, /nope\.yml not found/);
  assert.ok(!exec.calls.some((c) => /build/.test(c.line)));
});

test('build-failed: the failing output is kept, up never runs', async () => {
  const d = project({ local: LOCAL });
  const exec = stubExec([[(l) => /compose -f \S+ build$/.test(l), { code: 1, output: 'step 3/5\nnpm ERR! missing script: build\nfailed to solve' }]]);
  const r = await run(d, { exec });
  assert.deepStrictEqual([r.code, r.failedStep], ['build-failed', 'build']);
  assert.match(r.reason, /missing script: build/); assert.match(r.output, /failed to solve/);
  assert.ok(!exec.calls.some((c) => / up /.test(c.line)));
});

test('up-failed: --wait reports an unhealthy service; the container logs come back with the failure', async () => {
  const d = project({ local: LOCAL });
  const exec = stubExec([
    [(l) => / up -d --wait/.test(l), { code: 1, output: 'container app is unhealthy' }],
    [(l) => / logs /.test(l), { output: 'Error: listen EADDRINUSE :::3000' }],
  ]);
  const r = await run(d, { exec });
  assert.deepStrictEqual([r.code, r.failedStep], ['up-failed', 'up']);
  assert.match(r.output, /unhealthy/); assert.match(r.output, /EADDRINUSE/);
});

test('health: retried with a growing pause, ok as soon as it answers', async () => {
  const d = project({ local: LOCAL });
  const http = stubHttp((url, n) => (url.endsWith('/health') ? (n < 3 ? { status: 503, length: 0 } : OK) : OK));
  const r = await run(d, { exec: stubExec(), http });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.health.attempts, 3);
  assert.ok(r.health.ms >= 1500, 'waited 0.5s then 1s between attempts on the fake clock');
});

test('health-failed: still down at the end of the window → code, last answer, logs; smoke never runs', async () => {
  const d = project({ local: { ...LOCAL, timeoutSec: 10 } });
  const exec = stubExec([[(l) => / logs /.test(l), { output: 'app crashed: cannot find module express' }]]);
  const http = stubHttp(() => ({ status: 503, length: 0 }));
  const r = await run(d, { exec, http });
  assert.deepStrictEqual([r.ok, r.code, r.failedStep], [false, 'health-failed', 'health']);
  assert.match(r.reason, /did not become healthy within 10s \(last answer 503/);
  assert.ok(r.health.attempts > 2 && r.health.ok === false);
  assert.match(r.output, /cannot find module express/);
  assert.ok(!names(r).includes('smoke'));
  assert.strictEqual(store.readRuntime(d).delivery.status, 'failed');
});

test('health-failed: a connection error is reported as such', async () => {
  const d = project({ local: { ...LOCAL, timeoutSec: 5 } });
  const r = await run(d, { exec: stubExec(), http: stubHttp(() => ({ error: 'ECONNREFUSED' })) });
  assert.strictEqual(r.code, 'health-failed'); assert.match(r.reason, /ECONNREFUSED/);
});

test('smoke-failed (http): a 200 with an empty body, a 500, or no answer', async () => {
  for (const [answer, re] of [[{ status: 200, length: 0 }, /empty body/], [{ status: 500, length: 20 }, /answered 500/], [{ error: 'ECONNRESET' }, /ECONNRESET/]]) {
    const d = project({ local: LOCAL });
    const http = stubHttp((url) => (url.endsWith('/health') ? OK : answer));
    const r = await run(d, { exec: stubExec(), http });
    assert.deepStrictEqual([r.code, r.failedStep], ['smoke-failed', 'smoke']);
    assert.match(r.reason, re);
  }
});

test('smoke (playwright): the project\'s own smoke spec, run without installing anything, with the url in the environment', async () => {
  const d = project({ local: LOCAL }, { 'docker-compose.yml': '', 'playwright.config.ts': 'export default {};\n', 'e2e/smoke.spec.ts': '// smoke\n', 'e2e/other.spec.ts': '' });
  const exec = stubExec();
  const r = await run(d, { exec, http: stubHttp({ 'http://localhost:3000/health': OK }) });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.smoke.kind, 'playwright'); assert.strictEqual(r.smoke.spec, 'e2e/smoke.spec.ts');
  const pw = exec.calls.find((c) => c.cmd === 'npx');
  assert.deepStrictEqual(pw.args, ['--no-install', 'playwright', 'test', 'e2e/smoke.spec.ts', '--reporter=line']);
  assert.strictEqual(pw.opts.env.BASE_URL, 'http://localhost:3000');
});

test('smoke-failed (playwright): the spec fails, its output tail is the reason', async () => {
  const d = project({ local: LOCAL }, { 'docker-compose.yml': '', 'playwright.config.js': '', 'tests/smoke.spec.js': '' });
  const exec = stubExec([[(l) => /^npx /.test(l), { code: 1, output: '1) smoke.spec.js:3 homepage renders\nExpected "Hello" but got ""' }]]);
  const r = await run(d, { exec, http: stubHttp({ 'http://localhost:3000/health': OK }) });
  assert.deepStrictEqual([r.code, r.failedStep], ['smoke-failed', 'smoke']);
  assert.match(r.reason, /tests\/smoke\.spec\.js failed \(exit 1\).*homepage renders/);
});

test('smoke: Playwright configured but no smoke spec → the HTTP smoke; smoke:none and smoke:http are respected', async () => {
  const files = { 'docker-compose.yml': '', 'playwright.config.ts': '', 'e2e/login.spec.ts': '' };
  const http = stubHttp({ 'http://localhost:3000/health': OK, 'http://localhost:3000': OK });
  assert.strictEqual((await run(project({ local: LOCAL }, files), { exec: stubExec(), http })).smoke.kind, 'http');
  const none = await run(project({ local: { ...LOCAL, smoke: 'none' } }, files), { exec: stubExec(), http });
  assert.deepStrictEqual([none.ok, none.smoke.kind, none.smoke.skipped], [true, 'none', true]);
  const sm = { 'docker-compose.yml': '', 'playwright.config.ts': '', 'e2e/smoke.spec.ts': '' };
  assert.strictEqual((await run(project({ local: { ...LOCAL, smoke: 'http' } }, sm), { exec: stubExec(), http })).smoke.kind, 'http');
  const forced = await run(project({ local: { ...LOCAL, smoke: 'playwright' } }, files), { exec: stubExec(), http });
  assert.deepStrictEqual([forced.code, forced.failedStep], ['smoke-failed', 'smoke']);
});

// ---- ssh ----------------------------------------------------------------------------------------------------------

test('ssh: syncs with rsync (no --delete, no secrets), builds and brings up on the server, checks health from here', async () => {
  const d = project({ vps: SSH });
  const exec = stubExec();
  const http = stubHttp({ 'https://app.example.com/health': OK, 'https://app.example.com': OK });
  const r = await run(d, { exec, http, env: 'vps' });
  assert.strictEqual(r.ok, true, r.reason);
  assert.deepStrictEqual(names(r), ['tools', 'server', 'sync', 'up', 'health', 'smoke']);
  const lines = exec.calls.map((c) => c.line);
  assert.deepStrictEqual(lines, [
    'ssh -V', 'rsync --version',
    "ssh -o BatchMode=yes -o ConnectTimeout=10 -- deploy@app.example.com mkdir -p '/srv/app' && docker compose version",
    'rsync -az --exclude=.git --exclude=node_modules --exclude=.spectoflow --exclude=.env --filter=:- .gitignore -e ssh -o BatchMode=yes -o ConnectTimeout=10 ./ deploy@app.example.com:/srv/app/',
    "ssh -o BatchMode=yes -o ConnectTimeout=10 -- deploy@app.example.com cd '/srv/app' && docker compose -f 'docker-compose.yml' up -d --build --wait --wait-timeout 120",
  ]);
  assert.ok(!lines.some((l) => /--delete/.test(l)));
  assert.ok(!exec.calls.some((c) => c.cmd === 'docker'), 'no local docker needed for an ssh environment');
  // the remote command is ONE argument after `--`, the destination is never an option
  const up = exec.calls.at(-1);
  assert.strictEqual(up.args.indexOf('--'), up.args.length - 3);
});

test('ssh: a custom port goes to both ssh and the rsync transport', async () => {
  const d = project({ vps: { ...SSH, port: 2222 } });
  const exec = stubExec();
  await run(d, { exec, http: stubHttp({}), env: 'vps', persist: false });
  assert.ok(exec.calls.find((c) => c.cmd === 'rsync' && c.args.includes('ssh -o BatchMode=yes -o ConnectTimeout=10 -p 2222')));
  assert.ok(exec.calls.find((c) => c.cmd === 'ssh' && c.args.slice(0, 6).join(' ') === '-o BatchMode=yes -o ConnectTimeout=10 -p 2222'));
});

test('ssh failures: missing tools, no connection, no compose on the server, sync, up (with the server logs)', async () => {
  const d = () => project({ vps: SSH });
  let r = await run(d(), { exec: stubExec([[(l) => l === 'ssh -V', { code: null, notFound: true }]]), env: 'vps' });
  assert.strictEqual(r.code, 'ssh-missing');
  r = await run(d(), { exec: stubExec([[(l) => l === 'rsync --version', { code: null, notFound: true }]]), env: 'vps' });
  assert.strictEqual(r.code, 'rsync-missing');
  r = await run(d(), { exec: stubExec([[(l) => /mkdir -p/.test(l), { code: 255, output: 'deploy@app.example.com: Permission denied (publickey).' }]]), env: 'vps' });
  assert.deepStrictEqual([r.code, r.failedStep], ['ssh-failed', 'server']);
  assert.match(r.reason, /Permission denied \(publickey\)/); assert.match(r.reason, /never asks for a password/);
  r = await run(d(), { exec: stubExec([[(l) => /mkdir -p/.test(l), { code: 127, output: 'docker: command not found' }]]), env: 'vps' });
  assert.strictEqual(r.code, 'compose-missing');
  r = await run(d(), { exec: stubExec([[(l) => /^rsync -az/.test(l), { code: 23, output: 'rsync: send_files failed' }]]), env: 'vps' });
  assert.deepStrictEqual([r.code, r.failedStep], ['sync-failed', 'sync']);
  r = await run(d(), { exec: stubExec([[(l) => / up -d/.test(l), { code: 1, output: 'service app failed' }], [(l) => / logs /.test(l), { output: 'Error: boom' }]]), env: 'vps' });
  assert.deepStrictEqual([r.code, r.failedStep], ['up-failed', 'up']);
  assert.match(r.output, /service app failed/); assert.match(r.output, /Error: boom/);
});

// ---- the environment itself ---------------------------------------------------------------------------------------

test('no environment / an unknown one / an invalid one: coded, nothing runs', async () => {
  const exec = stubExec();
  let r = await run(project(undefined, {}), { exec });
  assert.deepStrictEqual([r.ok, r.code], [false, 'no-environment']);
  r = await run(project({ local: LOCAL }), { exec, env: 'prod' });
  assert.strictEqual(r.code, 'no-environment'); assert.match(r.reason, /have: local/);
  r = await run(project({ local: { type: 'ssh', host: '-oProxyCommand=x', user: 'u', path: '/srv/x' } }), { exec });
  assert.strictEqual(r.code, 'bad-config');
  assert.strictEqual(exec.calls.length, 0);
});

test('two deliveries to the same environment at once: the second is refused and does not overwrite the first\'s record', async () => {
  const d = project({ local: { type: 'compose' } });
  let release; const gate = new Promise((res) => { release = res; });
  const exec = stubExec([[(l) => /build$/.test(l), () => gate.then(() => ({}))]]);
  const first = run(d, { exec, http: stubHttp({}) });
  await new Promise((r) => setTimeout(r, 20));
  const second = await run(d, { exec: stubExec(), http: stubHttp({}) });
  assert.strictEqual(second.code, 'busy');
  assert.strictEqual(store.readRuntime(d).delivery.status, 'running');
  assert.strictEqual(deliver.status(d).running, true);
  release();
  assert.strictEqual((await first).ok, true);
  assert.strictEqual(deliver.status(d).running, false);
});

test('onStep / onUpdate: progress while it runs (a failing step carries its reason)', async () => {
  const d = project({ local: LOCAL });
  const steps = [], updates = [];
  await run(d, { exec: stubExec([[(l) => /build$/.test(l), { code: 1, output: 'nope' }]]), onStep: (s) => steps.push(s), onUpdate: (u) => updates.push(u.status) });
  assert.deepStrictEqual(steps.map((s) => [s.name, s.ok]), [['docker', true], ['compose-file', true], ['build', false]]);
  assert.match(steps.at(-1).reason, /nope/);
  assert.strictEqual(updates[0], 'running'); assert.strictEqual(updates.at(-1), 'failed');
});

// ---- check:health of the workflow ---------------------------------------------------------------------------------

test('checkHealth: nothing configured or no url blocks at once; down is retryable; up is ok', async () => {
  let r = await deliver.checkHealth(project(undefined, {}), {});
  assert.deepStrictEqual([r.ok, r.retry], [false, false]); assert.match(r.reason, /no environment configured/);
  r = await deliver.checkHealth(project({ local: { type: 'compose' } }), {});
  assert.deepStrictEqual([r.ok, r.retry], [false, false]); assert.match(r.reason, /has no url to check/);
  const d = project({ local: LOCAL });
  r = await deliver.checkHealth(d, { ...clock(), http: stubHttp(() => ({ status: 502, length: 0 })), timeoutSec: 3 });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.retry, undefined); assert.match(r.reason, /answered 502/); assert.match(r.reason, /spectoflow deliver --env=local/);
  r = await deliver.checkHealth(d, { ...clock(), http: stubHttp({ 'http://localhost:3000/health': { status: 204, length: 0 } }) });
  assert.deepStrictEqual([r.ok, r.url, r.status], [true, 'http://localhost:3000/health', 204]);
});

test('checkHealth checks the environment the last delivery went to', async () => {
  const d = project({ local: LOCAL, vps: SSH });
  store.updateRuntime(d, (rt) => { rt.delivery = { env: 'vps', ok: true }; });
  const asked = [];
  const r = await deliver.checkHealth(d, { ...clock(), http: stubHttp((url) => { asked.push(url); return OK; }) });
  assert.strictEqual(r.env, 'vps'); assert.deepStrictEqual(asked, ['https://app.example.com/health']);
  assert.strictEqual((await deliver.checkHealth(d, { ...clock(), env: 'local', http: stubHttp(() => OK) })).env, 'local');
});

test('the workflow engine runs check:health through the stub: blocked while down, done once up', async () => {
  const flow = require('../lib/flow');
  const d = project({ local: LOCAL });
  fs.mkdirSync(path.join(d, '.spectoflow', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), '- [x] Ship {cap:x check:health max:1}\n');
  const { state } = flow.startRun(d, { request: 'x' });
  flow.begin(d, state.runId, 'ship');
  const down = await flow.finish(d, state.runId, 'ship', { summary: 'delivered' }, { health: { ...clock(), http: stubHttp(() => ({ status: 503, length: 0 })), timeoutSec: 2 } });
  assert.notStrictEqual(down.state.nodes.ship.state, 'done');
  assert.match(down.check.reason, /not healthy/);
  const d2 = project({ local: LOCAL });
  fs.mkdirSync(path.join(d2, '.spectoflow', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(d2, '.spectoflow', 'workflow.md'), '- [x] Ship {cap:x check:health}\n');
  const s2 = flow.startRun(d2, { request: 'x' }).state;
  flow.begin(d2, s2.runId, 'ship');
  const up = await flow.finish(d2, s2.runId, 'ship', { summary: 'delivered' }, { health: { ...clock(), http: stubHttp({ 'http://localhost:3000/health': OK }) } });
  assert.strictEqual(up.state.nodes.ship.state, 'done');
});

// ---- the real HTTP client and the smoke-spec finder ----------------------------------------------------------------

test('defaultHttp / waitHealthy against a real local server (down, then up)', async () => {
  let up = false;
  const server = http.createServer((req, res) => { if (!up) { res.statusCode = 503; return res.end('starting'); } res.statusCode = req.url === '/redirect' ? 302 : 200; if (req.url === '/redirect') res.setHeader('location', '/health'); res.end('ok'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepStrictEqual(await deliver.defaultHttp(base + '/health'), { status: 503, length: 8 });
    const early = await deliver.waitHealthy(base + '/health', { http: deliver.defaultHttp, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now }, { timeoutSec: 0.3 });
    assert.strictEqual(early.ok, false);
    setTimeout(() => { up = true; }, 300);
    const late = await deliver.waitHealthy(base + '/health', { http: deliver.defaultHttp, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now }, { timeoutSec: 5 });
    assert.deepStrictEqual([late.ok, late.status], [true, 200]);
    assert.strictEqual((await deliver.defaultHttp(base + '/redirect', { redirect: 'manual' })).status, 302);
  } finally { server.close(); }
  assert.ok((await deliver.defaultHttp('http://127.0.0.1:1/', { timeoutMs: 500 })).error);
});

test('defaultExec: no shell — an argument is never interpreted; a missing program is notFound; a timeout is reported', async () => {
  const marker = path.join(os.tmpdir(), 'stf-deliver-injected-' + process.pid);
  const r = await deliver.defaultExec(process.execPath, ['-e', 'console.log(process.argv[1])', '--', `x; touch ${marker}`], {});
  assert.strictEqual(r.code, 0); assert.match(r.output, /x; touch/); assert.ok(!fs.existsSync(marker));
  assert.strictEqual((await deliver.defaultExec('spectoflow-no-such-program-xyz', [], {})).notFound, true);
  const slow = await deliver.defaultExec(process.execPath, ['-e', 'setInterval(function () {}, 1000)'], { timeoutMs: 200 });
  assert.strictEqual(slow.timedOut, true);
});

test('findSmokeSpec: needs a Playwright config and a *smoke*.spec file; skips node_modules', () => {
  const none = project({}, { 'e2e/smoke.spec.ts': '' });
  assert.strictEqual(deliver.findSmokeSpec(none), null, 'a spec without a Playwright config is not Playwright');
  const d = project({}, { 'playwright.config.mjs': '', 'node_modules/pkg/smoke.spec.js': '', 'tests/e2e/Smoke-home.test.ts': '' });
  assert.strictEqual(deliver.findSmokeSpec(d), 'tests/e2e/Smoke-home.test.ts');
});
