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

async function main() {
  const [cmd, sub] = argv;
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
    console.log('Usage: node cli.js migrate | admin create --email=<e> [--password-stdin] | token create --name=<n> | token list | token revoke <id>');
    process.exitCode = 1;
  } finally { await db.destroy(); }
}
main();
