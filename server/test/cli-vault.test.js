'use strict';
// `node cli.js vault …`: a fresh key, status, and rotation of the master key, run as an operator would.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const CLI = path.resolve(__dirname, '..', 'cli.js');
const { createDb } = require('../src/db');
const { createVault, generateKey, parseKey } = require('../src/vault');
const { tmpDir } = require('./helpers/tmp');

const dbUrl = () => 'sqlite:' + path.join(tmpDir('stf-srv-vault-'), 'db.sqlite');
const run = (url, args, env = {}) => {
  const r = spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_VAULT_KEY: '', SPECTOFLOW_VAULT_KEY_NEW: '', DATABASE_URL: url, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('vault key prints a valid fresh key and needs no database', () => {
  const r = run(undefined, ['vault', 'key']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(parseKey(r.out.trim()).length, 32);
  assert.notStrictEqual(run(undefined, ['vault', 'key']).out, r.out);
});

test('vault status and rotate, end to end', async () => {
  const url = dbUrl();
  assert.strictEqual(run(url, ['migrate']).code, 0);
  const keyA = generateKey();
  const db = await createDb(url);
  const owner = await db.createUser('vault-cli@example.com', 'password-123456');
  const vault = createVault({ key: keyA });
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const id = db.newAccountId();
    await db.createAccount({ id, ownerUserId: owner.id, agent: 'claude', kind: 'api_key', label: 'k' + i, secretEnvelope: vault.encrypt('sk-ant-FAKE-secret-' + i + '-0123456789', 'agent-account', id), keyHint: '…' + i, fingerprint: 'f' + i });
    ids.push(id);
  }
  await db.destroy();

  assert.match(run(url, ['vault', 'status']).out, /no key set/);
  let s = run(url, ['vault', 'status'], { SPECTOFLOW_VAULT_KEY: keyA });
  assert.match(s.out, new RegExp(`key ${vault.keyId} — 2 of 2`));
  assert.strictEqual(s.code, 0);
  assert.strictEqual(run(url, ['vault', 'status'], { SPECTOFLOW_VAULT_KEY: 'garbage' }).code, 1, 'a malformed key is refused');

  // Refusals: no current key, no new key, same key, bad new key.
  assert.strictEqual(run(url, ['vault', 'rotate']).code, 1);
  assert.match(run(url, ['vault', 'rotate'], { SPECTOFLOW_VAULT_KEY: keyA }).err, /SPECTOFLOW_VAULT_KEY_NEW|--generate/);
  assert.match(run(url, ['vault', 'rotate'], { SPECTOFLOW_VAULT_KEY: keyA, SPECTOFLOW_VAULT_KEY_NEW: keyA }).err, /same as the current/);
  assert.strictEqual(run(url, ['vault', 'rotate'], { SPECTOFLOW_VAULT_KEY: keyA, SPECTOFLOW_VAULT_KEY_NEW: 'nope' }).code, 1);
  // The wrong current key aborts and changes nothing.
  const wrong = run(url, ['vault', 'rotate'], { SPECTOFLOW_VAULT_KEY: generateKey(), SPECTOFLOW_VAULT_KEY_NEW: generateKey() });
  assert.strictEqual(wrong.code, 1);
  assert.match(wrong.err, /nothing changed/);
  assert.match(run(url, ['vault', 'status'], { SPECTOFLOW_VAULT_KEY: keyA }).out, /2 of 2/);

  // The real rotation, with a generated key.
  const r = run(url, ['vault', 'rotate', '--generate'], { SPECTOFLOW_VAULT_KEY: keyA });
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.out, /2 secret\(s\) re-sealed/);
  const keyB = r.out.match(/\n\s+(\S{44})\n/)[1];
  assert.strictEqual(parseKey(keyB).length, 32);
  s = run(url, ['vault', 'status'], { SPECTOFLOW_VAULT_KEY: keyB });
  assert.match(s.out, /2 of 2/);
  s = run(url, ['vault', 'status'], { SPECTOFLOW_VAULT_KEY: keyA });
  assert.match(s.out, /0 of 2/);
  assert.strictEqual(s.code, 1, 'the old key no longer opens them');

  // The rotation is on the platform audit log, with counts and key ids but no key.
  const db2 = await createDb(url);
  try {
    const entry = (await db2.listAudit({ action: 'vault.rotate' })).entries[0];
    assert.deepStrictEqual(entry.detail, { resealed: 2, fromKey: vault.keyId, toKey: createVault({ key: keyB }).keyId });
    assert.strictEqual(entry.actor, null);
    assert.ok(!JSON.stringify(entry).includes(keyA) && !JSON.stringify(entry).includes(keyB));
    assert.strictEqual(createVault({ key: keyB }).decrypt(await db2.getSecretEnvelope(ids[0]), 'agent-account', ids[0]), 'sk-ant-FAKE-secret-0-0123456789');
  } finally { await db2.destroy(); }
});
