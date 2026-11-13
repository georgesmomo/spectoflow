'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const cli = require('../lib/deliver-cli');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const plain = { g: String, y: String, dim: String, bold: String, cy: String, amber: String };

function project(config = {}, files = {}) {
  const d = tmpDir('stf-dcli-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', ...config }, null, 2));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(d, f), text);
  return d;
}
const cfg = (d) => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
async function call(d, argv, deliverOpts) {
  const lines = [];
  const code = await cli.main(argv, { cwd: d, c: plain, out: (l) => lines.push(l), deliverOpts });
  return { code, text: lines.join('\n') };
}
const okExec = async () => ({ code: 0, output: '' });
const okHttp = async () => ({ status: 200, length: 5 });
const fast = { sleep: async () => {}, now: (() => { let t = 0; return () => (t += 10); })() };

test('env add / list / remove: validated, written to config.json, JSON for scripts', async () => {
  const d = project({ language: 'en' });
  let r = await call(d, ['env', 'add', 'local', '--url=http://localhost:3000', '--health=/health']);
  assert.strictEqual(r.code, 0); assert.match(r.text, /environment local saved/);
  assert.deepStrictEqual(cfg(d).environments.local, { type: 'compose', url: 'http://localhost:3000', health: '/health' });
  r = await call(d, ['env', 'add', 'vps', '--host=app.example.com', '--user=deploy', '--path=/srv/app', '--url=https://app.example.com', '--port=2222', '--timeout=90']);
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(cfg(d).environments.vps, { type: 'ssh', url: 'https://app.example.com', timeoutSec: 90, host: 'app.example.com', user: 'deploy', port: 2222, path: '/srv/app' });
  r = await call(d, ['env', '--json']);
  const j = JSON.parse(r.text);
  assert.deepStrictEqual(j.environments.map((e) => e.name), ['local', 'vps']); assert.strictEqual(j.last, null);
  r = await call(d, ['env', 'list']);
  assert.match(r.text, /local\s+compose docker-compose\.yml\s+http:\/\/localhost:3000\/health/); assert.match(r.text, /vps\s+ssh deploy@app\.example\.com:\/srv\/app/);
  r = await call(d, ['env', 'remove', 'vps']);
  assert.strictEqual(r.code, 0); assert.deepStrictEqual(Object.keys(cfg(d).environments), ['local']);
  r = await call(d, ['env', 'remove', 'vps']);
  assert.match(r.text, /no environment named "vps"/);
  assert.strictEqual(cfg(d).language, 'en');
});

test('env add refuses what could become a command-line option or a path escape, and writes nothing', async () => {
  const d = project();
  for (const args of [['--host=-oProxyCommand=x', '--user=u', '--path=/srv/a'], ['--host=h', '--user=u', '--path=/srv/../x'], ['--file=../x.yml'], ['--url=file:///etc/passwd']]) {
    const r = await call(d, ['env', 'add', 'x', ...args]);
    assert.strictEqual(r.code, 1, args.join(' ')); assert.match(r.text, /^! x: /);
  }
  assert.strictEqual(cfg(d).environments, undefined);
  assert.strictEqual((await call(d, ['env', 'add'])).code, 1);
  assert.strictEqual((await call(d, ['env', 'bogus'])).code, 1);
});

test('env add keeps the project card in step when one is already saved', async () => {
  const d = project({}, { 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) });
  const card = require('../lib/project-card');
  await call(d, ['env', 'add', 'local', '--url=http://localhost:3000']);
  assert.strictEqual(card.status(d).saved, false, 'no card yet: nothing is written behind the user\'s back');
  card.write(d);
  await call(d, ['env', 'add', 'vps', '--host=h.example.com', '--user=u', '--path=/srv/a']);
  assert.strictEqual(card.status(d).stale, false);
  assert.match(fs.readFileSync(path.join(d, '.spectoflow', 'memory.md'), 'utf8'), /vps/);
});

test('deliver: a log of the steps, then the verdict; exit 0 only when delivered', async () => {
  const d = project({ environments: { local: { type: 'compose', url: 'http://localhost:3000', health: '/health' } } }, { 'docker-compose.yml': '' });
  const r = await call(d, ['deliver'], { exec: okExec, http: okHttp, ...fast });
  assert.strictEqual(r.code, 0);
  assert.match(r.text, /spectoflow deliver — local \(compose docker-compose\.yml\)/);
  for (const s of ['docker', 'compose-file', 'build', 'up', 'health', 'smoke']) assert.match(r.text, new RegExp(`✓ ${s}`));
  assert.match(r.text, /health http:\/\/localhost:3000\/health → 200/); assert.match(r.text, /delivered to local — http:\/\/localhost:3000/);
});

test('deliver --json prints the structured result; a failure prints its code and the output tail and exits 1', async () => {
  const d = project({ environments: { local: { type: 'compose' } } }, { 'docker-compose.yml': '' });
  const failing = async (cmd, args) => (args.includes('build') ? { code: 1, output: 'a\nb\nERROR: no space left on device' } : { code: 0, output: '' });
  let r = await call(d, ['deliver', '--json'], { exec: failing, ...fast });
  assert.strictEqual(r.code, 1);
  const j = JSON.parse(r.text);
  assert.deepStrictEqual([j.ok, j.code, j.failedStep, j.env], [false, 'build-failed', 'build', 'local']);
  r = await call(d, ['deliver'], { exec: failing, ...fast });
  assert.strictEqual(r.code, 1);
  assert.match(r.text, /✗ build/); assert.match(r.text, /! build-failed \(step build\): docker compose build failed/); assert.match(r.text, /no space left on device/);
  r = await call(d, ['deliver', '--env=prod'], { exec: okExec });
  assert.match(r.text, /no-environment/);
});

test('through the real CLI: env add / list / deliver with nothing to deliver', () => {
  const d = project();
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: d, encoding: 'utf8' });
  assert.strictEqual(run('env', 'add', 'local', '--url=http://localhost:3999').status, 0);
  const list = JSON.parse(run('env', '--json').stdout);
  assert.strictEqual(list.environments[0].url, 'http://localhost:3999');
  const nothing = project();
  const r = spawnSync(process.execPath, [BIN, 'deliver', '--json'], { cwd: nothing, encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(JSON.parse(r.stdout).code, 'no-environment');
  assert.match(execFileSync(process.execPath, [BIN, 'deliver', '-h'], { encoding: 'utf8' }), /docker compose up -d --wait/);
  const outside = spawnSync(process.execPath, [BIN, 'env'], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.strictEqual(outside.status, 1); assert.match(outside.stdout, /No spectoflow project here/);
});
