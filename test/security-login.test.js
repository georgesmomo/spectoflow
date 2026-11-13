'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const run = (home, args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(46000 + Math.floor(Math.random() * 1000)) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.on('close', (status) => resolve({ status, stdout }));
});

test('M7: dashboard login refuses a plain http:// URL unless it is this machine', async () => {
  const home = tmpDir('stf-seclogin-');
  for (const url of ['http://dashboard.example.com', 'http://192.168.1.10:3000', 'http://10.0.0.5', 'http://localhost.evil.example']) {
    const r = await run(home, ['dashboard', 'login', `--url=${url}`, '--token=spf_x']);
    assert.strictEqual(r.status, 1, url);
    assert.match(r.stdout, /must be https/i, url);
    assert.ok(!fs.existsSync(path.join(home, 'dashboard', 'remote.json')), url);
  }
  // local http stays accepted (it gets as far as trying to reach the server) — including the IPv6 loopback
  for (const url of ['http://localhost:9', 'http://127.0.0.1:9', 'http://[::1]:9']) {
    const r = await run(home, ['dashboard', 'login', `--url=${url}`, '--token=spf_x']);
    assert.doesNotMatch(r.stdout, /must be https/i, url);
    assert.match(r.stdout, /could not reach/i, url);
  }
});
