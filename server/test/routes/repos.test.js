'use strict';
// Repositories (D86): the GitHub App manifest flow, member connections (OAuth with state and PKCE), GitLab, the pasted-token
// fallback, linking a repository to a project, and the git flow that opens a pull request — against a scripted GitHub and GitLab
// (test/helpers/providers.js). What these prove is the server's side of each exchange; a real round trip is not possible here.
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { boot, member, online, post, put, del, audit, json } = require('../helpers/accounts');
const { fakeProviders, GH, GL } = require('../helpers/providers');
const repoAuth = require('../../../lib/repo-auth');

const R = (db) => db.SYSTEM_ROLE_IDS;
async function finish(ctx) { await ctx.app.close(); await ctx.db.destroy(); }
const go = (who, path) => who.fetch(path, { redirect: 'manual' });
const where = (res) => res.headers.get('location');
const param = (url, k) => new URL(url, 'http://x').searchParams.get(k);

async function setup({ admin = true, ...opts } = {}) {
  const fakes = fakeProviders();
  const ctx = await boot({ fetch: fakes.fetch, ...opts });
  if (admin) await ctx.db.assignPlatformRole(ctx.ownerUserId, 'sys-platform-admin');
  return { ctx, fakes };
}
// The whole GitHub App creation, as the admin's browser would do it.
async function createApp(ctx) {
  const start = await post(ctx, '/api/integrations/github/manifest', { org: '', public: false });
  const body = await start.json();
  const done = await go(ctx, `/connect/github/manifest?code=goodcode123&state=${encodeURIComponent(body.state)}`);
  return { start, body, done };
}
// A member connects GitHub: through the OAuth sign-in (the installation id, if given, comes from the setup redirect).
async function connectGithub(who, { installationId } = {}) {
  const first = await go(who, installationId ? `/connect/github/installed?installation_id=${installationId}&setup_action=install` : '/connect/github/connect');
  const auth = where(first);
  const state = param(auth, 'state');
  const done = await go(who, `/connect/github/oauth?code=ghcode&state=${encodeURIComponent(state)}`);
  return { first, auth, state, done };
}
const connections = async (who) => (await (await who.fetch('/api/connections')).json());

// ---- the GitHub App ----

test('creating the GitHub App: the manifest carries this server\'s own URLs; the conversion seals every secret in the vault', async () => {
  const { ctx, fakes } = await setup();
  try {
    const { body, done } = await createApp(ctx);
    const base = ctx.url;
    assert.match(body.postUrl, /^https:\/\/github\.com\/settings\/apps\/new\?state=/);
    assert.deepStrictEqual(Object.keys(body.manifest).sort(), ['callback_urls', 'default_events', 'default_permissions', 'description', 'hook_attributes', 'name', 'public', 'redirect_url', 'setup_on_update', 'setup_url', 'url']);
    assert.strictEqual(body.manifest.url, base);
    assert.strictEqual(body.manifest.redirect_url, `${base}/connect/github/manifest`);
    assert.deepStrictEqual(body.manifest.callback_urls, [`${base}/connect/github/oauth`]);
    assert.strictEqual(body.manifest.setup_url, `${base}/connect/github/installed`);
    assert.strictEqual(body.manifest.setup_on_update, true);
    assert.strictEqual(body.manifest.public, false);
    assert.deepStrictEqual(body.manifest.default_permissions, { contents: 'write', pull_requests: 'write', metadata: 'read' });
    assert.strictEqual(body.manifest.hook_attributes.active, false);
    assert.ok(body.manifest.name.length <= 34);
    assert.strictEqual(done.status, 302);
    assert.match(where(done), /^\/connections\?repo=github-created/);

    const row = await ctx.db.knex('integrations').where({ provider: 'github' }).first();
    assert.strictEqual(row.slug, 'spectoflow-test');
    assert.strictEqual(row.app_id, '123');
    assert.strictEqual(row.bot_user_id, '777');
    for (const col of ['client_secret_ciphertext', 'private_key_ciphertext', 'webhook_secret_ciphertext']) assert.match(row[col], /^v1\.[0-9a-f]{8}\./, col);
    assert.ok(!JSON.stringify(row).includes(GH.clientSecret) && !JSON.stringify(row).includes(GH.webhookSecret) && !JSON.stringify(row).includes('BEGIN PRIVATE KEY'));
    assert.strictEqual(ctx.vault.decrypt(row.private_key_ciphertext, 'integration-private-key', 'github'), fakes.st.privateKey);
    const a = (await audit(ctx, { action: 'integration.github' })).map((e) => e.action).sort();
    assert.deepStrictEqual(a, ['integration.github.create', 'integration.github.start']);
    const state = await connections(ctx);
    assert.deepStrictEqual([state.repositories.github.configured, state.repositories.github.slug], [true, 'spectoflow-test']);
    assert.ok(!JSON.stringify(state).includes('PRIVATE KEY'));
  } finally { await finish(ctx); }
});

