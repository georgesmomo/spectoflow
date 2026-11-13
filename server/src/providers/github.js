'use strict';
/*
 * GitHub (D86). One GitHub App per spectoflow instance, created through the App manifest flow:
 *
 *   1. POST the manifest (a form field named `manifest`, plus `state`) to github.com/settings/apps/new — or
 *      github.com/organizations/<org>/settings/apps/new. The registrant confirms on GitHub.
 *   2. GitHub redirects to the manifest's `redirect_url` with `?code=…&state=…` (valid one hour).
 *   3. POST /app-manifests/{code}/conversions (no authentication) → id, slug, client_id, client_secret, webhook_secret, pem.
 *
 * Then, per member and organization: the App is installed (github.com/apps/<slug>/installations/new), GitHub redirects to the
 * manifest's `setup_url` with an `installation_id` that must NOT be trusted (anyone can type one) — so the member is sent through
 * the App's OAuth web flow (PKCE + state) and `GET /user/installations` with the resulting user token must list that installation.
 * That user token is used for that one call and thrown away.
 *
 * An installation access token is minted on demand: a JWT signed RS256 with the App's private key (iat 60 s in the past, exp under
 * 10 minutes, iss = the client id) → POST /app/installations/{id}/access_tokens (valid one hour, narrowed to one repository and
 * to contents + pull requests). It is handed to the machine for one git operation and never stored.
 *
 * Endpoints, fields and rules checked against docs.github.com (registering a GitHub App from a manifest; REST: apps, installations,
 * pulls; generating a JWT; generating a user access token).
 */
const crypto = require('crypto');
const { call, providerMessage, ProviderError } = require('./http');

const b64u = (b) => Buffer.from(b).toString('base64url');
const PERMISSIONS_WRITE = { contents: 'write', pull_requests: 'write' };

