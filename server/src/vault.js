'use strict';
/*
 * The vault: secrets (agent API keys, repository tokens, the GitHub App's private key) encrypted at rest with AES-256-GCM
 * under a server master key that lives in the environment, never in the database.
 *
 *   SPECTOFLOW_VAULT_KEY   32 random bytes, base64 (`openssl rand -base64 32`, or `node cli.js vault key`).
 *
 * An envelope is `v1.<key id>.<iv>.<tag>.<ciphertext>` (base64url parts). The key id (a keyed hash of the key, never the key)
 * says which master key sealed it, so a wrong key is told apart from a damaged envelope. Every envelope is bound to the row it
 * belongs to through GCM's associated data (`purpose:id`): copying one account's ciphertext into another row fails to open.
 *
 * Without a key the server still starts (an upgrade must not break an instance that never stores a secret), but storing a
 * secret is refused — except under --insecure-dev, which makes an ephemeral key and says so (what it seals does not survive a
 * restart). A malformed key refuses to boot: it is never silently replaced.
 */
const crypto = require('crypto');

class VaultError extends Error {
  constructor(code, message) { super(message); this.name = 'VaultError'; this.code = code; }
}

// The columns that hold an envelope: rotation re-seals every one of them (and a new secret column must be listed here, or a rotation
// would leave it sealed under the old key).
const SECRET_COLUMNS = [
  { table: 'agent_accounts', idColumn: 'id', column: 'secret_ciphertext', purpose: 'agent-account' },
  { table: 'integrations', idColumn: 'provider', column: 'client_secret_ciphertext', purpose: 'integration-client-secret' },
  { table: 'integrations', idColumn: 'provider', column: 'private_key_ciphertext', purpose: 'integration-private-key' },
  { table: 'integrations', idColumn: 'provider', column: 'webhook_secret_ciphertext', purpose: 'integration-webhook-secret' },
  { table: 'repo_connections', idColumn: 'id', column: 'secret_ciphertext', purpose: 'repo-connection' },
  { table: 'oidc_config', idColumn: 'id', column: 'client_secret_ciphertext', purpose: 'oidc-client-secret' },
];

function parseKey(b64) {
  const text = typeof b64 === 'string' ? b64.trim() : '';
  const key = Buffer.from(text, 'base64');
  // Buffer.from is lenient about junk: check it really is canonical base64 of exactly 32 bytes.
  if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== text.replace(/=+$/, '')) {
    throw new VaultError('bad-key', 'The vault key must be 32 random bytes, base64-encoded (generate one with: openssl rand -base64 32).');
  }
  return key;
}
const keyIdOf = (key) => crypto.createHmac('sha256', key).update('spectoflow-vault-key-id').digest('hex').slice(0, 8);
const aadOf = (purpose, id) => Buffer.from(`spectoflow-vault:${purpose}:${id}`, 'utf8');

function createVault({ key, ephemeral = false } = {}) {
  const k = key ? (Buffer.isBuffer(key) ? key : parseKey(key)) : null;
  if (k && k.length !== 32) throw new VaultError('bad-key', 'The vault key must be 32 bytes.');
  const keyId = k ? keyIdOf(k) : null;
  const need = () => { if (!k) throw new VaultError('unavailable', 'The vault is not configured on this server: set SPECTOFLOW_VAULT_KEY (openssl rand -base64 32).'); };

  function encrypt(plaintext, purpose, id) {
    need();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
    cipher.setAAD(aadOf(purpose, id));
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    return ['v1', keyId, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }
  function decrypt(envelope, purpose, id) {
    need();
    const parts = typeof envelope === 'string' ? envelope.split('.') : [];
    if (parts.length !== 5 || parts[0] !== 'v1') throw new VaultError('bad-envelope', 'This secret is not in a format the vault understands.');
    if (parts[1] !== keyId) throw new VaultError('wrong-key', `This secret was sealed with vault key ${parts[1]}, but the server holds key ${keyId}.`);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(parts[2], 'base64url'));
      decipher.setAAD(aadOf(purpose, id));
      decipher.setAuthTag(Buffer.from(parts[3], 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64url')), decipher.final()]).toString('utf8');
    } catch (_) {
      throw new VaultError('tampered', 'This secret failed its integrity check: it was altered, or it belongs to another record.');
    }
  }
  return { available: !!k, ephemeral: !!ephemeral && !!k, keyId, encrypt, decrypt };
}

// The vault a process boots with. `env` is process.env (or a test's own object).
function vaultFromEnv(env, { insecureDev = false } = {}) {
  const raw = env.SPECTOFLOW_VAULT_KEY;
  if (raw && String(raw).trim()) return createVault({ key: parseKey(raw) });
  if (insecureDev) return createVault({ key: crypto.randomBytes(32), ephemeral: true });
  return createVault({});
}

// Re-seals every secret from `oldVault` to `newVault` in ONE transaction: if any envelope cannot be opened with the old key,
// nothing changes. → how many secrets were re-sealed.
async function rotateSecrets(knex, oldVault, newVault) {
  if (!oldVault.available || !newVault.available) throw new VaultError('unavailable', 'Rotation needs both the current and the new key.');
  let n = 0;
  await knex.transaction(async (trx) => {
    for (const { table, idColumn, column, purpose } of SECRET_COLUMNS) {
      const rows = await trx(table).whereNotNull(column).select(idColumn, column);
      for (const row of rows) {
        const id = row[idColumn];
        const plain = oldVault.decrypt(row[column], purpose, id);
        await trx(table).where({ [idColumn]: id }).update({ [column]: newVault.encrypt(plain, purpose, id) });
        n++;
      }
    }
  });
  return n;
}

// How many secrets there are and how many the given vault can open (never decrypts into the output).
async function inspectSecrets(knex, vault) {
  let total = 0, readable = 0;
  for (const { table, idColumn, column, purpose } of SECRET_COLUMNS) {
    for (const row of await knex(table).whereNotNull(column).select(idColumn, column)) {
      total++;
      try { vault.decrypt(row[column], purpose, row[idColumn]); readable++; } catch (_) { /* counted as unreadable */ }
    }
  }
  return { total, readable };
}

const generateKey = () => crypto.randomBytes(32).toString('base64');

module.exports = { createVault, vaultFromEnv, rotateSecrets, inspectSecrets, generateKey, parseKey, VaultError, SECRET_COLUMNS };