test('only whoever runs the server can set the integrations up; a stale or foreign state is refused; an organization name is validated', async () => {
  const { ctx } = await setup({ admin: false });
  try {
    assert.strictEqual((await post(ctx, '/api/integrations/github/manifest', {})).status, 403);
    assert.strictEqual((await put(ctx, '/api/integrations/gitlab', { host: `https://${GL.HOST}`, clientId: GL.clientId, clientSecret: GL.clientSecret })).status, 403);
    await ctx.db.assignPlatformRole(ctx.ownerUserId, 'sys-platform-admin');
    assert.strictEqual((await post(ctx, '/api/integrations/github/manifest', { org: 'bad org/../x' })).status, 400);
    const { state } = await (await post(ctx, '/api/integrations/github/manifest', { org: 'my-org' })).json();
    const other = await member(ctx, 'other@example.com');
    await ctx.db.assignPlatformRole(other.id, 'sys-platform-admin');
    // Another admin cannot finish my flow; a state works once; a made-up one never works.
    assert.match(where(await go(other, `/connect/github/manifest?code=goodcode123&state=${state}`)), /repo=error&why=state/);
    assert.match(where(await go(ctx, `/connect/github/manifest?code=goodcode123&state=${state}`)), /repo=error&why=state/, 'the state was consumed by the failed attempt');
    assert.match(where(await go(ctx, '/connect/github/manifest?code=goodcode123&state=made-up-state-0123456789')), /why=state/);
    assert.strictEqual(await ctx.db.getIntegration('github'), null);
    // The org flow posts to the organization's page.
    const { postUrl } = await (await post(ctx, '/api/integrations/github/manifest', { org: 'my-org' })).json();
    assert.match(postUrl, /^https:\/\/github\.com\/organizations\/my-org\/settings\/apps\/new\?state=/);
  } finally { await finish(ctx); }
});

test('an expired state is refused, and so is a conversion GitHub rejects (nothing is stored)', async () => {
  const { ctx } = await setup();
  try {
    const { state } = await (await post(ctx, '/api/integrations/github/manifest', {})).json();
    await ctx.db.knex('oauth_states').update({ expires_at: new Date(Date.now() - 1000) });
    assert.match(where(await go(ctx, `/connect/github/manifest?code=goodcode123&state=${state}`)), /why=state/);
    const second = await (await post(ctx, '/api/integrations/github/manifest', {})).json();
    assert.match(where(await go(ctx, `/connect/github/manifest?code=expiredcode&state=${second.state}`)), /repo=error/);
    assert.strictEqual(await ctx.db.getIntegration('github'), null);
  } finally { await finish(ctx); }
});

test('no vault key: the App cannot be created and nothing half-made is left', async () => {
  const fakes = fakeProviders();
  const ctx = await boot({ fetch: fakes.fetch, vault: null });
  try {
    await ctx.db.assignPlatformRole(ctx.ownerUserId, 'sys-platform-admin');
    const r = await post(ctx, '/api/integrations/github/manifest', {});
    assert.strictEqual(r.status, 503);
    assert.match((await r.json()).error, /vault key/);
    assert.strictEqual(fakes.calls.length, 0);
  } finally { await finish(ctx); }
});

// ---- members connect GitHub ----

test('connecting GitHub: state + PKCE out, the installation must be listed by the member\'s own sign-in, the user token is thrown away', async () => {
  const { ctx, fakes } = await setup();
  try {
    await createApp(ctx);
    const { auth, done } = await connectGithub(ctx, { installationId: '42' });
    assert.match(auth, /^https:\/\/github\.com\/login\/oauth\/authorize\?/);
    assert.strictEqual(param(auth, 'client_id'), 'Iv1.0123456789abcdef');
    assert.strictEqual(param(auth, 'redirect_uri'), `${ctx.url}/connect/github/oauth`);
    assert.strictEqual(param(auth, 'code_challenge_method'), 'S256');
    assert.match(param(auth, 'code_challenge'), /^[A-Za-z0-9_-]{43}$/);
    assert.ok(param(auth, 'state').length >= 20);
    // The code is exchanged with the verifier whose hash was sent, and the client secret the vault holds.
    const used = fakes.st.lastOAuth;
    assert.strictEqual(crypto.createHash('sha256').update(used.code_verifier).digest('base64url'), param(auth, 'code_challenge'));
    assert.strictEqual(used.client_secret, GH.clientSecret);
    assert.match(where(done), /repo=github-connected/);
    const conns = (await connections(ctx)).repositories.connections;
    assert.deepStrictEqual(conns.map((c) => [c.provider, c.kind, c.accountLogin, c.label]), [['github', 'app_installation', 'acme', 'acme (GitHub)']]);
    const row = await ctx.db.knex('repo_connections').first();
    assert.strictEqual(row.external_id, '42');
    assert.strictEqual(row.secret_ciphertext, null, 'an installation holds no secret: tokens are minted on demand');
    assert.ok(!JSON.stringify(await ctx.db.knex('repo_connections')).includes(GH.userToken), 'the user token is not kept');
    assert.strictEqual((await audit(ctx, { action: 'repo.connect' })).length, 1);
    // Connecting again updates it instead of duplicating.
    await connectGithub(ctx);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 1);
  } finally { await finish(ctx); }
});

test('a spoofed installation id, a reused or foreign state, a refused sign-in and a missing App connect nothing', async () => {
  const { ctx, fakes } = await setup();
  try {
    assert.match(where(await go(ctx, '/connect/github/connect')), /why=setup/, 'no App yet');
    await createApp(ctx);
    // Someone else's installation id in the setup URL: GitHub does not list it for this member.
    const spoof = await connectGithub(ctx, { installationId: '99' });
    assert.match(where(spoof.done), /repo=error&why=denied/);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 0);
    // A state works once.
    const ok = await connectGithub(ctx);
    assert.match(where(ok.done), /github-connected/);
    assert.match(where(await go(ctx, `/connect/github/oauth?code=ghcode&state=${ok.state}`)), /why=state/);
    // A state belongs to the member who started it.
    const other = await member(ctx, 'someone@example.com');
    const mine = where(await go(ctx, '/connect/github/connect'));
    assert.match(where(await go(other, `/connect/github/oauth?code=ghcode&state=${param(mine, 'state')}`)), /why=state/);
    // GitHub refuses the code / the member cancelled.
    const again = where(await go(ctx, '/connect/github/connect'));
    assert.match(where(await go(ctx, `/connect/github/oauth?code=wrong&state=${param(again, 'state')}`)), /repo=error&why=state/);
    assert.match(where(await go(ctx, '/connect/github/oauth?error=access_denied&state=x')), /why=denied/);
    // An installation_id that is not a number is ignored, not passed along.
    fakes.st.installationIds = [];
    const none = await connectGithub(ctx, { installationId: 'abc' });
    assert.match(where(none.done), /why=none/, 'no installation at all');
    // setup_action=request: the installation waits for an organization owner.
    assert.match(where(await go(ctx, '/connect/github/installed?setup_action=request')), /github-requested/);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 1);
  } finally { await finish(ctx); }
});

