'use strict';
// Repository credentials (D86) are shown nowhere: not in an API response, a page, a log line, an audit entry, nor a database column
// other than a sealed envelope — and what is sealed survives a key rotation. The one place a minted token is meant to travel is the
// frame to the machine that runs the git operation.
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { test } = require('node:test');
const assert = require('node:assert');
const { Writable } = require('node:stream');
const { boot, online, post, put, audit } = require('./helpers/accounts');
const { fakeProviders, GH, GL } = require('./helpers/providers');
const vaultLib = require('../src/vault');

const go = (who, path) => who.fetch(path, { redirect: 'manual' });
const where = (res) => res.headers.get('location');
const state = (url) => new URL(url, 'http://x').searchParams.get('state');
const SECRETS = [GH.clientSecret, GH.webhookSecret, GH.userToken, GH.installToken, GH.pat, GL.clientSecret, GL.access1, GL.refresh1, GL.pat, 'BEGIN PRIVATE KEY'];

test('no repository credential appears in a response, a page, a log, the audit log or any plaintext column; rotation re-seals them', async () => {
  const lines = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
  const fakes = fakeProviders();
  const ctx = await boot({ fetch: fakes.fetch, logger: { level: 'trace', stream } });
  const bodies = [];
  const seen = async (res) => { bodies.push(await res.clone().text()); return res; };
  try {
    await ctx.db.assignPlatformRole(ctx.ownerUserId, 'sys-platform-admin');
    const m = await online(ctx, { reply: (f) => (f.op === 'repo.push' ? { result: { branch: 'spectoflow/T-1', sha: 'd'.repeat(40), files: 1, title: 't', body: 'b' } } : { result: { ok: true } }) });

    // The whole life: create the App, connect GitHub and GitLab, paste tokens, link, push, open a PR, refresh, disconnect.
    const start = await seen(await post(ctx, '/api/integrations/github/manifest', {}));
    await seen(await go(ctx, `/connect/github/manifest?code=goodcode123&state=${(await start.json()).state}`));
    await seen(await go(ctx, `/connect/github/oauth?code=ghcode&state=${state(where(await go(ctx, '/connect/github/connect')))}`));
    await seen(await put(ctx, '/api/integrations/gitlab', { host: `https://${GL.HOST}`, clientId: GL.clientId, clientSecret: GL.clientSecret }));
    await seen(await go(ctx, `/connect/gitlab/callback?code=glcode&state=${state(where(await go(ctx, '/connect/gitlab/start')))}`));
    await seen(await post(ctx, '/api/repos/connections/token', { provider: 'github', token: GH.pat }));
    await seen(await post(ctx, '/api/repos/connections/token', { provider: 'gitlab', token: GL.pat }));
    const conns = (await (await seen(await ctx.fetch('/api/connections'))).json()).repositories.connections;
    const gh = conns.find((c) => c.kind === 'app_installation'), gl = conns.find((c) => c.kind === 'oauth');
    await seen(await ctx.fetch(`/api/repos/connections/${gh.id}/repos`));
    await seen(await ctx.fetch(`/api/repos/connections/${gl.id}/repos`));
    await seen(await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: gh.id, fullName: 'acme/widgets' }));
    await seen(await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-1' }));
    await ctx.db.knex('repo_connections').where({ id: gl.id }).update({ token_expires_at: new Date(Date.now() + 1000) });
    await seen(await ctx.fetch(`/api/repos/connections/${gl.id}/repos`));
    for (const path of ['/connections', `/projects/${m.serverId}/audit`, '/projects', `/api/projects/${m.serverId}/audit`, `/api/project?p=${m.serverId}`, '/api/hub/projects', '/api/admin/audit']) await seen(await ctx.fetch(path));
    // Failures that carry provider text and hostile log calls.
    fakes.st.prFails = true;
    await seen(await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-1' }));
    await seen(await post(ctx, '/api/repos/connections/token', { provider: 'github', token: `${GH.pat}-wrong` }));
    ctx.app.log.info({ secret: GH.pat, nested: { token: GL.pat } }, `message with ${GH.pat} and ${GL.pat} and ${GH.installToken}`);
    ctx.app.log.error(new Error(`boom ${GL.pat} ${GH.userToken}`), `failed ${GH.installToken}`);

    // 1. responses and pages
    bodies.forEach((b, i) => { for (const s of SECRETS) assert.ok(!b.includes(s), `response #${i} carried a secret (${s.slice(0, 12)}…)`); });
    // 2. the machine got a minted token, and ONLY the push frame carries one
    const frames = m.ops();
    assert.ok(frames.some((f) => f.repo && /^ghs_/.test(f.repo.secret)));
    assert.ok(frames.filter((f) => !f.repo).every((f) => !JSON.stringify(f).includes('ghs_')));
    // 3. logs
    const logs = lines.join('');
    assert.ok(logs.length > 500, 'something was logged');
    for (const s of SECRETS) assert.ok(!logs.includes(s), `a log line carried ${s.slice(0, 12)}…`);
    // 4. audit
    const entries = JSON.stringify((await ctx.db.listAudit({ limit: 200 })).entries);
    for (const s of SECRETS) assert.ok(!entries.includes(s), `the audit log carried ${s.slice(0, 12)}…`);
    const actions = (await audit(ctx)).map((e) => e.action);
    for (const a of ['integration.github.create', 'integration.gitlab.set', 'repo.connect', 'repo.link', 'repo.push', 'repo.pr']) assert.ok(actions.includes(a), a);
    // 5. every table: the only place a secret exists is a sealed envelope, and the envelope does not hold it in the clear
    const tables = (await ctx.db.knex.raw("select name from sqlite_master where type='table' and name not like 'knex_%' and name not like 'sqlite_%'")).map((r) => r.name);
    for (const t of tables) { const dump = JSON.stringify(await ctx.db.knex(t)); for (const s of SECRETS) assert.ok(!dump.includes(s), `table ${t} holds ${s.slice(0, 12)}…`); }

    // 6. rotation re-seals the integration, the App key and the connections' tokens (and nothing is left under the old key)
    const before = await vaultLib.inspectSecrets(ctx.db.knex, ctx.vault);
    assert.ok(before.total >= 7, `integrations (2×3 columns, minus the GitLab ones that are empty) and 3 connections: ${before.total}`);
    assert.strictEqual(before.readable, before.total);
    const next = vaultLib.createVault({ key: vaultLib.generateKey() });
    const n = await vaultLib.rotateSecrets(ctx.db.knex, ctx.vault, next);
    assert.strictEqual(n, before.total);
    const after = await vaultLib.inspectSecrets(ctx.db.knex, next);
    assert.deepStrictEqual(after, { total: before.total, readable: before.total });
    const row = await ctx.db.knex('integrations').where({ provider: 'github' }).first();
    assert.strictEqual(next.decrypt(row.private_key_ciphertext, 'integration-private-key', 'github'), fakes.st.privateKey);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('an envelope copied between rows is refused: a connection\'s token cannot be replayed on another connection or as an integration secret', async () => {
  const fakes = fakeProviders();
  const ctx = await boot({ fetch: fakes.fetch });
  try {
    await ctx.db.assignPlatformRole(ctx.ownerUserId, 'sys-platform-admin');
    const a = await (await post(ctx, '/api/repos/connections/token', { provider: 'github', token: GH.pat })).json();
    const b = await (await post(ctx, '/api/repos/connections/token', { provider: 'github', token: GH.pat, label: 'second' })).json();
    const rowA = await ctx.db.knex('repo_connections').where({ id: a.connection.id }).first();
    assert.throws(() => ctx.vault.decrypt(rowA.secret_ciphertext, 'repo-connection', b.connection.id), (e) => e.code === 'tampered');
    assert.throws(() => ctx.vault.decrypt(rowA.secret_ciphertext, 'integration-client-secret', 'github'), (e) => e.code === 'tampered');
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});
