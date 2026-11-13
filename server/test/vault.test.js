'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createVault, vaultFromEnv, rotateSecrets, inspectSecrets, generateKey, parseKey, VaultError } = require('../src/vault');
const { createDb } = require('../src/db');

const KEY_A = generateKey();
const KEY_B = generateKey();
const SECRET = 'sk-ant-api03-FAKE-secret-value-0123456789';

test('encrypt then decrypt returns the secret; the envelope shows neither the secret nor the key', () => {
  const v = createVault({ key: KEY_A });
  const env = v.encrypt(SECRET, 'agent-account', 'acc1');
  assert.match(env, /^v1\.[0-9a-f]{8}\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.ok(!env.includes(SECRET) && !env.includes('FAKE'));
  assert.strictEqual(v.decrypt(env, 'agent-account', 'acc1'), SECRET);
  assert.notStrictEqual(env, v.encrypt(SECRET, 'agent-account', 'acc1'), 'a fresh IV each time');
});

test('a damaged envelope is detected (any byte of the ciphertext, the tag or the IV)', () => {
  const v = createVault({ key: KEY_A });
  const parts = v.encrypt(SECRET, 'agent-account', 'acc1').split('.');
  for (const i of [2, 3, 4]) {
    const raw = Buffer.from(parts[i], 'base64url');
    raw[0] ^= 1;
    const damaged = parts.map((p, j) => (j === i ? raw.toString('base64url') : p)).join('.');
    assert.throws(() => v.decrypt(damaged, 'agent-account', 'acc1'), (e) => e instanceof VaultError && e.code === 'tampered', `part ${i}`);
  }
  assert.throws(() => v.decrypt('not-an-envelope', 'agent-account', 'acc1'), (e) => e.code === 'bad-envelope');
  assert.throws(() => v.decrypt(null, 'agent-account', 'acc1'), (e) => e.code === 'bad-envelope');
});

test('an envelope is bound to its row: copied to another account, or another purpose, it does not open', () => {
  const v = createVault({ key: KEY_A });
  const env = v.encrypt(SECRET, 'agent-account', 'acc1');
  assert.throws(() => v.decrypt(env, 'agent-account', 'acc2'), (e) => e.code === 'tampered');
  assert.throws(() => v.decrypt(env, 'repo-token', 'acc1'), (e) => e.code === 'tampered');
});

test('a different key is told apart from a damaged envelope', () => {
  const env = createVault({ key: KEY_A }).encrypt(SECRET, 'agent-account', 'acc1');
  const other = createVault({ key: KEY_B });
  assert.throws(() => other.decrypt(env, 'agent-account', 'acc1'), (e) => e.code === 'wrong-key' && /sealed with vault key/.test(e.message));
  assert.notStrictEqual(createVault({ key: KEY_A }).keyId, other.keyId);
});

test('keys must be 32 random bytes in base64; anything else is refused, never silently replaced', () => {
  for (const bad of ['', 'short', 'x'.repeat(44), crypto.randomBytes(16).toString('base64'), crypto.randomBytes(33).toString('base64'), '!!!' + KEY_A.slice(3)]) {
    assert.throws(() => parseKey(bad), (e) => e.code === 'bad-key', JSON.stringify(bad));
  }
  assert.throws(() => vaultFromEnv({ SPECTOFLOW_VAULT_KEY: 'nope' }, { insecureDev: true }), (e) => e.code === 'bad-key', 'even under --insecure-dev');
  assert.strictEqual(parseKey(KEY_A).length, 32);
});

test('without a key the vault is unavailable and says how to fix it; --insecure-dev makes an ephemeral one', () => {
  const none = vaultFromEnv({}, {});
  assert.strictEqual(none.available, false);
  assert.throws(() => none.encrypt(SECRET, 'agent-account', 'a'), (e) => e.code === 'unavailable' && /SPECTOFLOW_VAULT_KEY/.test(e.message));
  assert.throws(() => none.decrypt('v1.a.b.c.d', 'agent-account', 'a'), (e) => e.code === 'unavailable');

  const dev = vaultFromEnv({}, { insecureDev: true });
  assert.ok(dev.available && dev.ephemeral);
  assert.strictEqual(dev.decrypt(dev.encrypt('x', 'p', 'i'), 'p', 'i'), 'x');
  assert.notStrictEqual(vaultFromEnv({}, { insecureDev: true }).keyId, dev.keyId, 'a new key for every process');

  const real = vaultFromEnv({ SPECTOFLOW_VAULT_KEY: KEY_A }, { insecureDev: true });
  assert.ok(real.available && !real.ephemeral, 'a configured key wins over the ephemeral one');
});

async function dbWithAccounts(n) {
  const db = await createDb('sqlite::memory:'); await db.migrate();
  const owner = await db.createUser('vault-owner@example.com', 'a-real-password-123');
  const vault = createVault({ key: KEY_A });
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = db.newAccountId();
    await db.createAccount({ id, ownerUserId: owner.id, agent: 'claude', kind: 'api_key', label: 'k' + i, secretEnvelope: vault.encrypt(SECRET + i, 'agent-account', id), keyHint: '…' + i, fingerprint: 'f' + i });
    ids.push(id);
  }
  return { db, vault, ids, owner };
}