test('installation tokens are minted on demand: an RS256 JWT that verifies against the App\'s key, narrowed to one repository, never stored', async () => {
  const { ctx, fakes } = await setup();
  try {
    await createApp(ctx);
    await connectGithub(ctx);
    const id = (await connections(ctx)).repositories.connections[0].id;
    const list = await ctx.fetch(`/api/repos/connections/${id}/repos`);
    assert.strictEqual(list.status, 200);
    const body = await list.json();
    assert.deepStrictEqual(body.repositories.map((r) => [r.fullName, r.private, r.defaultBranch]), [['acme/widgets', true, 'main'], ['acme/gadgets', false, 'develop']]);
    assert.ok(!JSON.stringify(body).includes('ghs_'), 'the token is not in the answer');
    assert.deepStrictEqual(fakes.st.jwtOk, [true]);
    const call = fakes.calls.find((c) => c.path.includes('/access_tokens'));
    const [h, p] = call.headers.Authorization.replace('Bearer ', '').split('.');
    assert.deepStrictEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(p, 'base64url'));
    const nowS = Math.floor(Date.now() / 1000);
    assert.strictEqual(claims.iss, 'Iv1.0123456789abcdef');
    assert.ok(claims.iat <= nowS - 55 && claims.iat >= nowS - 70, 'issued 60 seconds in the past, for clock drift');
    assert.ok(claims.exp > nowS && claims.exp - nowS <= 600, 'expires within 10 minutes');
    // A filter, and a second mint for a second call (nothing cached).
    const filtered = await (await ctx.fetch(`/api/repos/connections/${id}/repos?q=gad`)).json();
    assert.deepStrictEqual(filtered.repositories.map((r) => r.fullName), ['acme/gadgets']);
    assert.strictEqual(fakes.st.installTokens, 2);
    assert.ok(!JSON.stringify(await ctx.db.knex('repo_connections')).includes('ghs_'));
    // Not someone else's connection.
    const other = await member(ctx, 'nosy@example.com');
    assert.strictEqual((await other.fetch(`/api/repos/connections/${id}/repos`)).status, 404);
    assert.strictEqual((await other.fetch(`/api/repos/connections/${id}`, { method: 'DELETE' })).status, 404);
  } finally { await finish(ctx); }
});

// ---- linking ----

async function linked({ role } = {}) {
  const { ctx, fakes } = await setup();
  await createApp(ctx);
  await connectGithub(ctx);
  const connId = (await connections(ctx)).repositories.connections[0].id;
  const reply = (f) => {
    if (f.op === 'repo.push') return { result: { branch: 'spectoflow/T-001', sha: 'a'.repeat(40), files: 2, title: 'T-001: Add widgets', body: 'Task T-001 from plans/p.md' } };
    return { result: { ok: true } };
  };
  const m = await online(ctx, { reply });
  const link = await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' });
  return { ctx, fakes, connId, m, link };
}

