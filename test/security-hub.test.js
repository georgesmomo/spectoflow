'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

const HUB = path.resolve(__dirname, '..', 'lib', 'dashboard', 'hub-server.js');

function startHub(home, port) {
  return new Promise((resolve) => {
    const srv = spawn(process.execPath, [HUB], { env: { ...process.env, SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(port) } });
    srv.stdout.on('data', (d) => { if (/hub →/.test(d.toString())) resolve(srv); });
  });
}
const get = (port, p, headers = {}) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port, path: p, headers }, (res) => { res.resume(); res.on('end', () => resolve(res)); });
});

test('M4: every hub response forbids framing (no clickjacking of a page that launches agents)', async () => {
  const home = tmpDir('stf-sechub-');
  const port = 5500 + Math.floor(Math.random() * 100);
  const srv = await startHub(home, port);
  try {
    for (const [p, headers] of [['/', {}], ['/api/hub/projects', {}], ['/nope', {}], ['/', { Host: 'evil.example' }]]) {
      const res = await get(port, p, headers);
      assert.strictEqual(res.headers['x-frame-options'], 'DENY', `${p} ${JSON.stringify(headers)}`);
      assert.strictEqual(res.headers['content-security-policy'], "frame-ancestors 'none'", p);
    }
  } finally { srv.kill(); }
});
