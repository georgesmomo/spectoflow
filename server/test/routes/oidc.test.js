'use strict';
// Single sign-on end to end (D88): a real server, a real fake provider (test/helpers/fake-idp.js) with real keys — sign-in, provisioning,
// linking, domains, the ways it must refuse, SSO only + the break-glass administrator, and that no secret ever leaks.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { bootApp, loginCookie, json } = require('../helpers/boot');
const { createVault, generateKey, rotateSecrets } = require('../../src/vault');
const { createFakeIdp, signJwt, makeKey, b64u } = require('../helpers/fake-idp');
const { tmpDir } = require('../helpers/tmp');

const PASSWORD = 'a-real-password-123';
const base = (over = {}) => ({ enabled: true, issuer: null, clientId: 'spectoflow-client', clientSecret: 'idp-client-secret-xyz', allowedDomains: ['example.com'], autoProvision: true, buttonLabel: 'Acme SSO', ...over });

// An app with an administrator (the boot's owner), a vault, and a fake provider already configured.
async function setup(o = {}) {
  const idp = await createFakeIdp(o.idp);
  const ctx = await bootApp({ vault: o.vault === undefined ? createVault({ key: generateKey() }) : o.vault });
  await ctx.db.assignPlatformRole(ctx.ownerUserId, ctx.db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN);
  ctx.idp = idp;
  ctx.put = (body) => ctx.authedFetch('/api/admin/oidc', { method: 'PUT', ...json(body) });
  ctx.configure = async (over = {}) => { const r = await ctx.put(base({ issuer: idp.issuer, ...over })); const b = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(b)); return b; };
  if (o.configure !== false) await ctx.configure(o.config);
  ctx.close = async () => { await ctx.app.close(); await ctx.db.destroy(); await idp.close(); };
  return ctx;
}
const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]);
const sessionOf = (res) => cookiesOf(res).find((c) => c.startsWith('spf_session='));
// Drives one sign-in the way a browser would: start → the provider → the callback. `mid(callbackUrl)` may change what the browser sends.
async function signIn(ctx, { returnTo, cookie: cookieOverride, mid } = {}) {
  const start = await fetch(ctx.url + '/auth/oidc/start' + (returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : ''), { redirect: 'manual' });
  if (start.status !== 302 || !start.headers.get('location').startsWith(ctx.idp.base)) return { start, status: start.status, location: start.headers.get('location') };
  const flowCookie = cookiesOf(start).find((c) => c.startsWith('spf_oidc='));
  const authorize = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const callback = authorize.headers.get('location');
  if (mid) await mid(callback);
  const final = await fetch(callback, { redirect: 'manual', headers: { Cookie: cookieOverride === undefined ? (flowCookie || '') : cookieOverride } });
  return { start, authorize, callback, final, status: final.status, location: final.headers.get('location'), session: sessionOf(final), flowCookie };
}
// (the model's `action` filter is a prefix match that drops underscores: filter exactly here)
const audit = async (ctx, action) => (await ctx.db.listAudit({ limit: 200 })).entries.filter((e) => e.action === action);
const whoami = (ctx, session) => fetch(ctx.url + '/api/account', { headers: { Cookie: session } });
const ended = (r, code) => { assert.strictEqual(r.status, 302); assert.strictEqual(r.location, `/login?sso=${code}`, `${r.location}`); assert.ok(!r.session, 'no session was started'); };

// ---- the login page ---------------------------------------------------------------------------------------------------------

test('the login page offers the provider\'s button only when single sign-on is on, escapes its label, shows a fixed message for a failure, and works on a phone', async () => {
  const ctx = await setup({ configure: false });
  try {
    let html = await (await fetch(ctx.url + '/login')).text();
    assert.ok(!html.includes('/auth/oidc/start'), 'no provider, no button');
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
    await ctx.configure({ buttonLabel: '<b>Acme</b> & "SSO"' });
    html = await (await fetch(ctx.url + '/login')).text();
    assert.match(html, /href="\/auth\/oidc\/start"[^>]*>Sign in with &lt;b&gt;Acme&lt;\/b&gt; &amp; &quot;SSO&quot;</);
    assert.ok(!html.includes('<b>Acme</b>'));
    assert.ok(html.includes('type="password"'), 'the password form stays beside it');
    assert.match(await (await fetch(ctx.url + '/login?sso=domain')).text(), /Your e-mail domain is not allowed to sign in here\./);
    const odd = await (await fetch(ctx.url + '/login?sso=%3Cscript%3Ealert(1)%3C%2Fscript%3E')).text();
    assert.ok(!odd.includes('<script>alert(1)') && /did not complete/.test(odd), 'an unknown code is the generic message, never echoed');
  } finally { await ctx.close(); }
});

// ---- administration ---------------------------------------------------------------------------------------------------------

