'use strict';
/*
 * Repositories (D86) — the service behind the Connections screen's "Repositories" section and the relay's git flow. It owns the
 * three things that must not be scattered:
 *
 *   credentials   what opens a repository, minted at the moment of use: a GitHub App installation token (JWT → one-hour token,
 *                 narrowed to one repository), a GitLab OAuth access token (refreshed first when it is about to expire, the new
 *                 pair stored before anything else), or a pasted token. Returned to the caller, handed to one machine for one git
 *                 call, never stored and never logged.
 *   identity      commits are authored by the app (`<slug>[bot]`, with the bot account's real id in its noreply email so GitHub
 *                 shows the App); the member who asked is a `Co-authored-by:` trailer — with their email only when it is a
 *                 VERIFIED one (an unverified address would let anyone credit a commit to someone else), else a noreply address.
 *   flows         the manifest flow, the OAuth flows (state and PKCE, one-time, bound to the member), the pasted-token fallback.
 */
const crypto = require('crypto');
const repoAuth = require('../../lib/repo-auth');
const { createGithub } = require('./providers/github');
const { createGitlab } = require('./providers/gitlab');
const { ProviderError } = require('./providers/http');

const b64u = (b) => Buffer.from(b).toString('base64url');
function pkce() {
  const verifier = b64u(crypto.randomBytes(48)); // 64 characters of the unreserved set, within 43..128
  return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()) };
}
const hostOfOrigin = (origin) => new URL(origin).host;
const hostnameOf = (urlOrHost) => { try { return new URL(/^https?:/.test(urlOrHost) ? urlOrHost : `https://${urlOrHost}`).hostname; } catch { return 'spectoflow.invalid'; } };
// A GitLab host the instance admin typed: an https origin, no credentials, no path.
function normalizeGitlabOrigin(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
  return u.origin;
}

