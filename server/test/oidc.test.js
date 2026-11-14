'use strict';
// The OpenID Connect protocol module (D88) against a fake provider with real, locally generated keys: discovery, PKCE, client
// authentication, and — the part that matters — every way an ID token can be wrong. Nothing here talks to a real identity provider.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const oidc = require('../src/oidc');
const { createFakeIdp, signJwt, makeKey, b64u, sha256 } = require('./helpers/fake-idp');

const CLIENT = 'spectoflow-client';
const claimsFor = (idp, over = {}) => { const now = Math.floor(Date.now() / 1000); return { iss: idp.issuer, sub: 'u1', aud: CLIENT, exp: now + 300, iat: now, nonce: 'n-1', email: 'ada@example.com', email_verified: true, ...over }; };
const headerFor = (key, over = {}) => ({ alg: key.alg, typ: 'JWT', kid: key.kid, ...over });
async function setup(opts) {
  const idp = await createFakeIdp(opts);
  const disc = await oidc.discover(fetch, idp.issuer, { allowHttp: true });
  const jwks = oidc.createJwksCache({ fetch, allowHttp: true });
  const verify = (token, o = {}) => oidc.verifyIdToken(token, { disc, jwks, clientId: CLIENT, nonce: 'n-1', ...o });
  return { idp, disc, jwks, verify, close: () => idp.close() };
}
const rejects = (p, re) => assert.rejects(p, (e) => e instanceof oidc.OidcError && re.test(e.message), `expected an OidcError matching ${re}`);

// ---- discovery ----------------------------------------------------------------------------------------------------------

test('discovery: the document is read from <issuer>/.well-known/openid-configuration (a path issuer, a trailing slash) and its issuer must match exactly', async () => {
  for (const issuerPath of ['', '/realms/acme', '/']) {
    const idp = await createFakeIdp({ issuerPath });
    try {
      const d = await oidc.discover(fetch, idp.issuer, { allowHttp: true });
      assert.strictEqual(d.issuer, idp.issuer);
      assert.deepStrictEqual(d.algs, ['RS256']);
      assert.ok(d.authorizationEndpoint.endsWith('/authorize') && d.jwksUri.endsWith('/jwks') && d.userinfoEndpoint.endsWith('/userinfo'));
    } finally { await idp.close(); }
  }
  // an issuer written without the trailing slash the provider publishes is a different issuer
  const idp = await createFakeIdp({ issuerPath: '/', issuer: undefined });
  try {
    await rejects(oidc.discover(fetch, idp.issuer.replace(/\/$/, ''), { allowHttp: true }), /says its issuer is/);
  } finally { await idp.close(); }
});

test('discovery: https only (http for localhost only when allowed), no credentials, no redirects, a body cap, and the provider must offer code + S256 + RS256/ES256', async () => {
  const doc = (over = {}) => ({ issuer: 'https://idp.example.com', authorization_endpoint: 'https://idp.example.com/a', token_endpoint: 'https://idp.example.com/t', jwks_uri: 'https://idp.example.com/k', response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], ...over });
  const answer = (d, status = 200) => async () => ({ status, headers: new Headers(), text: async () => JSON.stringify(d), body: null });
  const ok = await oidc.discover(answer(doc()), 'https://idp.example.com');
  assert.strictEqual(ok.tokenAuthMethods[0], 'client_secret_basic', 'the default when the provider says nothing (Discovery §3)');
  await rejects(oidc.discover(answer(doc({ token_endpoint: 'http://idp.example.com/t' })), 'https://idp.example.com'), /token_endpoint must be an https URL/);
  await rejects(oidc.discover(answer(doc({ jwks_uri: 'https://u:p@idp.example.com/k' })), 'https://idp.example.com'), /credentials/);
  await rejects(oidc.discover(answer(doc({ authorization_endpoint: undefined })), 'https://idp.example.com'), /authorization_endpoint/);
  await rejects(oidc.discover(answer(doc({ response_types_supported: ['id_token'] })), 'https://idp.example.com'), /authorization code flow/);
  await rejects(oidc.discover(answer(doc({ code_challenge_methods_supported: ['plain'] })), 'https://idp.example.com'), /PKCE with S256/);
  await rejects(oidc.discover(answer(doc({ id_token_signing_alg_values_supported: ['HS256', 'none'] })), 'https://idp.example.com'), /accepts RS256 or ES256/);
  await rejects(oidc.discover(answer(doc({ issuer: 'https://evil.example.com' })), 'https://idp.example.com'), /says its issuer is/);
  await rejects(oidc.discover(answer({}, 404), 'https://idp.example.com'), /could not be read/);
  await rejects(oidc.discover(async () => ({ status: 302, headers: new Headers(), text: async () => '' }), 'https://idp.example.com'), /redirected/);
  await rejects(oidc.discover(async () => ({ status: 200, headers: new Headers({ 'content-length': '99999999' }), text: async () => '{}', body: null }), 'https://idp.example.com'), /too large/);
  await rejects(oidc.discover(answer(doc()), 'http://idp.example.com'), /https URL/);
  await rejects(oidc.discover(answer(doc()), 'http://127.0.0.1:9'), /https URL/, 'localhost over http only when the server runs with --insecure-dev');
  await rejects(oidc.discover(async () => { throw new Error('boom'); }, 'https://idp.example.com'), /did not answer/);
});

