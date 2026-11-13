'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const home = () => tmpDir('stf-cli-dinit-');
const run = (h, args, opts = {}) => execFileSync('node', [BIN, ...args], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: h }, ...opts });

test('dashboard init creates the default workspace and reports where it is', () => {
  const h = home();
  const out = run(h, ['dashboard', 'init']);
  assert.match(out, /workspace/i);
  assert.ok(fs.existsSync(path.join(h, 'dashboard', 'dashboard.json')));
});

test('dashboard init --path --port --name writes them and points the global config at the path', () => {
  const h = home();
  const target = path.join(h, 'team-hub');
  run(h, ['dashboard', 'init', `--path=${target}`, '--port=4555', '--name=Team']);
  const s = JSON.parse(fs.readFileSync(path.join(target, 'dashboard.json'), 'utf8'));
  assert.strictEqual(s.port, 4555); assert.strictEqual(s.name, 'Team');
  assert.strictEqual(run(h, ['config', 'get', 'dashboard.path']).trim(), target);
});

test('spectoflow dashboard with no TTY and no dashboard.url stores the local default without prompting', () => {
  const h = home();
  // `status` exercises resolveDashboardUrl() without starting a server.
  run(h, ['dashboard', 'status'], { stdio: ['ignore', 'pipe', 'pipe'] });
  assert.strictEqual(run(h, ['config', 'get', 'dashboard.url']).trim(), 'http://localhost:4319');
});

test('spectoflow dashboard --url=<remote> stores it and no longer claims remote dashboards are unsupported', () => {
  const h = home();
  const out = run(h, ['dashboard', 'status', '--url=https://dashboard.example.com'], { stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(!/later release/i.test(out));
  assert.match(out, /not logged in/i);   // a remote URL without a login → the hint to run `dashboard login`
  assert.strictEqual(run(h, ['config', 'get', 'dashboard.url']).trim(), 'https://dashboard.example.com');
});

test('dashboard login without arguments prints usage and exits 1', () => {
  const r = spawnSync('node', [BIN, 'dashboard', 'login'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: home() } });
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /Usage: spectoflow dashboard login/);
});

test('dashboard status --url=<malformed> exits with code 1 and prints a clean error message', () => {
  const h = home();
  const r = spawnSync('node', [BIN, 'dashboard', 'status', '--url=not-a-url'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: h }, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.notStrictEqual(r.status, 0, 'should exit with non-zero code');
  assert.match(r.stdout, /^!\s/, 'output should start with ! prefix (clean error, not a stack trace)');
  assert.match(r.stdout, /must be a URL|http/i, 'should explain the error');
  // Verify that the invalid URL was not stored in config (config should still use default or fail quietly)
  const cfgResult = spawnSync('node', [BIN, 'config', 'get', 'dashboard.url'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: h }, stdio: ['ignore', 'pipe', 'pipe'] });
  // The config should either have the default or be unset, definitely not the malformed one
  assert.ok(!cfgResult.stdout.includes('not-a-url'), 'malformed URL should not be stored in config');
});