function createRepos({ db, vault, fetch, baseUrl: configuredBase, now = Date.now }) {
  const github = createGithub({ fetch, now });
  const gitlab = createGitlab({ fetch });
  const refreshing = new Map(); // connection id -> tail of its refresh chain
  let knownBase = configuredBase || null; // the instance's public origin (a flow that gets one remembers it, for GitLab's refresh)
  const remember = (b) => { if (b) knownBase = b; };
  const hostOfOrigin = (origin) => new URL(origin).host;
  const originOfHost = (host) => `https://${host}`;

  const need = () => { if (!vault.available) throw new ProviderError(503, 'This server has no vault key (SPECTOFLOW_VAULT_KEY), so it cannot keep repository credentials. Ask its operator.'); };

  // ---- integrations ----
  async function openIntegration(provider) {
    const pub = await db.getIntegration(provider);
    if (!pub) return null;
    const enc = await db.getIntegrationSecrets(provider);
    return {
      ...pub,
      clientSecret: vault.decrypt(enc.clientSecret, 'integration-client-secret', provider),
      privateKey: enc.privateKey ? vault.decrypt(enc.privateKey, 'integration-private-key', provider) : null,
    };
  }
  const redirect = (baseUrl, provider) => (provider === 'github' ? `${baseUrl}/connect/github/oauth` : `${baseUrl}/connect/gitlab/callback`);

  // GitHub App, step 1: what the admin's browser posts to GitHub. → { postUrl, manifest, state }
  async function startManifest({ userId, baseUrl, org, isPublic }) {
    need();
    const orgName = typeof org === 'string' && org.trim() ? org.trim() : null;
    if (orgName && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(orgName)) throw new ProviderError(400, 'That is not a valid GitHub organization name.');
    const state = await db.createOAuthState({ purpose: 'github-manifest', userId, data: { isPublic: !!isPublic } });
    const suffix = hostnameOf(baseUrl).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    const manifest = github.buildManifest({ baseUrl, name: `spectoflow-${suffix || 'server'}`, isPublic });
    return { postUrl: github.manifestPostUrl({ org: orgName, state }), manifest, state };
  }
  // Step 3: GitHub came back with a code. → the stored integration (public view).
  async function finishManifest({ userId, code, state }) {
    need();
    const st = await db.takeOAuthState(state, 'github-manifest', userId);
    if (!st) throw new ProviderError(400, 'This link is no longer valid: start again from the Connections page.');
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(code)) throw new ProviderError(400, 'GitHub sent no valid code.');
    const app = await github.convertManifest(code);
    const botUserId = await github.botUserId(app.slug).catch(() => null);
    return db.saveIntegration({
      provider: 'github', host: github.host, appId: app.appId, slug: app.slug, clientId: app.clientId, botUserId, htmlUrl: app.htmlUrl, publicApp: st.data.isPublic, createdBy: userId,
      clientSecretEnvelope: vault.encrypt(app.clientSecret, 'integration-client-secret', 'github'),
      privateKeyEnvelope: vault.encrypt(app.pem, 'integration-private-key', 'github'),
      webhookSecretEnvelope: app.webhookSecret ? vault.encrypt(app.webhookSecret, 'integration-webhook-secret', 'github') : null,
    });
  }
  // The GitLab application the admin pasted.
  async function saveGitlab({ userId, host, clientId, clientSecret }) {
    need();
    const origin = normalizeGitlabOrigin(host);
    if (!origin) throw new ProviderError(400, 'The GitLab address must be an https address like https://gitlab.com (no path).');
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_.-]{8,200}$/.test(clientId.trim())) throw new ProviderError(400, 'The application ID does not look right.');
    if (typeof clientSecret !== 'string' || !/^[\x21-\x7e]{8,300}$/.test(clientSecret.trim())) throw new ProviderError(400, 'The application secret does not look right.');
    return db.saveIntegration({ provider: 'gitlab', host: hostOfOrigin(origin), clientId: clientId.trim(), createdBy: userId, clientSecretEnvelope: vault.encrypt(clientSecret.trim(), 'integration-client-secret', 'gitlab') });
  }

  // ---- OAuth flows (state + PKCE) ----
  // → the URL to send the member to.
  async function startOAuth({ provider, userId, baseUrl, installationId }) {
    const integ = await db.getIntegration(provider);
    if (!integ) throw new ProviderError(409, `${provider === 'github' ? 'GitHub' : 'GitLab'} is not set up on this server yet.`);
    const { verifier, challenge } = pkce();
    const state = await db.createOAuthState({ purpose: `${provider}-oauth`, userId, verifier, data: installationId ? { installationId: String(installationId) } : {} });
    if (provider === 'github') return github.authorizeUrl({ clientId: integ.clientId, redirectUri: redirect(baseUrl, 'github'), state, challenge });
    remember(baseUrl);
    return gitlab.authorizeUrl({ origin: originOfHost(integ.host), clientId: integ.clientId, redirectUri: redirect(baseUrl, 'gitlab'), state, challenge });
  }
  // GitHub: the member's sign-in proves which installations they may use. Each is recorded as a connection of theirs; the user
  // token is dropped. → [connection]. With `installationId` (the setup redirect) only that one, and only if GitHub lists it.
  async function finishGithubOAuth({ userId, baseUrl, code, state }) {
    need();
    const st = await db.takeOAuthState(state, 'github-oauth', userId);
    if (!st) throw new ProviderError(400, 'This link is no longer valid: start again from the Connections page.');
    const integ = await openIntegration('github');
    if (!integ) throw new ProviderError(409, 'GitHub is not set up on this server.');
    const userToken = await github.exchangeCode({ clientId: integ.clientId, clientSecret: integ.clientSecret, code, redirectUri: redirect(baseUrl, 'github'), verifier: st.verifier });
    let installs = await github.userInstallations(userToken);
    if (st.data.installationId) {
      installs = installs.filter((i) => i.id === st.data.installationId);
      if (!installs.length) throw new ProviderError(403, 'GitHub does not list that installation among the ones you can use, so it was not connected.');
    }
    if (!installs.length) throw new ProviderError(404, `You have no installation of the App yet: install it on your account or organization first.`);
    const out = [];
    for (const i of installs) {
      let conn = await db.findConnectionByExternal(userId, 'github', 'app_installation', i.id);
      if (conn) await db.updateConnection(conn.id, { label: `${i.login} (GitHub)`, accountLogin: i.login });
      else conn = await db.createConnection({ id: db.newConnectionId(), ownerUserId: userId, provider: 'github', kind: 'app_installation', host: github.host, label: `${i.login} (GitHub)`, accountLogin: i.login, accountType: i.type, externalId: i.id });
      out.push(conn);
    }
    return out;
  }
  async function finishGitlabOAuth({ userId, baseUrl, code, state }) {
    need();
    const st = await db.takeOAuthState(state, 'gitlab-oauth', userId);
    if (!st) throw new ProviderError(400, 'This link is no longer valid: start again from the Connections page.');
    const integ = await openIntegration('gitlab');
    if (!integ) throw new ProviderError(409, 'GitLab is not set up on this server.');
    remember(baseUrl);
    const origin = originOfHost(integ.host);
    const tokens = await gitlab.exchangeCode({ origin, clientId: integ.clientId, clientSecret: integ.clientSecret, code, redirectUri: redirect(baseUrl, 'gitlab'), verifier: st.verifier });
    const me = await gitlab.currentUser(origin, tokens.accessToken);
    if ((await db.countConnectionsForOwner(userId)) >= db.MAX_CONNECTIONS_PER_USER && !(await db.findConnectionByExternal(userId, 'gitlab', 'oauth', me.id))) throw new ProviderError(400, `You can keep up to ${db.MAX_CONNECTIONS_PER_USER} connections.`);
    let conn = await db.findConnectionByExternal(userId, 'gitlab', 'oauth', me.id);
    const sealed = (id) => vault.encrypt(JSON.stringify({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }), 'repo-connection', id);
    if (conn) await db.updateConnection(conn.id, { secretEnvelope: sealed(conn.id), tokenExpiresAt: tokens.expiresAt });
    else {
      const id = db.newConnectionId();
      conn = await db.createConnection({ id, ownerUserId: userId, provider: 'gitlab', kind: 'oauth', host: integ.host, label: `@${me.username} (GitLab)`, accountLogin: me.username, externalId: me.id, secretEnvelope: sealed(id), tokenExpiresAt: tokens.expiresAt });
    }
    return conn;
  }

  // The pasted-token fallback: a fine-grained personal access token (GitHub) or a personal / project access token (GitLab).
  // It is tried against the provider before it is kept, so a typo is caught now.
  async function addToken({ userId, provider, token, label, host }) {
    need();
    if (provider !== 'github' && provider !== 'gitlab') throw new ProviderError(400, 'Choose GitHub or GitLab.');
    if (typeof token !== 'string' || !/^[\x21-\x7e]{8,512}$/.test(token)) throw new ProviderError(400, 'That does not look like an access token.');
    if ((await db.countConnectionsForOwner(userId)) >= db.MAX_CONNECTIONS_PER_USER) throw new ProviderError(400, `You can keep up to ${db.MAX_CONNECTIONS_PER_USER} connections.`);
    let origin, who;
    if (provider === 'github') { who = await github.getUser(token); who = { id: who.id, login: who.login }; }
    else {
      const integ = await db.getIntegration('gitlab');
      origin = integ ? originOfHost(integ.host) : normalizeGitlabOrigin(host);
      if (!origin) throw new ProviderError(400, 'Give the GitLab address (https://gitlab.com, or your own).');
      const me = await gitlab.currentUser(origin, token);
      who = { id: me.id, login: me.username };
    }
    const id = db.newConnectionId();
    const name = oneLineLabel(label) || `${who.login} (${provider === 'github' ? 'GitHub' : 'GitLab'} token)`;
    return db.createConnection({
      id, ownerUserId: userId, provider, kind: 'token', host: provider === 'github' ? github.host : hostOfOrigin(origin), label: name, accountLogin: who.login, externalId: who.id,
      secretEnvelope: vault.encrypt(token, 'repo-connection', id), keyHint: '…' + token.slice(-4),
    });
  }

  // ---- credentials, minted at the moment of use ----
  async function gitlabAccessToken(conn) {
    const run = async () => {
      const integ = await openIntegration('gitlab');
      if (!integ) throw new ProviderError(409, 'GitLab is not set up on this server any more.');
      const origin = originOfHost(integ.host);
      const secret = JSON.parse(vault.decrypt(await db.getConnectionSecret(conn.id), 'repo-connection', conn.id));
      const fresh = await db.findConnection(conn.id);
      const exp = fresh && fresh.tokenExpiresAt ? new Date(fresh.tokenExpiresAt).getTime() : null;
      if (!exp || exp - now() > 120000) return secret.accessToken;
      if (!secret.refreshToken) throw new ProviderError(401, 'The GitLab connection expired: connect again.');
      let t;
      try { t = await gitlab.refresh({ origin, clientId: integ.clientId, clientSecret: integ.clientSecret, refreshToken: secret.refreshToken, redirectUri: redirect(knownBase || '', 'gitlab') }); }
      catch (e) { throw new ProviderError(401, 'The GitLab connection expired: connect again.'); }
      // The new pair is stored before it is used: the old refresh token is dead the moment GitLab answered.
      await db.updateConnection(conn.id, { secretEnvelope: vault.encrypt(JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken || secret.refreshToken }), 'repo-connection', conn.id), tokenExpiresAt: t.expiresAt });
      return t.accessToken;
    };
    const prev = refreshing.get(conn.id) || Promise.resolve();
    const next = prev.catch(() => {}).then(run);
    refreshing.set(conn.id, next);
    next.catch(() => {}).then(() => { if (refreshing.get(conn.id) === next) refreshing.delete(conn.id); });
    return next;
  }

  // → { username, secret, expiresAt, via } — what to authenticate git / the API with. `repoName` narrows a GitHub installation
  // token to that one repository; `write` asks for contents + pull requests write (otherwise: what the App holds, to list and clone).
  async function credential(conn, { repoName, write } = {}) {
    if (conn.kind === 'app_installation') {
      const integ = await openIntegration('github');
      if (!integ || !integ.privateKey) throw new ProviderError(409, 'The GitHub App is not set up on this server any more.');
      const jwt = github.appJwt({ clientId: integ.clientId, pem: integ.privateKey });
      const t = await github.installationToken({ jwt, installationId: conn.externalId, repositories: repoName ? [repoName] : undefined, write });
      return { username: 'x-access-token', secret: t.token, expiresAt: t.expiresAt, via: 'installation' };
    }
    if (conn.kind === 'oauth') return { username: 'oauth2', secret: await gitlabAccessToken(conn), expiresAt: null, via: 'oauth' };
    const secret = vault.decrypt(await db.getConnectionSecret(conn.id), 'repo-connection', conn.id);
    return { username: conn.provider === 'github' ? 'x-access-token' : 'oauth2', secret, expiresAt: null, via: 'token' };
  }
  const originOf = (conn) => originOfHost(conn.host);

  async function listRepos(conn, { q, page = 1 } = {}) {
    const cred = await credential(conn);
    await db.touchConnectionUsed(conn.id);
    if (conn.provider === 'github') {
      const r = await github.installationRepos(cred.secret, { page });
      let list = r.repositories;
      if (q) list = list.filter((x) => x.fullName.toLowerCase().includes(String(q).toLowerCase()));
      return { repositories: list, total: r.total, nextPage: r.repositories.length === 100 ? page + 1 : null };
    }
    return gitlab.listProjects(originOf(conn), cred.secret, { search: q, page });
  }
  // Is `fullName` reachable with this connection? → the repository (id, clone URL, default branch…).
  async function resolveRepo(conn, fullName) {
    const parts = typeof fullName === 'string' ? fullName.split('/') : [];
    if (parts.length < 2 || parts.length > 8 || !parts.every((p) => /^[A-Za-z0-9._-]{1,100}$/.test(p) && p !== '.' && p !== '..')) throw new ProviderError(400, 'Give the repository as owner/name.');
    const cred = await credential(conn, { repoName: conn.provider === 'github' ? fullName.split('/')[1] : undefined });
    if (conn.provider === 'github') return github.getRepo(cred.secret, fullName);
    return gitlab.getProject(originOf(conn), cred.secret, fullName);
  }

  // ---- identity ----
  async function botIdentity(conn) {
    if (conn.provider === 'github' && conn.kind === 'app_installation') {
      const integ = await db.getIntegration('github');
      if (integ && integ.slug) {
        let id = integ.botUserId;
        if (!id) { id = await github.botUserId(integ.slug).catch(() => null); if (id) await db.setBotUserId('github', id); }
        return { name: `${integ.slug}[bot]`, email: `${id ? id + '+' : ''}${integ.slug}[bot]@users.noreply.github.com` };
      }
    }
    return { name: 'spectoflow[bot]', email: `spectoflow-bot@noreply.${hostnameOf(conn.host)}` };
  }
  // The member as co-author: a verified email, or a noreply address that names no one's real mailbox.
  function coAuthorFor(user, baseUrl) {
    const local = String(user.email || '').split('@')[0];
    const name = repoAuth.oneLine(local) || 'member';
    const email = user.email_verified_at ? user.email : `${user.id}@users.noreply.${hostnameOf(baseUrl || 'https://spectoflow.invalid')}`;
    return { name, email };
  }

  // The whole wire credential for a machine: what lib/repo-auth.js on the other side validates.
  async function authFor(conn, repo, { user, baseUrl, write }) {
    const cred = await credential(conn, { repoName: conn.provider === 'github' ? repo.fullName.split('/')[1] : undefined, write });
    await db.touchConnectionUsed(conn.id);
    const url = new URL(repo.cloneUrl);
    return {
      provider: conn.provider, host: url.host, cloneUrl: repo.cloneUrl, defaultBranch: repo.defaultBranch || null, username: cred.username, secret: cred.secret,
      identity: await botIdentity(conn), ...(user ? { coAuthor: coAuthorFor(user, baseUrl) } : {}),
    };
  }

  // Opens the pull request / merge request for a pushed branch. → { url, number, existing }
  async function openPullRequest(conn, link, { title, body, branch, auth }) {
    const secret = auth ? auth.secret : (await credential(conn, { repoName: conn.provider === 'github' ? link.fullName.split('/')[1] : undefined, write: true })).secret;
    if (conn.provider === 'github') return github.createPullRequest(secret, link.fullName, { title, head: branch, base: link.defaultBranch || 'main', body });
    return gitlab.createMergeRequest(originOf(conn), secret, link.repoId || link.fullName, { title, source: branch, target: link.defaultBranch || 'main', description: body });
  }

  return { github, gitlab, openIntegration, startManifest, finishManifest, saveGitlab, startOAuth, finishGithubOAuth, finishGitlabOAuth, addToken, credential, listRepos, resolveRepo, botIdentity, coAuthorFor, authFor, openPullRequest, normalizeGitlabOrigin };
}

const oneLineLabel = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '');

module.exports = { createRepos, pkce, normalizeGitlabOrigin };