// ---- ID token validation ------------------------------------------------------------------------------------------------

test('a valid ID token verifies — RS256 and ES256 — and the claims come back', async () => {
  for (const alg of ['RS256', 'ES256']) {
    const s = await setup({ alg });
    try {
      const claims = await s.verify(signJwt(headerFor(s.idp.key), claimsFor(s.idp), s.idp.key));
      assert.deepStrictEqual([claims.sub, claims.email, claims.email_verified], ['u1', 'ada@example.com', true], alg);
      // an audience array that includes the client and an azp that names it is fine too
      assert.ok(await s.verify(signJwt(headerFor(s.idp.key), claimsFor(s.idp, { aud: [CLIENT, 'other'], azp: CLIENT }), s.idp.key)));
      // a token without a kid, one key in the set → that key
      assert.ok(await s.verify(signJwt({ alg, typ: 'JWT' }, claimsFor(s.idp), s.idp.key)));
    } finally { await s.close(); }
  }
});

test('ID token: every wrong claim is refused (issuer, audience, azp, expiry, issue time, not-before, nonce, subject, at_hash)', async () => {
  const s = await setup();
  try {
    const sign = (over, extra) => signJwt(headerFor(s.idp.key), claimsFor(s.idp, over), s.idp.key);
    const now = Math.floor(Date.now() / 1000);
    await rejects(s.verify(sign({ iss: 'https://evil.example.com' })), /another issuer/);
    await rejects(s.verify(sign({ iss: s.idp.issuer + '/' })), /another issuer/);
    await rejects(s.verify(sign({ aud: 'someone-else' })), /not issued for this application/);
    await rejects(s.verify(sign({ aud: ['someone-else', 'x'] })), /not issued for this application/);
    await rejects(s.verify(sign({ aud: [CLIENT, 'other'] })), /no azp/);
    await rejects(s.verify(sign({ aud: [CLIENT, 'other'], azp: 'other' })), /another party/);
    await rejects(s.verify(sign({ azp: 'other' })), /another party/);
    await rejects(s.verify(sign({ exp: now - 120 })), /expired/);
    await rejects(s.verify(sign({ exp: undefined })), /no expiry/);
    await rejects(s.verify(sign({ iat: now + 600 })), /in the future/);
    await rejects(s.verify(sign({ iat: undefined })), /no issue time/);
    await rejects(s.verify(sign({ nbf: now + 600 })), /not valid yet/);
    await rejects(s.verify(sign({ nonce: 'another' })), /nonce/);
    await rejects(s.verify(sign({ nonce: undefined })), /nonce/);
    await rejects(s.verify(sign({ sub: '' })), /subject/);
    await rejects(s.verify(sign({ sub: undefined })), /subject/);
    await rejects(s.verify(sign({ sub: 'x'.repeat(300) })), /subject/);
    // 60 s of clock skew is allowed, no more
    assert.ok(await s.verify(sign({ exp: now - 30 })));
    assert.ok(await s.verify(sign({ iat: now + 30 })));
    // at_hash: checked when both it and the access token are there
    const at = 'access-token-value';
    const atHash = b64u(sha256(at).subarray(0, 16));
    assert.ok(await s.verify(sign({ at_hash: atHash }), { accessToken: at }));
    await rejects(s.verify(sign({ at_hash: atHash }), { accessToken: 'another-token' }), /at_hash/);
  } finally { await s.close(); }
});