function createGithub({ fetch: fetchImpl = globalThis.fetch, now = Date.now, web = process.env.SPECTOFLOW_GITHUB_WEB_URL || 'https://github.com', api = process.env.SPECTOFLOW_GITHUB_API_URL || 'https://api.github.com' } = {}) {
  const host = new URL(web).host;
  const fail = (r, fallback) => { throw new ProviderError(r.status === 401 || r.status === 403 || r.status === 404 ? r.status : 502, providerMessage(r, fallback), { provider: 'github' }); };
  const gh = (path, opts) => call(fetchImpl, api + path, { ...opts, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...((opts && opts.headers) || {}) } });

  // The manifest the admin's browser posts to GitHub. Every URL is built from the instance's BASE_URL.
  function buildManifest({ baseUrl, name, isPublic }) {
    const base = baseUrl.replace(/\/+$/, '');
    return {
      name: String(name).slice(0, 34),
      url: base,
      redirect_url: `${base}/connect/github/manifest`,
      callback_urls: [`${base}/connect/github/oauth`],
      setup_url: `${base}/connect/github/installed`,
      setup_on_update: true,
      public: !!isPublic,
      default_permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' },
      default_events: [],
      description: 'Lets the spectoflow team server clone repositories, push task branches and open pull requests.',
      hook_attributes: { url: `${base}/connect/github/webhook`, active: false },
    };
  }
  // Where the manifest is posted: the member's own account, or an organization they name.
  const manifestPostUrl = ({ org, state }) => `${web}${org ? `/organizations/${encodeURIComponent(org)}/settings/apps/new` : '/settings/apps/new'}?state=${encodeURIComponent(state)}`;

  async function convertManifest(code) {
    const r = await gh(`/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST' });
    if (r.status !== 201 || !r.json || !r.json.pem || !r.json.client_id || !r.json.client_secret) fail(r, 'GitHub did not return the App (the code may have expired: it is valid for one hour).');
    const j = r.json;
    return { appId: String(j.id), slug: j.slug, clientId: j.client_id, clientSecret: j.client_secret, webhookSecret: j.webhook_secret || null, pem: j.pem, htmlUrl: j.html_url || null, name: j.name || null };
  }

  // The App's JWT (RS256), the credential of the endpoints that act as the App itself.
  function appJwt({ clientId, pem }) {
    const iat = Math.floor(now() / 1000) - 60;
    const payload = { iat, exp: iat + 9 * 60 + 60, iss: clientId }; // 9 minutes from now: under the 10-minute limit
    const input = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}`;
    return `${input}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(input), pem))}`;
  }
  // → { token, expiresAt }. `repositories` narrows the token to those repository names; `write` asks for contents + pull requests
  // write, otherwise the token keeps only what the App has (it is used to list and to clone).
  async function installationToken({ jwt, installationId, repositories, write }) {
    const body = {};
    if (repositories && repositories.length) body.repositories = repositories;
    if (write) body.permissions = PERMISSIONS_WRITE;
    const r = await gh(`/app/installations/${encodeURIComponent(installationId)}/access_tokens`, { method: 'POST', bearer: jwt, json: body });
    if (r.status !== 201 || !r.json || !r.json.token) fail(r, 'GitHub refused to give an access token for this installation (was the App uninstalled?).');
    return { token: r.json.token, expiresAt: r.json.expires_at || null };
  }

  // ---- the member verifies an installation through the App's OAuth web flow ----
  function authorizeUrl({ clientId, redirectUri, state, challenge }) {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256' });
    return `${web}/login/oauth/authorize?${q}`;
  }
  async function exchangeCode({ clientId, clientSecret, code, redirectUri, verifier }) {
    const r = await call(fetchImpl, `${web}/login/oauth/access_token`, { method: 'POST', form: { client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier } });
    if (!r.ok || !r.json || !r.json.access_token) throw new ProviderError(400, providerMessage(r, 'GitHub did not accept the sign-in code.'), { provider: 'github' });
    return r.json.access_token;
  }
  // The installations of this App the user's token can reach → [{ id, login, type }].
  async function userInstallations(userToken) {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const r = await gh(`/user/installations?per_page=100&page=${page}`, { bearer: userToken });
      if (!r.ok || !r.json) fail(r, 'Could not list your installations.');
      const list = Array.isArray(r.json.installations) ? r.json.installations : [];
      for (const i of list) out.push({ id: String(i.id), login: i.account && i.account.login, type: i.account && i.account.type });
      if (list.length < 100) break;
    }
    return out;
  }
  async function getUser(token) {
    const r = await gh('/user', { bearer: token });
    if (!r.ok || !r.json || !r.json.login) fail(r, 'GitHub did not accept this token.');
    return { id: String(r.json.id), login: r.json.login, name: r.json.name || null };
  }
  // The numeric id of the App's bot account — the number in its commit email (`<id>+<slug>[bot]@users.noreply.github.com`).
  async function botUserId(slug) {
    const r = await gh(`/users/${encodeURIComponent(`${slug}[bot]`)}`);
    return r.ok && r.json && r.json.id ? String(r.json.id) : null;
  }

  const repoOf = (j) => ({ id: String(j.id), fullName: j.full_name, private: !!j.private, defaultBranch: j.default_branch || 'main', cloneUrl: j.clone_url, webUrl: j.html_url, host });
  async function installationRepos(token, { page = 1 } = {}) {
    const r = await gh(`/installation/repositories?per_page=100&page=${page}`, { bearer: token });
    if (!r.ok || !r.json) fail(r, 'Could not list the repositories of this installation.');
    return { total: r.json.total_count || 0, repositories: (r.json.repositories || []).map(repoOf) };
  }
  async function getRepo(token, fullName) {
    const r = await gh(`/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`, { bearer: token });
    if (!r.ok || !r.json) fail(r, 'That repository is not reachable with this connection.');
    return repoOf(r.json);
  }
  // Pull requests. An existing one for the same branch is returned instead of an error (a second push after feedback).
  async function createPullRequest(token, fullName, { title, head, base, body }) {
    const path = `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}/pulls`;
    const r = await gh(path, { method: 'POST', bearer: token, json: { title, head, base, body } });
    if (r.status === 201 && r.json) return { url: r.json.html_url, number: r.json.number, existing: false };
    if (r.status === 422) {
      const owner = fullName.split('/')[0];
      const found = await gh(`${path}?head=${encodeURIComponent(`${owner}:${head}`)}&state=open`, { bearer: token });
      if (found.ok && Array.isArray(found.json) && found.json[0]) return { url: found.json[0].html_url, number: found.json[0].number, existing: true };
    }
    fail(r, 'GitHub did not open the pull request.');
  }

  return { host, web, api, buildManifest, manifestPostUrl, convertManifest, appJwt, installationToken, authorizeUrl, exchangeCode, userInstallations, getUser, botUserId, installationRepos, getRepo, createPullRequest };
}

module.exports = { createGithub, PERMISSIONS_WRITE };
