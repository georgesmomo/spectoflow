#!/usr/bin/env node
'use strict';
/*
 * Admin CLI for the online dashboard server — migrations, the bootstrap Platform Admin, and machine
 * tokens. `admin create` is the only way to get a first Platform Admin on a real instance (the first
 * signup is NOT promoted automatically unless the server runs with --insecure-dev).
 */
const fs = require('fs');
const readline = require('readline');
const { createDb } = require('./src/db');
const { createAudit } = require('./src/audit');
const argv = process.argv.slice(2);
const flag = (name) => (argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || undefined;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Reads a password without echoing it (TTY), or from stdin when --password-stdin is given (scripts,
// docker exec). Never taken from an argument: it would land in the shell history and `ps`.
async function readPassword() {
  if (argv.includes('--password-stdin')) return fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  if (!process.stdin.isTTY) return null;
  const muted = { write(chunk) { if (!muted.on) process.stderr.write(chunk); return true; }, on: false };
  const rl = readline.createInterface({ input: process.stdin, output: muted, terminal: true });
  return new Promise((resolve) => {
    process.stderr.write('Password (12+ characters): ');
    muted.on = true;
    rl.question('', (answer) => { muted.on = false; process.stderr.write('\n'); rl.close(); resolve(answer); });
  });
}

// The vault (D85): the master key that seals agent API keys.
//   vault key               prints a fresh key (32 random bytes, base64) — set it as SPECTOFLOW_VAULT_KEY
//   vault status            which key the environment holds, and how many stored secrets it can open
//   vault rotate            re-seals every secret from SPECTOFLOW_VAULT_KEY to SPECTOFLOW_VAULT_KEY_NEW (or a freshly
//                           generated key with --generate, printed once), in one transaction: all or nothing.
// Stop the server first, rotate, put the new key in SPECTOFLOW_VAULT_KEY, start it again.
async function vaultCommand(db, sub) {
  const vaultLib = require('./src/vault');
  if (sub === 'key') { console.log(vaultLib.generateKey()); return; }
  let current;
  try { current = vaultLib.vaultFromEnv(process.env, {}); } catch (e) { console.error(`! SPECTOFLOW_VAULT_KEY: ${e.message}`); process.exitCode = 1; return; }
  if (sub === 'status') {
    if (!current.available) { console.log('vault: no key set (SPECTOFLOW_VAULT_KEY) — members cannot store API keys'); return; }
    const { total, readable } = await vaultLib.inspectSecrets(db.knex, current);
    console.log(`vault: key ${current.keyId} — ${readable} of ${total} stored secret(s) can be opened with it`);
    if (readable < total) { console.log('! some secrets were sealed with another key (or damaged); owners must add those accounts again'); process.exitCode = 1; }
    return;
  }
  if (sub === 'rotate') {
    if (!current.available) { console.error('! set SPECTOFLOW_VAULT_KEY to the CURRENT key first'); process.exitCode = 1; return; }
    let newKeyText = process.env.SPECTOFLOW_VAULT_KEY_NEW;
    const generated = argv.includes('--generate');
    if (generated) newKeyText = vaultLib.generateKey();
    if (!newKeyText) { console.error('! give the new key in SPECTOFLOW_VAULT_KEY_NEW, or pass --generate'); process.exitCode = 1; return; }
    let next;
    try { next = vaultLib.createVault({ key: vaultLib.parseKey(newKeyText) }); } catch (e) { console.error(`! new key: ${e.message}`); process.exitCode = 1; return; }
    if (next.keyId === current.keyId) { console.error('! the new key is the same as the current one'); process.exitCode = 1; return; }
    let n;
    try { n = await vaultLib.rotateSecrets(db.knex, current, next); }
    catch (e) { console.error(`! rotation aborted, nothing changed: ${e.message}`); process.exitCode = 1; return; }
    await createAudit({ db }).record(null, { action: 'vault.rotate', actorUserId: null, detail: { resealed: n, fromKey: current.keyId, toKey: next.keyId } });
    console.log(`✓ ${n} secret(s) re-sealed: key ${current.keyId} → ${next.keyId}`);
    if (generated) console.log(`  new key (shown once, store it now):\n\n  ${newKeyText}\n`);
    console.log('  Now set SPECTOFLOW_VAULT_KEY to the new key and start the server.');
    return;
  }
  console.error('Usage: node cli.js vault key | vault status | vault rotate [--generate]'); process.exitCode = 1;
}

async function main() {
  const [cmd, sub] = argv;
  if (cmd === 'vault' && sub === 'key') return vaultCommand(null, 'key'); // needs no database
  const db = await createDb(process.env.DATABASE_URL);
  try {
    if (cmd === 'migrate') { await db.migrate(); console.log('✓ migrations applied'); return; }
    if (cmd === 'admin' && sub === 'create') {
      const email = flag('email');
      if (!email || !EMAIL_RE.test(email)) { console.error('Usage: node cli.js admin create --email=you@example.com [--password-stdin]\n  Creates the account (asks for a password, or reads it from stdin) or promotes an existing one to Platform Admin.'); process.exitCode = 1; return; }
      let user = await db.findUserByEmail(email);
      if (!user) {
        const password = await readPassword();
        if (password === null) { console.error('! no TTY to ask the password on — pipe it with --password-stdin.'); process.exitCode = 1; return; }
        if (password.length < 12) { console.error('! the password must be at least 12 characters.'); process.exitCode = 1; return; }
        user = await db.createUser(email, password);
        await db.markEmailVerified(user.id); // created by the operator on the server itself
        console.log(`✓ account ${user.email} created`);
      }
      await db.assignPlatformRole(user.id, db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN);
      console.log(`✓ ${user.email} is a Platform Admin`);
      return;
    }
    // The administrator who can still sign in with a password when "single sign-on only" is on (D88): the way back in when the provider is down.
    if (cmd === 'admin' && sub === 'break-glass') {
      const email = flag('email');
      const off = argv.includes('--off');
      if (!email || !EMAIL_RE.test(email)) { console.error('Usage: node cli.js admin break-glass --email=<a Platform Admin> [--off]\n  Lets that administrator sign in with a password even when single sign-on only is on (--off takes it away).'); process.exitCode = 1; return; }
      const user = await db.findUserByEmail(email);
      if (!user) { console.error(`! no account with email "${email}"`); process.exitCode = 1; return; }
      if (!off && !(await db.isPlatformAdmin(user.id))) { console.error(`! ${user.email} is not a Platform Admin — a break-glass account must be one (node cli.js admin create --email=…)`); process.exitCode = 1; return; }
      if (off) {
        const cfg = await db.getOidcConfig();
        if (cfg && cfg.enabled && cfg.oidcOnly && (await db.isBreakGlass(user.id)) && (await db.countBreakGlassAdmins()) <= 1) { console.error('! single sign-on only is on and this is the last break-glass administrator: turn that off first (or name another one)'); process.exitCode = 1; return; }
      }
      await db.setBreakGlass(user.id, !off);
      await createAudit({ db }).record(null, { action: 'auth.break_glass_set', actorUserId: null, target: user.id, detail: { on: !off } });
      console.log(off ? `✓ ${user.email} is no longer a break-glass administrator` : `✓ ${user.email} can sign in with a password even when single sign-on only is on`);
      return;
    }
    if (cmd === 'token' && sub === 'create') {
      const name = flag('name');
      const ownerEmail = flag('owner-email');
      if (!name || !ownerEmail) { console.error('Usage: node cli.js token create --name="laptop" --owner-email="you@example.com"'); process.exitCode = 1; return; }
      const owner = await db.findUserByEmail(ownerEmail);
      if (!owner) { console.error(`! no account found with email "${ownerEmail}" — create the account first (via the web /signup page), then run this again.`); process.exitCode = 1; return; }
      const m = db.createMachine(name, owner.id); await m.ready;
      console.log(`✓ machine "${name}" created — id ${m.id}`);
      console.log(`  token (shown once, store it now):\n\n  ${m.token}\n`);
      return;
    }
    if (cmd === 'token' && sub === 'list') {
      const rows = await db.listMachines();
      if (!rows.length) return console.log('no machines yet');
      rows.forEach((r) => console.log(`${r.id}  ${r.name.padEnd(24)}  ${r.revoked_at ? 'revoked' : 'active '}  last seen ${r.last_seen || 'never'}`));
      return;
    }
    if (cmd === 'token' && sub === 'revoke') {
      const id = argv[2];
      if (!id) { console.error('Usage: node cli.js token revoke <machine-id>'); process.exitCode = 1; return; }
      console.log((await db.revokeMachine(id)) ? `✓ revoked ${id}` : `! no active machine with id ${id}`);
      return;
    }
    if (cmd === 'vault') return await vaultCommand(db, sub);
    console.log('Usage: node cli.js migrate | admin create --email=<e> [--password-stdin] | admin break-glass --email=<e> [--off] | token create --name=<n> | token list | token revoke <id> | vault key | vault status | vault rotate [--generate]');
    process.exitCode = 1;
  } finally { await db.destroy(); }
}
main();