test('ID token: the signature and the algorithm — none, HS256 forged from the public key (algorithm confusion), RS384, crit, a tampered payload, another key, an embedded jwk', async () => {
  const s = await setup();
  try {
    const good = signJwt(headerFor(s.idp.key), claimsFor(s.idp), s.idp.key);
    // alg "none", signature empty
    const none = `${b64u(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64u(JSON.stringify(claimsFor(s.idp)))}.`;
    await rejects(s.verify(none), /not accepted/);
    // HS256 with the provider's PUBLIC key (or the client secret) as the HMAC secret — what a naive library would accept
    for (const secret of [s.idp.key.publicKey.export({ type: 'spki', format: 'pem' }), s.idp.clientSecret, Buffer.from(JSON.stringify(s.idp.key.jwk))]) {
      await rejects(s.verify(signJwt({ alg: 'HS256', typ: 'JWT', kid: s.idp.key.kid }, claimsFor(s.idp), { secret })), /not accepted/);
    }
    await rejects(s.verify(signJwt({ alg: 'RS384', typ: 'JWT', kid: 'key-1' }, claimsFor(s.idp), s.idp.key)), /not accepted/);
    await rejects(s.verify(signJwt(headerFor(s.idp.key, { crit: ['exp'] }), claimsFor(s.idp), s.idp.key)), /critical header/);
    // a payload changed after signing
    const [h, p, sig] = good.split('.');
    const forged = `${h}.${b64u(JSON.stringify({ ...claimsFor(s.idp), sub: 'admin' }))}.${sig}`;
    await rejects(s.verify(forged), /signature is not valid/);
    // signed by a key the provider does not publish, under the published kid
    const stranger = makeKey('RS256', 'key-1');
    await rejects(s.verify(signJwt(headerFor(stranger), claimsFor(s.idp), stranger)), /signature is not valid/);
    // a key the token brings with it is never used
    await rejects(s.verify(signJwt({ ...headerFor(stranger), jwk: stranger.jwk, jku: 'https://evil.example.com/k' }, claimsFor(s.idp), stranger)), /signature is not valid/);
    // malformed
    await rejects(s.verify('a.b'), /three parts/);
    await rejects(s.verify('not a token'), /three parts/);
    await rejects(s.verify(`${b64u('[]')}.${b64u('{}')}.AA`), /malformed/);
    await rejects(s.verify(`!!!.${p}.${sig}`), /malformed/);
    await rejects(s.verify('x'.repeat(20000)), /too large/);
    await rejects(s.verify(undefined), /missing/);
    // the original still verifies
    assert.ok(await s.verify(good));
  } finally { await s.close(); }
});

test('ID token: a weak RSA key, a wrong curve, a key meant for encryption and a verify-less key_ops are not keys', async () => {
  const idp = await createFakeIdp();
  try {
    const weak = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const weakKey = { alg: 'RS256', kid: 'weak', privateKey: weak.privateKey, jwk: { ...weak.publicKey.export({ format: 'jwk' }), kid: 'weak', use: 'sig' } };
    const enc = makeKey('RS256', 'enc'); enc.jwk.use = 'enc';
    const noverify = makeKey('RS256', 'nov'); noverify.jwk.key_ops = ['encrypt'];
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const ec = { alg: 'ES256', kid: 'p384', privateKey: p384.privateKey, jwk: { ...p384.publicKey.export({ format: 'jwk' }), kid: 'p384', use: 'sig' } };
    const es = makeKey('ES256', 'es1');
    idp.keys.push(weakKey, enc, noverify, ec, es); // all published before the first verification
    const disc = await oidc.discover(fetch, idp.issuer, { allowHttp: true });
    const jwks = oidc.createJwksCache({ fetch, allowHttp: true });
    const verify = (token) => oidc.verifyIdToken(token, { disc, jwks, clientId: CLIENT, nonce: 'n-1' });
    await rejects(verify(signJwt(headerFor(weakKey), claimsFor(idp), weakKey)), /key the provider does not publish/);
    await rejects(verify(signJwt(headerFor(enc), claimsFor(idp), enc)), /does not publish/);
    await rejects(verify(signJwt(headerFor(noverify), claimsFor(idp), noverify)), /does not publish/);
    await rejects(verify(signJwt(headerFor(ec), claimsFor(idp), ec)), /does not publish/);
    // an ES256 token whose signature is not 64 bytes
    const bad = signJwt(headerFor(es), claimsFor(idp), es).split('.'); bad[2] = b64u(Buffer.alloc(10));
    await rejects(verify(bad.join('.')), /signature is not valid/);
    // and a real one by the good ES256 key verifies (the set is fine; only the unfit keys were skipped)
    assert.ok(await verify(signJwt(headerFor(es), claimsFor(idp), es)));
  } finally { await idp.close(); }
});