test('the configuration is for the administrator only: no session 401, an ordinary member 403 on every route and on the page', async () => {
  const ctx = await setup();
  try {
    const m = await ctx.db.createUser('member@example.com', PASSWORD);
    const cookie = await loginCookie(ctx.url, 'member@example.com', PASSWORD);
    const as = (p, o = {}) => fetch(ctx.url + p, { ...o, headers: { ...(o.headers || {}), Cookie: cookie } });
    for (const [method, p] of [['GET', '/api/admin/oidc'], ['PUT', '/api/admin/oidc'], ['DELETE', '/api/admin/oidc'], ['POST', '/api/admin/oidc/test'], ['GET', '/admin/sso']]) {
      assert.strictEqual((await fetch(ctx.url + p, { method, ...(method === 'PUT' || method === 'POST' ? json({}) : {}) })).status, 401, `${method} ${p} without a session`);
      assert.strictEqual((await as(p, { method, ...(method === 'PUT' || method === 'POST' ? json({}) : {}) })).status, 403, `${method} ${p} as a member`);
    }
    assert.strictEqual((await ctx.authedFetch('/admin/sso')).status, 200);
    const page = await (await ctx.authedFetch('/admin/sso')).text();
    assert.match(page, /name="viewport"/);
    assert.ok(!/\bconfirm\(/.test(page), 'no blocking dialog');
    assert.ok(m.id);
  } finally { await ctx.close(); }
});

test('saving the configuration: validated, checked against the provider, the secret sealed in the vault and never read back', async () => {
  const ctx = await setup({ configure: false });
  try {
    const bad = async (over, re, status = 400) => { const r = await ctx.put(base({ issuer: ctx.idp.issuer, ...over })); const b = await r.json(); assert.strictEqual(r.status, status, JSON.stringify(b)); assert.match(b.error, re); };
    await bad({ issuer: '' }, /issuer URL is required/);
    await bad({ issuer: 'http://idp.example.com' }, /https URL/);
    await bad({ issuer: 'https://u:p@idp.example.com' }, /credentials/);
    await bad({ clientId: '' }, /client id is required/);
    await bad({ clientSecret: '', authMethod: 'client_secret_basic' }, /needs a client secret/);
    await bad({ authMethod: 'private_key_jwt' }, /Client authentication is one of/);
    await bad({ scopes: 'email profile' }, /include "openid"/);
    await bad({ allowedDomains: ['not a domain'] }, /plain domains/);
    await bad({ allowedDomains: [] }, /at least one allowed e-mail domain/);
    await bad({ autoProvision: false, trustUnverifiedEmail: true, allowedDomains: [] }, /at least one allowed e-mail domain/);
    await bad({ defaultRoleId: ctx.db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN }, /cannot be Platform Admin/);
    await bad({ defaultRoleId: ctx.db.SYSTEM_ROLE_IDS.OWNER }, /must be a platform role/);
    await bad({ defaultRoleId: 'nope' }, /must be a platform role/);
    await bad({ oidcOnly: true }, /break-glass administrator/);
    await bad({ buttonLabel: 'x'.repeat(80) }, /button label/);
    await bad({ issuer: 'http://127.0.0.1:9' }, /cannot be used/); // nothing answers there
    // a provider that cannot work is refused when on, kept (with a warning) when off
    await bad({ issuer: ctx.idp.issuer + '/nope' }, /cannot be used/);
    const off = await ctx.put(base({ issuer: ctx.idp.issuer + '/nope', enabled: false }));
    assert.strictEqual(off.status, 200);
    assert.match((await off.json()).warning, /cannot be used yet/);
    // the real one
    const ok = await ctx.configure();
    assert.strictEqual(ok.config.hasSecret, true);
    assert.strictEqual(ok.config.authMethod, 'client_secret_basic');
    assert.deepStrictEqual(ok.discovery.algs, ['RS256']);
    assert.match(ok.callbackUrl, /\/auth\/oidc\/callback$/);
    const raw = await ctx.db.knex('oidc_config').first();
    assert.match(raw.client_secret_ciphertext, /^v1\./, 'sealed');
    assert.ok(!raw.client_secret_ciphertext.includes('idp-client-secret-xyz'));
    const got = JSON.stringify(await (await ctx.authedFetch('/api/admin/oidc')).json());
    assert.ok(!got.includes('idp-client-secret-xyz') && !got.includes('ciphertext') && !got.includes('v1.'), 'the secret never comes back');
    // an update without a secret keeps the stored one; removing it needs a client that does without
    await ctx.configure({ clientSecret: '', scopes: 'openid email' });
    assert.strictEqual((await ctx.db.getOidcConfig()).hasSecret, true);
    assert.strictEqual((await ctx.put(base({ issuer: ctx.idp.issuer, clientSecret: '', clearSecret: true, authMethod: 'client_secret_basic' }))).status, 400, 'basic authentication needs the secret');
    assert.strictEqual((await ctx.put(base({ issuer: ctx.idp.issuer, clientSecret: '', clearSecret: true, authMethod: 'none' }))).status, 200);
    assert.strictEqual((await ctx.db.getOidcConfig()).hasSecret, false);
    // audited, without the secret
    const entries = await audit(ctx, 'oidc.config_set');
    assert.ok(entries.length >= 3 && !JSON.stringify(entries).includes('idp-client-secret-xyz'));
    // ... and the entry still says whether the secret changed (a detail key named "secret…" would be masked by the audit redaction)
    const changed = entries.map((e) => (typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail).clientAuthChanged);
    assert.ok(changed.includes(true) && changed.includes(false), JSON.stringify(changed));
    // the "check" button
    const t = await ctx.authedFetch('/api/admin/oidc/test', { method: 'POST', ...json({ issuer: ctx.idp.issuer }) });
    assert.strictEqual((await t.json()).discovery.issuer, ctx.idp.issuer);
    assert.strictEqual((await ctx.authedFetch('/api/admin/oidc/test', { method: 'POST', ...json({ issuer: ctx.idp.issuer + '/nope' }) })).status, 400);
    // removing it
    assert.strictEqual((await (await ctx.authedFetch('/api/admin/oidc', { method: 'DELETE' })).json()).removed, true);
    assert.strictEqual((await ctx.db.getOidcConfig()), null);
  } finally { await ctx.close(); }
});

test('without a vault key the server refuses to store a client secret (503), and a stored one that cannot be opened ends the sign-in cleanly', async () => {
  const ctx = await setup({ vault: null, configure: false });
  try {
    const r = await ctx.put(base({ issuer: ctx.idp.issuer }));
    assert.strictEqual(r.status, 503);
    assert.match((await r.json()).error, /SPECTOFLOW_VAULT_KEY/);
    // a public client (no secret) works without a vault
    assert.strictEqual((await ctx.put(base({ issuer: ctx.idp.issuer, clientSecret: '', authMethod: 'none' }))).status, 200);
  } finally { await ctx.close(); }
  const idp2 = await createFakeIdp({ clientSecret: null });
  const ctx2 = await setup({ idp: { clientSecret: null }, configure: true, config: { clientSecret: 'will-be-sealed' } });
  try {
    // the server is restarted with another key: the sealed secret is unreadable
    ctx2.app.vault.decrypt = () => { throw new Error('tampered'); };
    const r = await signIn(ctx2);
    ended(r, 'failed');
    assert.ok((await audit(ctx2, 'auth.oidc_failed')).some((e) => /cannot be opened/.test(e.detail.reason)));
  } finally { await ctx2.close(); await idp2.close(); }
});

// ---- signing in -------------------------------------------------------------------------------------------------------------

test('a first sign-in creates the account (verified e-mail, the default role, an identity) and starts a session; PKCE, state, nonce and the redirect URI are what the provider saw', async () => {
  const ctx = await setup();
  try {
    const r = await signIn(ctx);
    assert.strictEqual(r.status, 302);
    assert.strictEqual(r.location, '/');
    assert.ok(r.session, 'a session cookie');
    assert.strictEqual((await whoami(ctx, r.session)).status, 200);
    const profile = await (await whoami(ctx, r.session)).json();
    assert.strictEqual(profile.email, 'ada@example.com');
    assert.ok(profile.emailVerifiedAt, 'the provider vouched for the e-mail');
    const user = await ctx.db.findUserByEmail('ada@example.com');
    const ident = await ctx.db.findIdentity(ctx.idp.issuer, 'user-1');
    assert.strictEqual(ident.userId, user.id);
    // what the provider was asked
    const authz = ctx.idp.requests.find((q) => q.path === '/authorize').query;
    assert.deepStrictEqual([authz.response_type, authz.client_id, authz.code_challenge_method, authz.scope], ['code', 'spectoflow-client', 'S256', 'openid email profile']);
    assert.strictEqual(authz.redirect_uri, `${ctx.url}/auth/oidc/callback`);
    assert.ok(authz.state.length >= 30 && authz.nonce.length >= 30 && authz.code_challenge.length === 43);
    const tr = ctx.idp.tokenRequests.at(-1);
    assert.ok(tr.authorization.startsWith('Basic '));
    assert.strictEqual(tr.form.redirect_uri, authz.redirect_uri);
    // the flow cookie: HttpOnly, scoped to /auth/oidc/, Lax
    const flow = r.start.headers.getSetCookie().find((c) => c.startsWith('spf_oidc='));
    assert.match(flow, /HttpOnly/i); assert.match(flow, /Path=\/auth\/oidc\//); assert.match(flow, /SameSite=Lax/i);
    assert.match(r.final.headers.getSetCookie().find((c) => c.startsWith('spf_oidc=')), /Max-Age=0|Expires=/i, 'the flow cookie is cleared');
    // audited
    assert.ok((await audit(ctx, 'auth.oidc_provisioned')).length === 1 && (await audit(ctx, 'auth.oidc_login')).length === 1);
    const log = JSON.stringify(await ctx.db.listAudit({ limit: 200 }));
    for (const secret of ['idp-client-secret-xyz', authz.state, authz.nonce, tr.form.code, tr.form.code_verifier]) assert.ok(!log.includes(secret), 'nothing secret in the audit log');
    // a second sign-in is the same account; if the provider now says another e-mail, it is still that account (the sub identifies the person)
    ctx.idp.user = { sub: 'user-1', email: 'ada.lovelace@example.com', email_verified: true };
    const r2 = await signIn(ctx);
    assert.strictEqual(r2.location, '/');
    assert.strictEqual((await ctx.db.listUsers()).filter((u) => /ada/.test(u.email)).length, 1, 'no second account');
    assert.strictEqual((await (await whoami(ctx, r2.session)).json()).email, 'ada@example.com');
  } finally { await ctx.close(); }
});

test('a new account gets the configured default platform role (and never Platform Admin)', async () => {
  const ctx = await setup();
  try {
    const role = await ctx.db.createRole({ scope: 'platform', ownerUserId: ctx.ownerUserId, name: 'Observer', permissionKeys: ['platform.view_all_projects'] });
    await ctx.configure({ defaultRoleId: role.id });
    const r = await signIn(ctx);
    assert.ok(r.session);
    const user = await ctx.db.findUserByEmail('ada@example.com');
    assert.deepStrictEqual((await ctx.db.listPlatformRolesForUser(user.id)).map((x) => x.id), [role.id]);
    assert.ok(!(await ctx.db.isPlatformAdmin(user.id)));
  } finally { await ctx.close(); }
});

test('the return_to of a sign-in is honoured only as a local path', async () => {
  const ctx = await setup();
  try {
    assert.strictEqual((await signIn(ctx, { returnTo: '/p/abc123/board' })).location, '/p/abc123/board');
    for (const evil of ['//evil.example.com', 'https://evil.example.com', '/\\evil.example.com', 'javascript:alert(1)', '/a b']) {
      ctx.idp.user = { sub: 'user-' + Math.random(), email: `u${Math.random().toString(36).slice(2)}@example.com`, email_verified: true };
      assert.strictEqual((await signIn(ctx, { returnTo: evil })).location, '/', evil);
    }
  } finally { await ctx.close(); }
});

test('allowed domains: someone else is refused, an exact match only, and removing a domain closes it for people already linked', async () => {
  const ctx = await setup();
  try {
    ctx.idp.user = { sub: 'x1', email: 'mallory@evil-example.com', email_verified: true };
    ended(await signIn(ctx), 'domain');
    ctx.idp.user = { sub: 'x2', email: 'mallory@sub.example.com', email_verified: true };
    ended(await signIn(ctx), 'domain');
    assert.strictEqual((await ctx.db.listUsers()).filter((u) => /mallory/.test(u.email)).length, 0, 'no account was created');
    ctx.idp.user = { sub: 'x3', email: 'bob@example.com', email_verified: true };
    assert.ok((await signIn(ctx)).session);
    await ctx.configure({ allowedDomains: ['other.org'], autoProvision: false });
    ended(await signIn(ctx), 'domain');
    const fails = await audit(ctx, 'auth.oidc_failed');
    assert.ok(fails.length >= 3 && fails.every((f) => f.actor === null));
  } finally { await ctx.close(); }
});

test('no account and no auto-provisioning: refused; an unverified e-mail cannot create an account unless the administrator chose to trust the provider\'s e-mail', async () => {
  const ctx = await setup();
  try {
    await ctx.configure({ autoProvision: false });
    ended(await signIn(ctx), 'noaccount');
    await ctx.configure({ autoProvision: true });
    ctx.idp.user = { sub: 'u9', email: 'eve@example.com', email_verified: false };
    ended(await signIn(ctx), 'unverified');
    ctx.idp.user = { sub: 'u9', email: 'eve@example.com', email_verified: 'false' };
    ended(await signIn(ctx), 'unverified');
    await ctx.configure({ trustUnverifiedEmail: true });
    const r = await signIn(ctx);
    assert.ok(r.session, 'the administrator chose to trust the provider (Microsoft Entra often sends no email_verified)');
    assert.strictEqual((await ctx.db.findUserByEmail('eve@example.com')).email_verified_at, null, 'but the e-mail is not marked verified');
    // the provider sends no email_verified at all, and no email: UserInfo is asked (its subject must match)
    ctx.idp.omitEmail = true;
    ctx.idp.user = { sub: 'u10', email: 'fay@example.com', email_verified: true };
    const viaUserinfo = await signIn(ctx);
    assert.ok(viaUserinfo.session);
    assert.strictEqual(ctx.idp.userinfoCalls, 1);
    ctx.idp.user = { sub: 'u11', email: 'gus@example.com', email_verified: true };
    ctx.idp.userinfoSub = 'another-subject';
    ended(await signIn(ctx), 'failed');
    ctx.idp.userinfoSub = undefined;
    ctx.idp.omitEmail = false;
  } finally { await ctx.close(); }
});

// ---- linking an existing account ---------------------------------------------------------------------------------------------

test('an existing account is linked only when the administrator allowed it AND the provider says the e-mail is verified', async () => {
  const ctx = await setup();
  try {
    const local = await ctx.db.createUser('ada@example.com', PASSWORD);
    await ctx.db.markEmailVerified(local.id);
    ended(await signIn(ctx), 'exists');
    assert.strictEqual(await ctx.db.findIdentity(ctx.idp.issuer, 'user-1'), null);
    await ctx.configure({ linkExisting: true });
    ctx.idp.user = { sub: 'user-1', email: 'ada@example.com', email_verified: false };
    ended(await signIn(ctx), 'unverified');
    ctx.idp.user = { sub: 'user-1', email: 'ada@example.com', email_verified: true };
    const r = await signIn(ctx);
    assert.ok(r.session);
    assert.strictEqual((await ctx.db.findIdentity(ctx.idp.issuer, 'user-1')).userId, local.id, 'linked, not duplicated');
    assert.strictEqual((await ctx.db.listUsers()).filter((u) => u.email === 'ada@example.com').length, 1);
    assert.ok((await audit(ctx, 'auth.oidc_linked')).length === 1);
    // the local password still works for a linked account when password sign-in is on
    assert.ok(await loginCookie(ctx.url, 'ada@example.com', PASSWORD));
  } finally { await ctx.close(); }
});

test('linking to an account whose own e-mail was never verified throws away its password and closes its sessions (whoever set it was not the person the provider proved)', async () => {
  const ctx = await setup({ config: { linkExisting: true } });
  try {
    const squatted = await ctx.db.createUser('ada@example.com', PASSWORD); // someone signed up with Ada's address before she ever came; never verified
    const attackerCookie = await loginCookie(ctx.url, 'ada@example.com', PASSWORD);
    assert.strictEqual((await fetch(ctx.url + '/api/account', { headers: { Cookie: attackerCookie } })).status, 200);
    const r = await signIn(ctx);
    assert.ok(r.session);
    assert.strictEqual((await ctx.db.findIdentity(ctx.idp.issuer, 'user-1')).userId, squatted.id);
    assert.strictEqual((await fetch(ctx.url + '/api/account', { headers: { Cookie: attackerCookie } })).status, 401, 'the squatter\'s session is closed');
    const login = await fetch(ctx.url + '/login', { method: 'POST', ...json({ email: 'ada@example.com', password: PASSWORD }) });
    assert.strictEqual(login.status, 401, 'and so is the squatter\'s password');
    assert.ok((await ctx.db.findUserById(squatted.id)).email_verified_at, 'the e-mail is now verified');
    assert.strictEqual((await audit(ctx, 'auth.oidc_linked'))[0].detail.preLinkReset, true);
  } finally { await ctx.close(); }
});

// ---- the ways it must refuse ----------------------------------------------------------------------------------------------------

test('a callback that was not begun in this browser, or reused, or against a state nobody issued, is refused', async () => {
  const ctx = await setup();
  try {
    // no cookie: a callback URL planted in someone else's browser
    ended(await signIn(ctx, { cookie: '' }), 'state');
    // the cookie of ANOTHER sign-in
    const other = await fetch(ctx.url + '/auth/oidc/start', { redirect: 'manual' });
    const otherCookie = cookiesOf(other).find((c) => c.startsWith('spf_oidc='));
    ended(await signIn(ctx, { cookie: otherCookie }), 'state');
    // a replay: the same callback twice
    const r = await signIn(ctx);
    assert.ok(r.session);
    const again = await fetch(r.callback, { redirect: 'manual', headers: { Cookie: r.flowCookie } });
    assert.strictEqual(again.headers.get('location'), '/login?sso=state');
    assert.ok(!sessionOf(again));
    // an invented state and a missing code
    const forged = await fetch(`${ctx.url}/auth/oidc/callback?code=abc&state=${'x'.repeat(32)}`, { redirect: 'manual', headers: { Cookie: r.flowCookie } });
    assert.strictEqual(forged.headers.get('location'), '/login?sso=state');
    const nocode = await fetch(`${ctx.url}/auth/oidc/callback`, { redirect: 'manual' });
    assert.strictEqual(nocode.headers.get('location'), '/login?sso=failed');
    const denied = await fetch(`${ctx.url}/auth/oidc/callback?error=access_denied&error_description=%3Cscript%3E`, { redirect: 'manual' });
    assert.strictEqual(denied.headers.get('location'), '/login?sso=denied');
    const reasons = JSON.stringify(await audit(ctx, 'auth.oidc_failed'));
    assert.ok(!reasons.includes('<script>'), 'what the provider says is not copied');
  } finally { await ctx.close(); }
});

test('an ID token that is wrong in any way ends the sign-in without a session: nonce, audience, issuer, expiry, alg none, HS256 confusion, a foreign key', async () => {
  const ctx = await setup();
  try {
    const stranger = makeKey('RS256', 'key-1');
    const cases = {
      'another nonce': ({ claims }) => ({ claims: { ...claims, nonce: 'replayed-from-another-login' } }),
      'another audience': ({ claims }) => ({ claims: { ...claims, aud: 'a-different-client' } }),
      'another issuer': ({ claims }) => ({ claims: { ...claims, iss: 'https://evil.example.com' } }),
      'expired': ({ claims }) => ({ claims: { ...claims, exp: Math.floor(Date.now() / 1000) - 3600, iat: Math.floor(Date.now() / 1000) - 7200 } }),
      'a foreign signing key': ({ header }) => ({ key: stranger, header }),
      'alg none': ({ header }) => ({ header: { ...header, alg: 'none' } }),
      'HS256 forged from the public key': ({ header, key }) => ({ header: { ...header, alg: 'HS256' }, key: { secret: key.publicKey.export({ type: 'spki', format: 'pem' }) } }),
    };
    for (const [name, tamper] of Object.entries(cases)) {
      ctx.idp.tamper = tamper;
      ended(await signIn(ctx), 'failed');
      assert.strictEqual(await ctx.db.findUserByEmail('ada@example.com'), null, `${name}: no account was created`);
    }
    const fails = await audit(ctx, 'auth.oidc_failed');
    assert.strictEqual(fails.length, Object.keys(cases).length);
    assert.ok(fails.every((f) => f.detail.stage === 'id_token'));
    ctx.idp.tamper = null;
    assert.ok((await signIn(ctx)).session, 'and the untampered flow still works');
  } finally { await ctx.close(); }
});

test('a provider that refuses the code: the sign-in ends, and what it said is not shown', async () => {
  const ctx = await setup();
  try {
    ctx.idp.failToken = { status: 400, error: 'invalid_grant' };
    const r = await signIn(ctx);
    ended(r, 'failed');
    const reasons = JSON.stringify(await audit(ctx, 'auth.oidc_failed'));
    assert.match(reasons, /invalid_grant/);
    assert.ok(!reasons.includes('secret detail'));
    // a provider that cannot be reached: start says unavailable
    await ctx.idp.close();
    ctx.app.oidc.clearCaches(); // nothing remembered about the provider: it has to be asked, and it is gone
    const down = await signIn(ctx);
    assert.strictEqual(down.status, 302);
    assert.strictEqual(down.location, '/login?sso=unavailable');
  } finally { ctx.idp.close = async () => {}; await ctx.close(); }
});

test('single sign-on off: /auth/oidc/start goes back to the login page, never to a provider', async () => {
  const ctx = await setup({ configure: false });
  try {
    const r = await fetch(ctx.url + '/auth/oidc/start', { redirect: 'manual' });
    assert.strictEqual(r.headers.get('location'), '/login?sso=unavailable');
    await ctx.configure({ enabled: false });
    assert.strictEqual((await fetch(ctx.url + '/auth/oidc/start', { redirect: 'manual' })).headers.get('location'), '/login?sso=unavailable');
  } finally { await ctx.close(); }
});

test('a rotated signing key is picked up: the provider rotates, the next sign-in reads its new key set', async () => {
  const ctx = await setup({});
  try {
    assert.ok((await signIn(ctx)).session);
    assert.strictEqual(ctx.idp.jwksCalls, 1);
    ctx.idp.rotate('key-2');
    ctx.idp.user = { sub: 'user-3', email: 'cy@example.com', email_verified: true };
    ctx.app.oidc.jwks.clear(); // (a process that has just started has nothing cached; the rotation-while-cached path is in oidc.test.js)
    assert.ok((await signIn(ctx)).session);
    assert.strictEqual(ctx.idp.jwksCalls, 2);
  } finally { await ctx.close(); }
});

test('the request log never carries the code, the state or a token of a sign-in', () => {
  const { loggerOptions } = require('../../src/app');
  const line = loggerOptions({}).serializers.req({ method: 'GET', url: '/auth/oidc/callback?code=SECRETCODE123&state=STATE456&x=1', hostname: 'h', ip: '1.2.3.4' }).url;
  assert.ok(!line.includes('SECRETCODE123') && !line.includes('STATE456'), line);
  assert.match(line, /x=1/);
});

// ---- SSO only and the break-glass administrator --------------------------------------------------------------------------------------

test('SSO only: password sign-in, sign-up and password reset are off — except for the break-glass administrator; the refusal looks like a wrong password', async () => {
  const ctx = await setup();
  try {
    const member = await ctx.db.createUser('member@example.com', PASSWORD);
    // cannot be turned on without a way back in
    assert.strictEqual((await ctx.put(base({ issuer: ctx.idp.issuer, oidcOnly: true }))).status, 400);
    await ctx.db.setBreakGlass(ctx.ownerUserId, true);
    const on = await ctx.put(base({ issuer: ctx.idp.issuer, oidcOnly: true }));
    assert.strictEqual(on.status, 200, JSON.stringify(await on.clone().json()));
    assert.strictEqual((await on.json()).breakGlassAdmins, 1);
    const attempt = (email, password) => fetch(ctx.url + '/login', { method: 'POST', ...json({ email, password }) });
    // an ordinary member with the RIGHT password, one with a wrong one, an unknown e-mail: the same answer
    const right = await attempt('member@example.com', PASSWORD);
    const wrong = await attempt('member@example.com', 'wrong-password-123');
    const nobody = await attempt('nobody@example.com', PASSWORD);
    for (const r of [right, wrong, nobody]) assert.strictEqual(r.status, 401);
    assert.deepStrictEqual([await right.json(), await wrong.json(), await nobody.json()].map((b) => b.error), Array(3).fill('Incorrect email or password.'));
    assert.ok(!sessionOf(right));
    // the break-glass administrator still can, and it is audited as such
    const bg = await attempt('owner@example.com', PASSWORD);
    assert.strictEqual(bg.status, 200);
    assert.ok(sessionOf(bg));
    assert.strictEqual((await audit(ctx, 'auth.login')).find((e) => e.detail && e.detail.breakGlass).actor.id, ctx.ownerUserId);
    assert.ok((await audit(ctx, 'auth.login_failed')).some((e) => e.detail.ssoOnly), 'the refusal says why in the audit log');
    // sign-up is closed, reset mails are not sent to ordinary accounts
    const su = await fetch(ctx.url + '/signup', { method: 'POST', ...json({ email: 'new@example.com', password: PASSWORD }) });
    assert.strictEqual(su.status, 403);
    assert.strictEqual(await ctx.db.findUserByEmail('new@example.com'), null);
    await fetch(ctx.url + '/password-reset/request', { method: 'POST', ...json({ email: 'member@example.com' }) });
    await fetch(ctx.url + '/password-reset/request', { method: 'POST', ...json({ email: 'owner@example.com' }) });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepStrictEqual(ctx.emailer.sent.filter((m) => m.kind === 'reset').map((m) => m.to), ['owner@example.com']);
    // the login page: no password form, a way to the administrator form
    const html = await (await fetch(ctx.url + '/login')).text();
    assert.ok(!html.includes('type="password"') && html.includes('/login?breakglass=1') && html.includes('/auth/oidc/start'));
    assert.ok((await (await fetch(ctx.url + '/login?breakglass=1')).text()).includes('type="password"'));
    // single sign-on itself still works for the people it is for
    assert.ok((await signIn(ctx)).session);
    // a break-glass flag on someone who is not a Platform Admin opens nothing
    await ctx.db.setBreakGlass(member.id, true);
    assert.strictEqual((await attempt('member@example.com', PASSWORD)).status, 401);
    // the last break-glass administrator cannot be removed while SSO only is on (the CLI refuses; checked in the cli test)
    assert.strictEqual(await ctx.db.countBreakGlassAdmins(), 1);
    // turning single sign-on off brings the password back for everyone
    await ctx.configure({ oidcOnly: false });
    assert.strictEqual((await attempt('member@example.com', PASSWORD)).status, 200);
  } finally { await ctx.close(); }
});

test('single sign-on only without single sign-on on is refused, and removing the configuration brings password sign-in back', async () => {
  const ctx = await setup();
  try {
    await ctx.db.setBreakGlass(ctx.ownerUserId, true);
    assert.strictEqual((await ctx.put(base({ issuer: ctx.idp.issuer, enabled: false, oidcOnly: true }))).status, 400);
    await ctx.configure({ oidcOnly: true });
    const m = await ctx.db.createUser('member@example.com', PASSWORD);
    assert.strictEqual((await fetch(ctx.url + '/login', { method: 'POST', ...json({ email: 'member@example.com', password: PASSWORD }) })).status, 401);
    await ctx.authedFetch('/api/admin/oidc', { method: 'DELETE' });
    assert.strictEqual((await fetch(ctx.url + '/login', { method: 'POST', ...json({ email: 'member@example.com', password: PASSWORD }) })).status, 200);
    assert.ok(m.id);
  } finally { await ctx.close(); }
});

// ---- the secret, the vault, the CLI ---------------------------------------------------------------------------------------------------

test('the client secret is nowhere but the vault: not in a response, a page, an audit entry or a log line — and a key rotation re-seals it', async () => {
  const lines = [];
  const ctx = await setup({ configure: false });
  try {
    const orig = ctx.app.log.error.bind(ctx.app.log);
    ctx.app.log.error = (...a) => { lines.push(JSON.stringify(a)); return orig(...a); };
    const saved = await ctx.configure({ clientSecret: 'idp-client-secret-xyz' });
    const seen = [JSON.stringify(saved), await (await ctx.authedFetch('/api/admin/oidc')).text(), await (await ctx.authedFetch('/admin/sso')).text(), JSON.stringify(await ctx.db.listAudit({ limit: 100 })), ...lines];
    for (const s of seen) assert.ok(!s.includes('idp-client-secret-xyz'));
    // a rotation re-seals it: the new key opens it, the old one no longer does
    const oldVault = ctx.app.vault;
    const newVault = createVault({ key: generateKey() });
    const n = await rotateSecrets(ctx.db.knex, oldVault, newVault);
    assert.ok(n >= 1);
    const env = await ctx.db.getOidcSecret();
    assert.strictEqual(newVault.decrypt(env, 'oidc-client-secret', 'singleton'), 'idp-client-secret-xyz');
    assert.throws(() => oldVault.decrypt(env, 'oidc-client-secret', 'singleton'));
    // an envelope copied into another purpose does not open
    assert.throws(() => newVault.decrypt(env, 'agent-account', 'singleton'));
  } finally { await ctx.close(); }
});

test('cli: admin break-glass names the administrator who can still use a password; it must be a Platform Admin, and the last one cannot be removed while SSO only is on', async () => {
  const CLI = path.resolve(__dirname, '..', '..', 'cli.js');
  const url = 'sqlite:' + path.join(tmpDir('stf-srv-bg-'), 'db.sqlite');
  const run = (args) => { try { return { code: 0, out: execFileSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' }) }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
  run(['migrate']);
  const { createDb } = require('../../src/db');
  const db = await createDb(url);
  const a = await db.createUser('root@example.com', PASSWORD); await db.assignPlatformRole(a.id, db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN);
  await db.createUser('plain@example.com', PASSWORD);
  try {
    assert.strictEqual(run(['admin', 'break-glass']).code, 1);
    assert.match(run(['admin', 'break-glass', '--email=nobody@example.com']).out, /no account/);
    assert.match(run(['admin', 'break-glass', '--email=plain@example.com']).out, /not a Platform Admin/);
    assert.strictEqual(await db.countBreakGlassAdmins(), 0);
    assert.match(run(['admin', 'break-glass', '--email=root@example.com']).out, /can sign in with a password even when single sign-on only is on/);
    assert.strictEqual(await db.countBreakGlassAdmins(), 1);
    assert.strictEqual((await db.listAudit({ limit: 50 })).entries.filter((e) => e.action === 'auth.break_glass_set').length, 1);
    // SSO only on: the last one cannot be taken away
    await db.saveOidcConfig({ enabled: true, issuer: 'https://idp.example.com', clientId: 'c', authMethod: 'none', scopes: 'openid', allowedDomains: ['example.com'], buttonLabel: 'SSO', oidcOnly: true });
    const refused = run(['admin', 'break-glass', '--email=root@example.com', '--off']);
    assert.strictEqual(refused.code, 1);
    assert.match(refused.out, /last break-glass administrator/);
    await db.saveOidcConfig({ enabled: true, issuer: 'https://idp.example.com', clientId: 'c', authMethod: 'none', scopes: 'openid', allowedDomains: ['example.com'], buttonLabel: 'SSO', oidcOnly: false });
    assert.strictEqual(run(['admin', 'break-glass', '--email=root@example.com', '--off']).code, 0);
    assert.strictEqual(await db.countBreakGlassAdmins(), 0);
  } finally { await db.destroy(); }
});

test('migration 0014: the tables, the permission for Platform Admin only, the break_glass column — and rolling back removes them', async () => {
  const { createDb } = require('../../src/db');
  const db = await createDb('sqlite::memory:');
  try {
    await db.migrate();
    for (const t of ['oidc_config', 'user_identities', 'oidc_flows']) assert.ok(await db.knex.schema.hasTable(t), t);
    assert.ok(await db.knex.schema.hasColumn('users', 'break_glass'));
    assert.deepStrictEqual((await db.knex('role_permissions').where({ permission_key: 'platform.manage_sso' })).map((r) => r.role_id), ['sys-platform-admin']);
    await db.knex.migrate.down();
    for (const t of ['oidc_config', 'user_identities', 'oidc_flows']) assert.ok(!(await db.knex.schema.hasTable(t)), t);
    assert.ok(!(await db.knex.schema.hasColumn('users', 'break_glass')));
    assert.strictEqual((await db.knex('permissions').where({ key: 'platform.manage_sso' })).length, 0);
    await db.migrate();
    assert.ok(await db.knex.schema.hasTable('oidc_config'));
  } finally { await db.destroy(); }
});
