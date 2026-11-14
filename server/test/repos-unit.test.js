'use strict';
// The pieces of repositories (D86) that are plain functions: the App's JWT, the manifest, PKCE, the co-author, the migration.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createGithub } = require('../src/providers/github');
const { createGitlab } = require('../src/providers/gitlab');
const { createRepos, pkce, normalizeGitlabOrigin } = require('../src/repos');
const { createDb } = require('../src/db');
const repoAuth = require('../../lib/repo-auth');

const keys = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

test('the App JWT is RS256, signed with the App key, issued 60 s in the past and valid under 10 minutes', () => {
  const { privateKey, publicKey } = keys();
  const NOW = Date.UTC(2026, 10, 13, 12, 0, 0);
  const gh = createGithub({ now: () => NOW });
  const jwt = gh.appJwt({ clientId: 'Iv1.abc', pem: privateKey });
  const [h, p, s] = jwt.split('.');
  assert.deepStrictEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepStrictEqual(claims, { iat: NOW / 1000 - 60, exp: NOW / 1000 + 540, iss: 'Iv1.abc' });
  assert.ok(claims.exp - NOW / 1000 <= 600);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url')), 'verifies against the App\'s public key');
  assert.ok(!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), keys().publicKey, Buffer.from(s, 'base64url')), 'and not against another key');
  assert.ok(!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${Buffer.from('{"iss":"x"}').toString('base64url')}`), publicKey, Buffer.from(s, 'base64url')), 'a changed payload fails');
  assert.match(jwt, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'base64url, no padding');
});

test('the manifest is built from the instance\'s own address; the App name stays within GitHub\'s 34 characters', () => {
  const gh = createGithub({});
  const m = gh.buildManifest({ baseUrl: 'https://dash.example.com/', name: 'spectoflow-' + 'x'.repeat(60), isPublic: true });
  assert.strictEqual(m.name.length, 34);
  assert.strictEqual(m.url, 'https://dash.example.com');
  assert.strictEqual(m.redirect_url, 'https://dash.example.com/connect/github/manifest');
  assert.strictEqual(m.public, true);
  assert.ok(Object.values(m.default_permissions).every((v) => ['read', 'write'].includes(v)));
  assert.strictEqual(gh.manifestPostUrl({ org: 'a b', state: 's t' }), 'https://github.com/organizations/a%20b/settings/apps/new?state=s%20t');
  assert.strictEqual(gh.manifestPostUrl({ org: null, state: 'abc' }), 'https://github.com/settings/apps/new?state=abc');
});

test('PKCE: a 64-character verifier from the unreserved set and its S256 challenge', () => {
  const a = pkce(), b = pkce();
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.strictEqual(a.challenge, crypto.createHash('sha256').update(a.verifier).digest('base64url'));
  assert.notStrictEqual(a.verifier, b.verifier);
});

test('a GitLab host is an https origin: no path, credentials, query or other scheme', () => {
  assert.strictEqual(normalizeGitlabOrigin('https://gitlab.com'), 'https://gitlab.com');
  assert.strictEqual(normalizeGitlabOrigin(' https://git.example.com:8443/ '), 'https://git.example.com:8443');
  for (const bad of ['http://gitlab.com', 'https://gitlab.com/group', 'https://u:p@gitlab.com', 'https://gitlab.com?x=1', 'gitlab.com', 'ftp://gitlab.com', '', null, undefined]) assert.strictEqual(normalizeGitlabOrigin(bad), null, String(bad));
  const gl = createGitlab({});
  const url = gl.authorizeUrl({ origin: 'https://gitlab.com', clientId: 'id', redirectUri: 'https://s/cb', state: 'st', challenge: 'ch' });
  const q = new URL(url).searchParams;
  assert.deepStrictEqual([q.get('response_type'), q.get('scope'), q.get('code_challenge_method'), q.get('state')], ['code', 'api', 'S256', 'st']);
});

test('the co-author: a verified email as it is, otherwise a noreply address; a hostile local part cannot break the trailer', () => {
  const repos = createRepos({ db: {}, vault: {}, fetch: async () => { throw new Error('no network'); } });
  assert.deepStrictEqual(repos.coAuthorFor({ id: 'u1', email: 'alice.smith@example.com', email_verified_at: '2026-01-01' }, 'https://dash.example.com'), { name: 'alice.smith', email: 'alice.smith@example.com' });
  assert.deepStrictEqual(repos.coAuthorFor({ id: 'u1', email: 'alice@example.com', email_verified_at: null }, 'https://dash.example.com:8443'), { name: 'alice', email: 'u1@users.noreply.dash.example.com' });
  const hostile = repos.coAuthorFor({ id: 'u2', email: 'a<b>\nCo-authored-by: evil <e@x.io>@example.com', email_verified_at: null }, 'https://dash.example.com');
  assert.ok(repoAuth.normalizePerson(hostile), 'still a valid person');
  const msg = repoAuth.commitMessage({ title: 'T-1: x', body: 'b', coAuthor: hostile });
  assert.strictEqual((msg.match(/^Co-authored-by:/gm) || []).length, 1, 'exactly one trailer');
  assert.ok(!hostile.name.includes('\n') && !/[<>]/.test(hostile.name));
});

test('migration 0012 adds the repository tables and one platform permission, for Platform Admin only; rolling back removes them', async () => {
  const db = await createDb('sqlite::memory:');
  try {
    await db.migrate();
    for (const t of ['integrations', 'repo_connections', 'project_repos', 'oauth_states']) assert.ok(await db.knex.schema.hasTable(t), t);
    assert.deepStrictEqual((await db.knex('permissions').where({ key: 'platform.manage_integrations' })).map((r) => r.scope), ['platform']);
    assert.deepStrictEqual((await db.knex('role_permissions').where({ permission_key: 'platform.manage_integrations' })).map((r) => r.role_id), ['sys-platform-admin']);
    await db.knex.migrate.down(); // 0014 (single sign-on)
    await db.knex.migrate.down(); // 0013 (budgets)
    await db.knex.migrate.down(); // 0012 (this one)
    assert.strictEqual(await db.knex.migrate.currentVersion(), '0011');
    for (const t of ['integrations', 'repo_connections', 'project_repos', 'oauth_states']) assert.strictEqual(await db.knex.schema.hasTable(t), false, t);
    assert.strictEqual((await db.knex('permissions').where({ key: 'platform.manage_integrations' })).length, 0);
    await db.migrate();
    assert.ok(await db.knex.schema.hasTable('integrations'));
  } finally { await db.destroy(); }
});

test('one-time state: stored hashed, expires, belongs to its member and its purpose, works once', async () => {
  const db = await createDb('sqlite::memory:');
  try {
    await db.migrate();
    const state = await db.createOAuthState({ purpose: 'github-oauth', userId: 'u1', verifier: 'v'.repeat(64), data: { installationId: '42' } });
    const row = await db.knex('oauth_states').first();
    assert.notStrictEqual(row.state_hash, state);
    assert.ok(!JSON.stringify(row).includes(state), 'only a hash of the state is stored');
    assert.strictEqual(await db.takeOAuthState(state, 'gitlab-oauth', 'u1'), null, 'wrong purpose (and it is consumed by the attempt)');
    const again = await db.createOAuthState({ purpose: 'github-oauth', userId: 'u1', verifier: 'x', data: {} });
    assert.strictEqual(await db.takeOAuthState(again, 'github-oauth', 'u2'), null, 'another member');
    const ok = await db.createOAuthState({ purpose: 'github-oauth', userId: 'u1', verifier: 'abc', data: { installationId: '7' } });
    assert.deepStrictEqual(await db.takeOAuthState(ok, 'github-oauth', 'u1'), { verifier: 'abc', data: { installationId: '7' } });
    assert.strictEqual(await db.takeOAuthState(ok, 'github-oauth', 'u1'), null, 'once');
    const stale = await db.createOAuthState({ purpose: 'github-oauth', userId: 'u1' });
    await db.knex('oauth_states').update({ expires_at: new Date(Date.now() - 1) });
    assert.strictEqual(await db.takeOAuthState(stale, 'github-oauth', 'u1'), null, 'expired');
    for (const junk of [undefined, null, '', 'short', 'x'.repeat(500), 42]) assert.strictEqual(await db.takeOAuthState(junk, 'github-oauth', 'u1'), null);
  } finally { await db.destroy(); }
});