test('JWKS: kept for what the provider says, fetched again once on an unknown kid (rotation) and not more than once a minute', async () => {
  const idp = await createFakeIdp();
  try {
    const disc = await oidc.discover(fetch, idp.issuer, { allowHttp: true });
    let clock = Date.now();
    const jwks = oidc.createJwksCache({ fetch, allowHttp: true, now: () => clock });
    const verify = (token) => oidc.verifyIdToken(token, { disc, jwks, clientId: CLIENT, nonce: 'n-1', now: () => clock });
    const t1 = signJwt(headerFor(idp.key), claimsFor(idp), idp.key);
    await verify(t1); await verify(t1);
    assert.strictEqual(idp.jwksCalls, 1, 'the second verification used the cache');
    // the provider rotates its key: the new kid is unknown → one refetch (the set was last read more than a minute ago), then it verifies
    clock += 61000;
    const k2 = idp.rotate('key-2');
    await verify(signJwt(headerFor(k2), claimsFor(idp), k2));
    assert.strictEqual(idp.jwksCalls, 2);
    // a token under a kid nobody has: one refetch is allowed, a second within the minute is not
    clock += 61000;
    const ghost = makeKey('RS256', 'ghost');
    await rejects(verify(signJwt(headerFor(ghost), claimsFor(idp), ghost)), /does not publish/);
    assert.strictEqual(idp.jwksCalls, 3);
    await rejects(verify(signJwt(headerFor(ghost), claimsFor(idp), ghost)), /does not publish/);
    assert.strictEqual(idp.jwksCalls, 3, 'no hammering the provider');
    // past the max-age (600 s, never less than 5 min) the set is read again
    clock += 11 * 60000;
    await verify(signJwt(headerFor(k2), claimsFor(idp, { iat: Math.floor(clock / 1000), exp: Math.floor(clock / 1000) + 300 }), k2));
    assert.strictEqual(idp.jwksCalls, 4);
  } finally { await idp.close(); }
});

test('JWKS: a key rotated seconds after the set was first read is still picked up (the first read does not use up the once-a-minute allowance)', async () => {
  const idp = await createFakeIdp();
  try {
    const disc = await oidc.discover(fetch, idp.issuer, { allowHttp: true });
    let clock = Date.now();
    const jwks = oidc.createJwksCache({ fetch, allowHttp: true, now: () => clock });
    const verify = (token) => oidc.verifyIdToken(token, { disc, jwks, clientId: CLIENT, nonce: 'n-1', now: () => clock });
    await verify(signJwt(headerFor(idp.key), claimsFor(idp), idp.key)); // someone signs in: the set is read
    clock += 5000;
    const k2 = idp.rotate('key-2'); // the provider rotates five seconds later (seen with Keycloak)
    await verify(signJwt(headerFor(k2), claimsFor(idp), k2));
    assert.strictEqual(idp.jwksCalls, 2, 'one refetch, immediately');
    // ... but the allowance is then used up: another unknown kid within the minute does not read the set again
    clock += 5000;
    const ghost = makeKey('RS256', 'ghost');
    await rejects(verify(signJwt(headerFor(ghost), claimsFor(idp), ghost)), /does not publish/);
    assert.strictEqual(idp.jwksCalls, 2);
  } finally { await idp.close(); }
});

// ---- PKCE, the request and the exchange --------------------------------------------------------------------------------------