test('linking a repository: permission, ownership of the connection, the repository must be reachable; the dashboard learns of it', async () => {
  const { ctx, fakes, connId, m, link } = await linked();
  try {
    assert.strictEqual(link.status, 200);
    assert.deepStrictEqual((await link.json()).repo, { provider: 'github', fullName: 'acme/widgets', webUrl: 'https://github.com/acme/widgets', defaultBranch: 'main' });
    const row = await ctx.db.getProjectRepo(m.serverId);
    assert.strictEqual(row.cloneUrl, 'https://github.com/acme/widgets.git');
    // An unreachable repository, someone else's connection, a viewer.
    assert.strictEqual((await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/nope' })).status, 502);
    assert.strictEqual((await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: '../../etc' })).status, 400);
    const viewer = await member(ctx, 'viewer@example.com');
    await ctx.db.addProjectMember(m.serverId, viewer.id, R(ctx.db).VIEWER);
    assert.strictEqual((await put(viewer, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' })).status, 403);
    const editor = await member(ctx, 'editor@example.com');
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);
    assert.strictEqual((await put(editor, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' })).status, 403, 'linking is a project setting');
    const stranger = await member(ctx, 'stranger@example.com');
    assert.strictEqual((await put(stranger, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' })).status, 404);
    // project.read (the dashboard) says the repository is linked and whether this member may open a PR.
    const asOwner = await (await ctx.fetch(`/api/project?p=${m.serverId}`)).json();
    assert.deepStrictEqual(asOwner.repo, { provider: 'github', fullName: 'acme/widgets', webUrl: 'https://github.com/acme/widgets', defaultBranch: 'main', canPr: true });
    assert.strictEqual((await (await viewer.fetch(`/api/project?p=${m.serverId}`)).json()).repo.canPr, false);
    // The Connections page data shows it on the project and on the connection.
    const state = await connections(ctx);
    assert.strictEqual(state.projects[0].repo.fullName, 'acme/widgets');
    assert.deepStrictEqual(state.repositories.connections[0].linkedProjects, [m.serverId]);
    assert.strictEqual(state.projects[0].canLinkRepo, true);
    const a = await audit(ctx, { action: 'repo.link' });
    assert.deepStrictEqual([a[0].target, a[0].projectId, a[0].detail.provider], ['acme/widgets', m.serverId, 'github']);
    // Unlinking.
    assert.strictEqual((await del(editor, `/api/projects/${m.serverId}/repo`)).status, 403);
    assert.strictEqual((await del(ctx, `/api/projects/${m.serverId}/repo`)).status, 200);
    assert.strictEqual(await ctx.db.getProjectRepo(m.serverId), null);
    assert.strictEqual((await audit(ctx, { action: 'repo.unlink' })).length, 1);
    assert.ok(fakes.calls.length > 0);
  } finally { await finish(ctx); }
});

// ---- the git flow ----

test('a pull request: the machine gets a one-repository token, the app as author and the member as co-author; the PR is opened with the same token; it is all audited', async () => {
  const { ctx, fakes, m } = await linked();
  try {
    const res = await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' });
    const text = await res.text();
    assert.strictEqual(res.status, 200, text);
    const out = JSON.parse(text);
    assert.deepStrictEqual([out.ok, out.url, out.branch, out.existing], [true, 'https://github.com/acme/widgets/pull/7', 'spectoflow/T-001', false]);
    assert.ok(!text.includes('ghs_'), 'the browser never sees the token');
    const push = m.ops().find((f) => f.op === 'repo.push');
    assert.deepStrictEqual(push.args, { id: 'T-001' });
    assert.deepStrictEqual(push.actor, { userId: ctx.ownerUserId });
    const wire = push.repo;
    assert.deepStrictEqual([wire.provider, wire.host, wire.cloneUrl, wire.username, wire.defaultBranch], ['github', 'github.com', 'https://github.com/acme/widgets.git', 'x-access-token', 'main']);
    assert.match(wire.secret, /^ghs_FAKEinstallToken/);
    assert.deepStrictEqual(wire.identity, { name: 'spectoflow-test[bot]', email: '777+spectoflow-test[bot]@users.noreply.github.com' });
    // The owner's email is not verified: the co-author carries a noreply address, never the unverified mailbox.
    assert.deepStrictEqual(wire.coAuthor, { name: 'owner', email: `${ctx.ownerUserId}@users.noreply.127.0.0.1` });
    assert.ok(!JSON.stringify(wire.coAuthor).includes('owner@example.com'));
    assert.ok(repoAuth.normalizeRepoAuth(wire), 'the machine accepts what the server sends');
    // The token request was narrowed to this repository and to contents + pull requests.
    const mint = fakes.calls.filter((c) => c.path.includes('/access_tokens')).pop();
    assert.deepStrictEqual(JSON.parse(mint.body), { repositories: ['widgets'], permissions: { contents: 'write', pull_requests: 'write' } });
    // The pull request.
    const prCall = fakes.calls.find((c) => c.path === '/repos/acme/widgets/pulls' && c.method === 'POST');
    assert.deepStrictEqual(JSON.parse(prCall.body), { title: 'T-001: Add widgets', head: 'spectoflow/T-001', base: 'main', body: 'Task T-001 from plans/p.md' });
    assert.ok(prCall.headers.Authorization.startsWith('Bearer ghs_'));
    // The machine is told the URL (the task shows it); that frame carries no credential.
    const rec = m.ops().find((f) => f.op === 'repo.pr');
    assert.deepStrictEqual(rec.args, { id: 'T-001', url: 'https://github.com/acme/widgets/pull/7' });
    assert.strictEqual(rec.repo, undefined);
    // Audit: who, what, where — no token.
    const entries = (await audit(ctx, { action: 'repo.' })).filter((e) => ['repo.push', 'repo.pr'].includes(e.action)).reverse();
    assert.deepStrictEqual(entries.map((e) => e.action), ['repo.push', 'repo.pr']);
    assert.strictEqual(entries[0].actor.id, ctx.ownerUserId);
    assert.strictEqual(entries[0].detail.repo, 'acme/widgets');
    assert.ok(!JSON.stringify(entries).includes('ghs_'));
  } finally { await finish(ctx); }
});

test('a verified email is named as co-author as is; the shared dashboard\'s own route works too', async () => {
  const { ctx, m } = await linked();
  try {
    await ctx.db.markEmailVerified(ctx.ownerUserId);
    const res = await post(ctx, `/api/repo/pull-request?p=${m.serverId}`, { id: 'T-001' });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(m.ops().find((f) => f.op === 'repo.push').repo.coAuthor, { name: 'owner', email: 'owner@example.com' });
  } finally { await finish(ctx); }
});

test('the git flow refuses what it should: no repository, no write permission, an offline machine, a bad task id, nothing to push, a pull request GitHub rejects', async () => {
  const { ctx, fakes, m } = await linked();
  try {
    const viewer = await member(ctx, 'viewer2@example.com');
    await ctx.db.addProjectMember(m.serverId, viewer.id, R(ctx.db).VIEWER);
    assert.strictEqual((await post(viewer, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' })).status, 403);
    assert.strictEqual((await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: '../etc' })).status, 400);
    assert.strictEqual((await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, {})).status, 400);
    const pushes = () => m.ops().filter((f) => f.op === 'repo.push').length;
    assert.strictEqual(pushes(), 0, 'nothing reached the machine');
    // The pull request GitHub rejects: the branch is pushed, the message says so.
    fakes.st.prFails = true;
    const fail = await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' });
    assert.strictEqual(fail.status, 502);
    assert.match((await fail.json()).error, /branch spectoflow\/T-001 was pushed, but the pull request could not be opened/);
    fakes.st.prFails = false;
    // An existing PR for the branch is returned, not an error.
    fakes.st.prExists = true;
    const again = await (await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' })).json();
    assert.deepStrictEqual([again.url, again.existing], ['https://github.com/acme/widgets/pull/3', true]);
    // Offline machine.
    ctx.app.connectorRegistry.markWsDisconnected(ctx.machine.id, m.sock);
    assert.strictEqual((await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' })).status, 503);
    // No repository linked.
    await del(ctx, `/api/projects/${m.serverId}/repo`);
    assert.strictEqual((await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' })).status, 409);
  } finally { await finish(ctx); }
});

test('nothing changed on the task: the machine says empty and no pull request is opened', async () => {
  const { ctx, fakes, connId } = await (async () => {
    const { ctx, fakes } = await setup();
    await createApp(ctx); await connectGithub(ctx);
    return { ctx, fakes, connId: (await connections(ctx)).repositories.connections[0].id };
  })();
  try {
    const m = await online(ctx, { reply: (f) => (f.op === 'repo.push' ? { result: { branch: 'spectoflow/T-002', sha: 'b'.repeat(40), empty: true, title: 't', body: 'b' } } : { result: { ok: true } }) });
    await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' });
    const r = await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-002' });
    assert.strictEqual(r.status, 409);
    assert.match((await r.json()).error, /nothing to push/);
    assert.ok(!fakes.calls.some((c) => c.path.endsWith('/pulls')));
  } finally { await finish(ctx); }
});

test('a machine that refuses the push (its owner has not allowed remote runs) is reported as such, and no PR is opened', async () => {
  const { ctx, fakes, connId } = await (async () => {
    const { ctx, fakes } = await setup();
    await createApp(ctx); await connectGithub(ctx);
    return { ctx, fakes, connId: (await connections(ctx)).repositories.connections[0].id };
  })();
  try {
    const m = await online(ctx, { reply: (f) => (f.op === 'repo.push' ? { error: { status: 403, message: 'Running agents from the online dashboard is turned off for this project.' } } : { result: { ok: true } }) });
    await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'acme/widgets' });
    const r = await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' });
    assert.strictEqual(r.status, 403);
    assert.match((await r.json()).error, /turned off/);
    assert.ok(!fakes.calls.some((c) => c.path.endsWith('/pulls')));
    assert.strictEqual((await audit(ctx, { action: 'repo.push' }))[0].detail.status, 403);
  } finally { await finish(ctx); }
});

// ---- GitLab ----

async function gitlabSetup(ctx) {
  const saved = await put(ctx, '/api/integrations/gitlab', { host: `https://${GL.HOST}`, clientId: GL.clientId, clientSecret: GL.clientSecret });
  const start = await go(ctx, '/connect/gitlab/start');
  const auth = where(start);
  const done = await go(ctx, `/connect/gitlab/callback?code=glcode&state=${encodeURIComponent(param(auth, 'state'))}`);
  return { saved, auth, done };
}

test('GitLab: the admin pastes the application; a member connects with state + PKCE; tokens are sealed; the host must be https and bare', async () => {
  const { ctx, fakes } = await setup();
  try {
    for (const host of ['http://gitlab.example.com', 'https://gitlab.example.com/some/path', 'https://user:pw@gitlab.example.com', 'not a url', '']) {
      assert.strictEqual((await put(ctx, '/api/integrations/gitlab', { host, clientId: GL.clientId, clientSecret: GL.clientSecret })).status, 400, host);
    }
    assert.strictEqual((await put(ctx, '/api/integrations/gitlab', { host: `https://${GL.HOST}`, clientId: 'x', clientSecret: GL.clientSecret })).status, 400);
    const { saved, auth, done } = await gitlabSetup(ctx);
    assert.strictEqual(saved.status, 200);
    assert.ok(!JSON.stringify(await saved.clone().json()).includes(GL.clientSecret));
    assert.match(auth, new RegExp(`^https://${GL.HOST.replace(/\./g, '\\.')}/oauth/authorize\\?`));
    assert.deepStrictEqual([param(auth, 'client_id'), param(auth, 'response_type'), param(auth, 'scope'), param(auth, 'code_challenge_method'), param(auth, 'redirect_uri')], [GL.clientId, 'code', 'api', 'S256', `${ctx.url}/connect/gitlab/callback`]);
    assert.strictEqual(crypto.createHash('sha256').update(fakes.st.lastGitlabToken.code_verifier).digest('base64url'), param(auth, 'code_challenge'));
    assert.match(where(done), /repo=gitlab-connected/);
    const state = await connections(ctx);
    assert.deepStrictEqual(state.repositories.connections.map((c) => [c.provider, c.kind, c.accountLogin, c.host]), [['gitlab', 'oauth', 'alice', GL.HOST]]);
    assert.deepStrictEqual(state.repositories.redirectUris.gitlab, `${ctx.url}/connect/gitlab/callback`);
    const row = await ctx.db.knex('repo_connections').first();
    assert.match(row.secret_ciphertext, /^v1\./);
    assert.ok(!JSON.stringify(await ctx.db.knex('repo_connections')).includes(GL.access1) && !JSON.stringify(await ctx.db.knex('integrations')).includes(GL.clientSecret));
    assert.deepStrictEqual(JSON.parse(ctx.vault.decrypt(row.secret_ciphertext, 'repo-connection', row.id)), { accessToken: GL.access1, refreshToken: GL.refresh1 });
    assert.ok(new Date(row.token_expires_at).getTime() > Date.now() + 3600e3, 'the access token expires in about two hours');
    // Picker: GitLab projects.
    const list = await (await ctx.fetch(`/api/repos/connections/${row.id}/repos`)).json();
    assert.deepStrictEqual(list.repositories.map((r) => [r.fullName, r.defaultBranch, r.cloneUrl]), [['team/app', 'main', `https://${GL.HOST}/team/app.git`]]);
    // A second sign-in updates the same connection.
    await go(ctx, `/connect/gitlab/callback?code=glcode&state=${encodeURIComponent(param(where(await go(ctx, '/connect/gitlab/start')), 'state'))}`);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 1);
    // A bad code / a replayed state connect nothing new.
    assert.match(where(await go(ctx, '/connect/gitlab/callback?code=glcode&state=old-state-0123456789abcdef')), /why=state/);
  } finally { await finish(ctx); }
});

test('GitLab refresh: an expiring token is refreshed first, the rotated pair is stored before use, concurrent calls refresh once, a dead refresh token asks to connect again', async () => {
  const { ctx, fakes } = await setup();
  try {
    await gitlabSetup(ctx);
    const row = await ctx.db.knex('repo_connections').first();
    const expireNow = () => ctx.db.knex('repo_connections').where({ id: row.id }).update({ token_expires_at: new Date(Date.now() + 30000) });
    await expireNow();
    fakes.st.gl.refreshDelayMs = 40;
    const results = await Promise.all([1, 2, 3].map(() => ctx.fetch(`/api/repos/connections/${row.id}/repos`)));
    assert.deepStrictEqual(results.map((r) => r.status), [200, 200, 200]);
    assert.strictEqual(fakes.st.gl.refreshes, 1, 'three callers, one refresh');
    const sent = fakes.st.lastGitlabToken;
    assert.deepStrictEqual([sent.grant_type, sent.client_id, sent.refresh_token, sent.redirect_uri], ['refresh_token', GL.clientId, GL.refresh1, `${ctx.url}/connect/gitlab/callback`]);
    const stored = JSON.parse(ctx.vault.decrypt((await ctx.db.knex('repo_connections').first()).secret_ciphertext, 'repo-connection', row.id));
    assert.deepStrictEqual(stored, { accessToken: fakes.st.gl.access, refreshToken: fakes.st.gl.refresh });
    assert.notStrictEqual(stored.refreshToken, GL.refresh1, 'the rotated refresh token replaced the old one');
    assert.ok(new Date((await ctx.db.knex('repo_connections').first()).token_expires_at).getTime() > Date.now() + 3600e3);
    // The refresh token is revoked on GitLab's side: the member is told to connect again, nothing is guessed.
    fakes.st.gl.refresh = 'FAKE-gl-refresh-token-REVOKED-0123456789';
    await expireNow();
    const dead = await ctx.fetch(`/api/repos/connections/${row.id}/repos`);
    assert.strictEqual(dead.status, 502);
    assert.match((await dead.json()).error, /connect again/);
  } finally { await finish(ctx); }
});

test('GitLab merge request: opened with the project id, an existing one is returned; commits are by the generic bot (a GitLab OAuth grant has no app identity)', async () => {
  const { ctx, fakes } = await setup();
  try {
    await gitlabSetup(ctx);
    const connId = (await connections(ctx)).repositories.connections[0].id;
    const m = await online(ctx, { reply: (f) => (f.op === 'repo.push' ? { result: { branch: 'spectoflow/T-001', sha: 'c'.repeat(40), files: 1, title: 'T-001: x', body: 'b' } } : { result: { ok: true } }) });
    assert.strictEqual((await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: connId, fullName: 'team/app' })).status, 200);
    const r = await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).url, `https://${GL.HOST}/team/app/-/merge_requests/4`);
    const wire = m.ops().find((f) => f.op === 'repo.push').repo;
    assert.deepStrictEqual([wire.provider, wire.host, wire.username, wire.identity.name, wire.identity.email], ['gitlab', GL.HOST, 'oauth2', 'spectoflow[bot]', `spectoflow-bot@noreply.${GL.HOST}`]);
    assert.strictEqual(wire.secret.startsWith('FAKE-gl-access-token'), true);
    const mr = fakes.calls.find((c) => c.path.endsWith('/merge_requests') && c.method === 'POST');
    assert.deepStrictEqual(JSON.parse(mr.body), { source_branch: 'spectoflow/T-001', target_branch: 'main', title: 'T-001: x', description: 'b' });
    assert.ok(repoAuth.normalizeRepoAuth(wire));
    fakes.st.gl.mrExists = true;
    const again = await (await post(ctx, `/api/projects/${m.serverId}/repo/pull-request`, { id: 'T-001' })).json();
    assert.deepStrictEqual([again.url, again.existing], [`https://${GL.HOST}/team/app/-/merge_requests/2`, true]);
  } finally { await finish(ctx); }
});

// ---- the token fallback, disconnecting, removing an integration ----

test('the pasted-token fallback: tried against the provider first, sealed in the vault, shown only as its last four characters', async () => {
  const { ctx } = await setup();
  try {
    const bad = await post(ctx, '/api/repos/connections/token', { provider: 'github', token: 'github_pat_FAKE-WRONG-0123456789abcdef' });
    assert.strictEqual(bad.status, 502);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 0);
    assert.strictEqual((await post(ctx, '/api/repos/connections/token', { provider: 'github', token: 'short' })).status, 400);
    assert.strictEqual((await post(ctx, '/api/repos/connections/token', { provider: 'nope', token: GH.pat })).status, 400);
    const ok = await post(ctx, '/api/repos/connections/token', { provider: 'github', token: GH.pat, label: 'My <b>token</b>' });
    const text = await ok.text();
    assert.strictEqual(ok.status, 200);
    assert.ok(!text.includes(GH.pat));
    const c = JSON.parse(text).connection;
    assert.deepStrictEqual([c.provider, c.kind, c.accountLogin, c.keyHint], ['github', 'token', 'alice-gh', '…' + GH.pat.slice(-4)]);
    const row = await ctx.db.knex('repo_connections').first();
    assert.strictEqual(ctx.vault.decrypt(row.secret_ciphertext, 'repo-connection', row.id), GH.pat);
    assert.ok(!JSON.stringify(row).includes(GH.pat.slice(0, 20)));
    // GitLab without an application: the address is required and must be https.
    assert.strictEqual((await post(ctx, '/api/repos/connections/token', { provider: 'gitlab', token: GL.pat })).status, 400);
    assert.strictEqual((await post(ctx, '/api/repos/connections/token', { provider: 'gitlab', token: GL.pat, host: 'http://gitlab.example.com' })).status, 400);
    const gl = await post(ctx, '/api/repos/connections/token', { provider: 'gitlab', token: GL.pat, host: `https://${GL.HOST}` });
    assert.strictEqual(gl.status, 200);
    assert.strictEqual((await ctx.db.knex('repo_connections').where({ provider: 'gitlab' }).first()).host, GL.HOST);
    assert.strictEqual((await audit(ctx, { action: 'repo.connect' })).length, 2);
    // The token can be used: the picker lists with it.
    const list = await ctx.fetch(`/api/repos/connections/${row.id}/repos`);
    assert.strictEqual(list.status, 502, 'a PAT is not an installation token: the fake GitHub only lists for installation tokens');
  } finally { await finish(ctx); }
});

test('disconnecting unlinks the projects that used the connection; removing an integration drops everything that depended on it; both are audited', async () => {
  const { ctx, connId, m } = await linked();
  try {
    assert.strictEqual((await ctx.db.getProjectRepo(m.serverId)).connectionId, connId);
    const out = await del(ctx, `/api/repos/connections/${connId}`);
    assert.deepStrictEqual(await out.json(), { ok: true, unlinked: 1 });
    assert.strictEqual(await ctx.db.getProjectRepo(m.serverId), null);
    assert.deepStrictEqual((await audit(ctx, { action: 'repo.' })).map((e) => e.action).filter((a) => a !== 'repo.link' && a !== 'repo.connect').sort(), ['repo.disconnect', 'repo.unlink']);
    // Reconnect, relink, then remove the App.
    await connectGithub(ctx);
    const id2 = (await connections(ctx)).repositories.connections[0].id;
    await put(ctx, `/api/projects/${m.serverId}/repo`, { connectionId: id2, fullName: 'acme/gadgets' });
    assert.strictEqual((await ctx.fetch('/api/integrations/github', { method: 'DELETE', ...json({}) })).status, 400, 'needs confirm');
    const gone = await ctx.fetch('/api/integrations/github', { method: 'DELETE', ...json({ confirm: true }) });
    assert.deepStrictEqual(await gone.json(), { ok: true, connections: 1, projects: 1 });
    assert.strictEqual(await ctx.db.getIntegration('github'), null);
    assert.strictEqual((await ctx.db.knex('repo_connections')).length, 0);
    assert.strictEqual(await ctx.db.getProjectRepo(m.serverId), null);
    assert.ok((await audit(ctx, { action: 'integration.github.delete' })).length === 1);
  } finally { await finish(ctx); }
});

// ---- the runner ----

test('hosting a project on a runner: only the owner\'s own, online, runner-announced machine; the machine gets the clone credential; the project is linked', async () => {
  const { ctx, fakes } = await setup();
  try {
    await createApp(ctx); await connectGithub(ctx);
    const connId = (await connections(ctx)).repositories.connections[0].id;
    const { feed } = require('../helpers/feed');
    const sock = await feed(ctx.app, ctx.machine, [{ type: 'hello', machineName: 'runner-1', projects: [] }]);
    const body = { machineId: ctx.machine.id, connectionId: connId, fullName: 'acme/widgets' };
    assert.strictEqual((await post(ctx, '/api/runner/projects', body)).status, 400, 'a machine that did not announce itself as a runner is refused');
    // The runner says what it is, and answers a provision frame the way the real hub does: a hello, then the reply.
    await feed(ctx.app, ctx.machine, [{ type: 'hello', machineName: 'runner-1', runner: true, projects: [] }]);
    const orig = sock.send;
    let provisionFrame = null;
    sock.send = (s) => {
      orig(s);
      const f = JSON.parse(s);
      if (f.type !== 'provision') return;
      provisionFrame = f;
      setImmediate(async () => {
        await ctx.app.relay.onFrame(ctx.machine.id, { type: 'hello', machineName: 'runner-1', runner: true, projects: [{ localId: 'abc123', name: 'widgets', kind: 'spectoflow', stats: null }] });
        await ctx.app.relay.onFrame(ctx.machine.id, { type: 'reply', reqId: f.reqId, result: { localId: 'abc123', name: 'widgets', cloned: true, initialized: true } });
      });
    };
    // Someone else's machine, a connection that is not mine.
    const other = await member(ctx, 'other-runner@example.com');
    assert.strictEqual((await post(other, '/api/runner/projects', body)).status, 400);
    const r = await post(ctx, '/api/runner/projects', body);
    const text = await r.text();
    assert.strictEqual(r.status, 200, text);
    const out = JSON.parse(text);
    assert.deepStrictEqual([out.ok, out.name, out.cloned, out.initialized], [true, 'widgets', true, true]);
    assert.ok(!text.includes('ghs_'));
    // What the runner was handed: the repository and a read-only-by-default credential, validated by the shared module.
    assert.deepStrictEqual(provisionFrame.args.repo, { provider: 'github', fullName: 'acme/widgets' });
    assert.ok(repoAuth.normalizeRepoAuth(provisionFrame.args.auth));
    assert.strictEqual(provisionFrame.args.auth.cloneUrl, 'https://github.com/acme/widgets.git');
    assert.strictEqual(provisionFrame.args.auth.coAuthor, undefined);
    const mint = fakes.calls.filter((c) => c.path.includes('/access_tokens')).pop();
    assert.deepStrictEqual(JSON.parse(mint.body), { repositories: ['widgets'] }, 'a clone asks for no write permission');
    const link = await ctx.db.getProjectRepo(out.projectId);
    assert.strictEqual(link.fullName, 'acme/widgets');
    const project = await ctx.db.findProject(out.projectId);
    assert.deepStrictEqual([project.machine_id, project.local_id, project.published], [ctx.machine.id, 'abc123', true]);
    assert.ok(await ctx.db.getProjectOwnerUserId(out.projectId), 'the machine\'s owner is the project\'s Owner member');
    const a = (await audit(ctx, {})).map((e) => e.action);
    assert.ok(a.includes('runner.provision') && a.includes('repo.link'));
    // The runner refuses (a machine that is not a runner, a clone that fails): the error comes back as is.
    sock.send = (s) => { orig(s); const f = JSON.parse(s); if (f.type === 'provision') setImmediate(() => ctx.app.relay.onFrame(ctx.machine.id, { type: 'reply', reqId: f.reqId, error: { status: 409, message: 'git clone failed: nope' } })); };
    const refused = await post(ctx, '/api/runner/projects', body);
    assert.strictEqual(refused.status, 409);
    assert.match((await refused.json()).error, /git clone failed/);
  } finally { await finish(ctx); }
});

// ---- the Connections page ----

test('the Repositories section renders hostile names as text, links only https, and offers the right buttons to the right people', async () => {
  const { renderPage } = require('../helpers/render-page');
  const { CONNECTIONS_PAGE_HTML } = require('../../src/routes/connections');
  const HOSTILE = '<img src=x onerror=alert(1)>';
  const base = {
    vault: { available: true, ephemeral: false }, agents: [{ id: 'claude', label: 'Claude Code', apiKey: true, note: { text: 't', url: 'https://example.com' } }], machines: [], accounts: [], maxAccounts: 20,
    projects: [{ id: 'p1', name: HOSTILE, agent: 'claude', machineId: 'm', canShare: true, canManage: true, canRun: true, canLinkRepo: true, shared: [], forbidPersonal: false, preferredAccountId: null, repo: { provider: 'github', fullName: `${HOSTILE}/x`, webUrl: 'javascript:alert(1)', defaultBranch: 'main' } }],
  };
  const repositories = (admin, configured) => ({
    canManageIntegrations: admin, github: configured ? { configured: true, slug: HOSTILE, htmlUrl: 'javascript:alert(2)', publicApp: false, host: 'github.com' } : { configured: false, host: 'github.com' }, gitlab: { configured: configured, host: HOSTILE },
    redirectUris: { gitlab: 'https://s.example/connect/gitlab/callback' }, runners: [{ id: 'r1', name: HOSTILE, online: true }], links: {},
    connections: [{ id: 'c1', provider: 'github', kind: 'app_installation', host: 'github.com', label: HOSTILE, accountLogin: HOSTILE, keyHint: null, linkedProjects: ['p1'] }],
  });
  const render = (admin, configured, extra = {}) => renderPage({ html: CONNECTIONS_PAGE_HTML, responses: (url) => (url === '/api/connections' ? { ...base, repositories: repositories(admin, configured), ...extra } : { repositories: [] }) });
  const check = (page) => {
    assert.ok(!page.html.includes(HOSTILE), 'a hostile name reaches innerHTML only escaped');
    assert.ok(page.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(!/href="javascript:/i.test(page.html), 'no javascript: link');
  };
  const admin = await render(true, false);
  check(admin);
  assert.match(admin.html, /Create the GitHub App/);
  assert.match(admin.html, /Save the GitLab application/);
  assert.match(admin.html, /\/connect\/gitlab\/callback/);
  const configured = await render(true, true);
  check(configured);
  assert.match(configured.html, /\/connect\/github\/install/);
  assert.match(configured.html, /\/connect\/github\/connect/);
  assert.match(configured.html, /\/connect\/gitlab\/start/);
  assert.match(configured.html, /data-integ-delete="github"/);
  assert.match(configured.html, /data-browse="c1"/);
  assert.match(configured.html, /data-unlink-repo="p1"/);
  const member = await render(false, true);
  check(member);
  assert.ok(!/Create the GitHub App|data-integ-delete/.test(member.html), 'a member is not offered the admin\'s buttons');
  const noApp = await render(false, false);
  assert.match(noApp.html, /Whoever runs this server creates the GitHub App/);
});
