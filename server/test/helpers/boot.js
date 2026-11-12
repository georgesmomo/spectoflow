'use strict';
/*
 * Boots a real, listening server instance (sqlite::memory:) with one account that owns one machine,
 * and a logged-in `authedFetch` — the shared setup of the security regression tests.
 */
const { buildApp } = require('../../src/app');
const { createDb } = require('../../src/db');
const { createRegistry } = require('../../src/connector');

function fakeEmailer() {
  const sent = [];
  return { sent,
    sendVerificationEmail: async (to, url) => { sent.push({ kind: 'verify', to, url }); },
    sendPasswordResetEmail: async (to, url) => { sent.push({ kind: 'reset', to, url }); },
    sendInvitationEmail: async (to, projectName, url) => { sent.push({ kind: 'invite', to, projectName, url }); },
  };
}

async function loginCookie(url, email, password = 'a-real-password-123') {
  const res = await fetch(url + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  return res.headers.get('set-cookie').split(';')[0];
}

async function bootApp(opts = {}) {
  const db = await createDb('sqlite::memory:'); await db.migrate();
  const owner = await db.createUser('owner@example.com', 'a-real-password-123');
  const machine = db.createMachine('laptop', owner.id); await machine.ready;
  const registry = createRegistry();
  const emailer = fakeEmailer();
  const app = await buildApp({ db, insecureDev: true, publicDir: __dirname, registry, emailer, ...opts });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const cookie = await loginCookie(url, 'owner@example.com');
  const authedFetch = (p, o = {}) => fetch(url + p, { ...o, headers: Object.assign({}, o.headers, { Cookie: cookie }) });
  return { app, db, machine, registry, emailer, url, cookie, authedFetch, ownerUserId: owner.id };
}

const json = (body) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

module.exports = { bootApp, fakeEmailer, loginCookie, json };