test('PKCE: the verifier is 43 characters of base64url and the challenge is its S256 (RFC 7636 appendix B vector)', () => {
  const { verifier, challenge } = oidc.pkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.strictEqual(challenge, b64u(sha256(verifier)));
  assert.strictEqual(b64u(sha256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.notStrictEqual(oidc.pkce().verifier, verifier);
});

test('authorization request: code flow, openid scope, state, nonce, PKCE S256 — every parameter present', () => {
  const url = new URL(oidc.authorizationUrl({ authorizationEndpoint: 'https://idp.example.com/authorize?tenant=a' }, { clientId: 'c', redirectUri: 'https://app.example.com/auth/oidc/callback', scope: 'openid email', state: 's', nonce: 'n', challenge: 'ch' }));
  assert.deepStrictEqual(Object.fromEntries(url.searchParams), { tenant: 'a', response_type: 'code', client_id: 'c', redirect_uri: 'https://app.example.com/auth/oidc/callback', scope: 'openid email', state: 's', nonce: 'n', code_challenge: 'ch', code_challenge_method: 'S256' });
});

test('client authentication: Basic with form-encoded id and secret (RFC 6749 §2.3.1), the POST body, or none for a public client', () => {
  const basic = oidc.clientAuth('client_secret_basic', 'my id', 'se:cr+et/%');
  const [id, secret] = Buffer.from(basic.headers.authorization.slice(6), 'base64').toString().split(':');
  assert.deepStrictEqual([decodeURIComponent(id.replace(/\+/g, '%20')), decodeURIComponent(secret.replace(/\+/g, '%20'))], ['my id', 'se:cr+et/%']);
  assert.ok(!id.includes(' ') && !secret.includes(':'));
  assert.deepStrictEqual(oidc.clientAuth('client_secret_post', 'c', 's'), { headers: {}, params: { client_id: 'c', client_secret: 's' } });
  assert.deepStrictEqual(oidc.clientAuth('none', 'c', null), { headers: {}, params: { client_id: 'c' } });
  assert.deepStrictEqual(oidc.clientAuth('client_secret_basic', 'c', null), { headers: {}, params: { client_id: 'c' } }, 'no secret, no secret sent');
});

test('code exchange: the provider checks the PKCE verifier and the client secret; its refusal is reduced to the OAuth error code', async () => {
  const s = await setup();
  try {
    const { verifier, challenge } = oidc.pkce();
    const redirectUri = 'http://127.0.0.1:1/auth/oidc/callback';
    const code = async () => { const r = await fetch(oidc.authorizationUrl(s.disc, { clientId: CLIENT, redirectUri, scope: 'openid', state: 'st', nonce: 'n-1', challenge }), { redirect: 'manual' }); return new URL(r.headers.get('location')).searchParams.get('code'); };
    const t = await oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_basic', code: await code(), redirectUri, verifier, allowHttp: true });
    assert.ok(t.idToken.split('.').length === 3 && t.accessToken);
    assert.ok(s.idp.tokenRequests.at(-1).authorization.startsWith('Basic '));
    assert.strictEqual(s.idp.tokenRequests.at(-1).form.code_verifier, verifier);
    // client_secret_post
    await oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_post', code: await code(), redirectUri, verifier, allowHttp: true });
    assert.strictEqual(s.idp.tokenRequests.at(-1).authorization, null);
    assert.strictEqual(s.idp.tokenRequests.at(-1).form.client_secret, s.idp.clientSecret);
    // the wrong verifier: the provider says no, and only its error code is kept
    await rejects(oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_basic', code: await code(), redirectUri, verifier: 'x'.repeat(43), allowHttp: true }), /^the provider refused the sign-in code \(invalid_grant\)$/);
    // a wrong secret
    await rejects(oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: 'wrong', authMethod: 'client_secret_basic', code: await code(), redirectUri, verifier, allowHttp: true }), /invalid_client/);
    // a code works once
    const c1 = await code();
    await oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_basic', code: c1, redirectUri, verifier, allowHttp: true });
    await rejects(oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_basic', code: c1, redirectUri, verifier, allowHttp: true }), /invalid_grant/);
    s.idp.failToken = { status: 400, error: 'invalid_grant' };
    try { await oidc.exchangeCode(fetch, s.disc, { clientId: CLIENT, clientSecret: s.idp.clientSecret, authMethod: 'client_secret_basic', code: 'x', redirectUri, verifier, allowHttp: true }); assert.fail('expected a refusal'); }
    catch (e) { assert.ok(!/secret detail/.test(e.message), 'the provider\'s description is never carried'); }
  } finally { await s.close(); }
});

test('userinfo: used only for a missing claim, and its subject must be the ID token\'s', async () => {
  const s = await setup();
  try {
    const ok = await oidc.userInfo(fetch, s.disc, 'at', 'user-1', { allowHttp: true });
    assert.strictEqual(ok.email, 'ada@example.com');
    s.idp.userinfoSub = 'someone-else';
    await rejects(oidc.userInfo(fetch, s.disc, 'at', 'user-1', { allowHttp: true }), /another subject/);
    assert.strictEqual(await oidc.userInfo(fetch, { ...s.disc, userinfoEndpoint: null }, 'at', 'user-1'), null);
  } finally { await s.close(); }
});

test('helpers: email_verified is true or "true" only; domains are matched exactly', () => {
  assert.deepStrictEqual([true, 'true', false, 'false', 'yes', 1, undefined, null].map(oidc.emailVerified), [true, true, false, false, false, false, false, false]);
  assert.strictEqual(oidc.domainOf('Ada@Sub.Example.COM'), 'sub.example.com');
  assert.ok(oidc.domainAllowed('a@example.com', ['example.com']));
  assert.ok(!oidc.domainAllowed('a@evil-example.com', ['example.com']));
  assert.ok(!oidc.domainAllowed('a@sub.example.com', ['example.com']));
  assert.ok(!oidc.domainAllowed('a@example.com.evil.io', ['example.com']));
  assert.ok(!oidc.domainAllowed('a@example.com', []));
});