test('rotation re-seals every secret under the new key; the old key stops working', async () => {
  const { db, vault, ids } = await dbWithAccounts(3);
  try {
    const next = createVault({ key: KEY_B });
    assert.strictEqual(await rotateSecrets(db.knex, vault, next), 3);
    for (let i = 0; i < ids.length; i++) {
      const env = await db.getSecretEnvelope(ids[i]);
      assert.strictEqual(next.decrypt(env, 'agent-account', ids[i]), SECRET + i);
      assert.throws(() => vault.decrypt(env, 'agent-account', ids[i]), (e) => e.code === 'wrong-key');
    }
    assert.deepStrictEqual(await inspectSecrets(db.knex, next), { total: 3, readable: 3 });
    assert.deepStrictEqual(await inspectSecrets(db.knex, vault), { total: 3, readable: 0 });
  } finally { await db.destroy(); }
});

test('rotation is all or nothing: one unreadable secret aborts it and nothing is changed', async () => {
  const { db, vault, ids, owner } = await dbWithAccounts(2);
  try {
    // A third secret sealed with a different key: it cannot be opened with the current one.
    const id = db.newAccountId();
    await db.createAccount({ id, ownerUserId: owner.id, agent: 'claude', kind: 'api_key', label: 'foreign', secretEnvelope: createVault({ key: generateKey() }).encrypt('x', 'agent-account', id), keyHint: '…x', fingerprint: 'fx' });
    const before = await Promise.all(ids.map((i) => db.getSecretEnvelope(i)));
    await assert.rejects(() => rotateSecrets(db.knex, vault, createVault({ key: KEY_B })), (e) => e instanceof VaultError);
    assert.deepStrictEqual(await Promise.all(ids.map((i) => db.getSecretEnvelope(i))), before, 'untouched');
    assert.deepStrictEqual(await inspectSecrets(db.knex, vault), { total: 3, readable: 2 });
  } finally { await db.destroy(); }
});

test('a secret copied from one account row to another is refused when read back', async () => {
  const { db, vault, ids } = await dbWithAccounts(2);
  try {
    await db.knex('agent_accounts').where({ id: ids[1] }).update({ secret_ciphertext: await db.getSecretEnvelope(ids[0]) });
    const copied = await db.getSecretEnvelope(ids[1]);
    assert.throws(() => vault.decrypt(copied, 'agent-account', ids[1]), (e) => e.code === 'tampered');
    assert.strictEqual(vault.decrypt(copied, 'agent-account', ids[0]), SECRET + 0, 'still opens as the row it was sealed for');
  } finally { await db.destroy(); }
});
