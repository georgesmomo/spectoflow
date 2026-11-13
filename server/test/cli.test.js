'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const CLI = path.resolve(__dirname, '..', 'cli.js');

function dbUrl() { return 'sqlite:' + path.join(tmpDir('stf-srv-cli-'), 'db.sqlite'); }
const run = (url, args) => execFileSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: url } });

test('migrate, then create a real owner account via signup, then token create prints the token once; list shows it active; revoke closes it', async () => {
  const url = dbUrl();
  run(url, ['migrate']);
  // token create now requires an existing owner account — create one directly via the db model
  // (no HTTP server involved in this CLI-only test), matching how a real admin would point the CLI
  // at an account created through the web /signup page.
  const { createDb } = require('../src/db');
  const db = await createDb(url);
  await db.createUser('ci-owner@example.com', 'password-123456');
  await db.destroy();
  const created = run(url, ['token', 'create', '--name=ci-box', '--owner-email=ci-owner@example.com']);
  const m = created.match(/token \(shown once.*\):\s*\n\s*\n\s*(spf_\S+)/s);
  assert.ok(m, created);
  const token = m[1];
  let list = run(url, ['token', 'list']);
  assert.match(list, /ci-box\s+active/);
  const id = list.trim().split(/\s+/)[0];
  const revoked = run(url, ['token', 'revoke', id]);
  assert.match(revoked, /revoked/);
  list = run(url, ['token', 'list']);
  assert.match(list, /ci-box\s+revoked/);
  assert.throws(() => run(url, ['token', 'create', '--name=x']));       // missing --owner-email
  assert.throws(() => run(url, ['token', 'create', '--name=x', '--owner-email=nobody@example.com'])); // unknown owner
});

test('admin create: creates a Platform Admin from --password-stdin, promotes an existing account, refuses a weak password and a missing TTY', async () => {
  const url = dbUrl();
  run(url, ['migrate']);
  const runIn = (args, input) => execFileSync('node', [CLI, ...args], { encoding: 'utf8', input, env: { ...process.env, DATABASE_URL: url }, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = runIn(['admin', 'create', '--email=boss@example.com', '--password-stdin'], 'a-long-enough-password\n');
  assert.match(out, /Platform Admin/);
  const { createDb } = require('../src/db');
  let db = await createDb(url);
  const boss = await db.findUserByEmail('boss@example.com');
  assert.ok(boss.email_verified_at);
  assert.strictEqual(await db.hasPlatformPermission(boss.id, 'platform.manage_users'), true);
  assert.strictEqual(await db.verifyPassword(boss, 'a-long-enough-password'), true);
  await db.createUser('plain@example.com', 'password-123456');
  await db.destroy();
  runIn(['admin', 'create', '--email=plain@example.com']); // existing account: promoted, no password needed
  db = await createDb(url);
  const plain = await db.findUserByEmail('plain@example.com');
  assert.strictEqual(await db.hasPlatformPermission(plain.id, 'platform.manage_users'), true);
  await db.destroy();
  assert.throws(() => runIn(['admin', 'create', '--email=weak@example.com', '--password-stdin'], 'short\n'));
  assert.throws(() => runIn(['admin', 'create', '--email=notty@example.com'], '')); // no TTY and no --password-stdin
  assert.throws(() => runIn(['admin', 'create', '--email=not-an-email', '--password-stdin'], 'a-long-enough-password\n'));
});
