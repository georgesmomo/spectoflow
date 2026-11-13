'use strict';
/*
 * GitLab (D86) — gitlab.com or a self-managed instance. The instance admin pastes the id and secret of an OAuth application they
 * created in GitLab (Admin > Applications, or the group's / their own Applications page); redirect URI
 * `<BASE_URL>/connect/gitlab/callback`, scope `api` (merge requests are created through the API; `write_repository` alone would
 * push but could not open one). Members then "Connect": the authorization code flow with PKCE and `state`.
 *
 *   authorize   GET  <host>/oauth/authorize  client_id, redirect_uri, response_type=code, state, scope, code_challenge(S256)
 *   token       POST <host>/oauth/token      grant_type=authorization_code · client_id, client_secret, code, redirect_uri, code_verifier
 *   refresh     POST <host>/oauth/token      grant_type=refresh_token · refresh_token, client_id, client_secret, redirect_uri
 *               — an access token lasts about two hours and each refresh REPLACES the refresh token (the old one stops working),
 *               so the new pair is stored before anything else happens (repos.js serialises refreshes per connection).
 *   API         Authorization: Bearer <token> (an OAuth token, or a personal / project access token) on <host>/api/v4/…
 *   git         https://oauth2:<token>@<host>/<path>.git — the machine sends it as a header instead (lib/repo-auth.js).
 *
 * Checked against docs.gitlab.com (OAuth 2.0 identity provider API; "Configure GitLab as an OAuth 2.0 authentication identity provider").
 */
const { call, providerMessage, ProviderError } = require('./http');

const SCOPE = 'api';

// `host` is an https origin like https://gitlab.com (the instance's own configuration — never a request's input).
function createGitlab({ fetch: fetchImpl = globalThis.fetch } = {}) {
  const hostOf = (origin) => new URL(origin).host;
  const fail = (r, fallback) => { throw new ProviderError(r.status === 401 || r.status === 403 || r.status === 404 ? r.status : 502, providerMessage(r, fallback), { provider: 'gitlab' }); };
  const api = (origin, path, opts) => call(fetchImpl, `${origin}/api/v4${path}`, opts);

  function authorizeUrl({ origin, clientId, redirectUri, state, challenge }) {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', state, scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256' });
    return `${origin}/oauth/authorize?${q}`;
  }
  const grant = (r) => {
    if (!r.ok || !r.json || !r.json.access_token) throw new ProviderError(r.status === 400 || r.status === 401 ? 400 : 502, providerMessage(r, 'GitLab did not accept this grant.'), { provider: 'gitlab' });
    const j = r.json;
    const created = Number(j.created_at) || Math.floor(Date.now() / 1000);
    return { accessToken: j.access_token, refreshToken: j.refresh_token || null, expiresAt: j.expires_in ? (created + Number(j.expires_in)) * 1000 : null };
  };
  async function exchangeCode({ origin, clientId, clientSecret, code, redirectUri, verifier }) {
    return grant(await call(fetchImpl, `${origin}/oauth/token`, { method: 'POST', form: { client_id: clientId, client_secret: clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier } }));
  }
  async function refresh({ origin, clientId, clientSecret, refreshToken, redirectUri }) {
    return grant(await call(fetchImpl, `${origin}/oauth/token`, { method: 'POST', form: { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token', redirect_uri: redirectUri } }));
  }

  async function currentUser(origin, token) {
    const r = await api(origin, '/user', { bearer: token });
    if (!r.ok || !r.json || !r.json.username) fail(r, 'GitLab did not accept this token.');
    return { id: String(r.json.id), username: r.json.username, name: r.json.name || null };
  }
  const projectOf = (origin) => (j) => ({ id: String(j.id), fullName: j.path_with_namespace, private: j.visibility ? j.visibility !== 'public' : true, defaultBranch: j.default_branch || 'main', cloneUrl: j.http_url_to_repo, webUrl: j.web_url, host: hostOf(origin) });
  // The projects the member can push to (Developer access or more), most recently active first.
  async function listProjects(origin, token, { search, page = 1 } = {}) {
    const q = new URLSearchParams({ membership: 'true', min_access_level: '30', simple: 'true', order_by: 'last_activity_at', per_page: '100', page: String(page) });
    if (search) q.set('search', search);
    const r = await api(origin, `/projects?${q}`, { bearer: token });
    if (!r.ok || !Array.isArray(r.json)) fail(r, 'Could not list your GitLab projects.');
    return { repositories: r.json.map(projectOf(origin)), nextPage: Number(r.headers && r.headers.get && r.headers.get('x-next-page')) || null };
  }
  async function getProject(origin, token, fullName) {
    const r = await api(origin, `/projects/${encodeURIComponent(fullName)}`, { bearer: token });
    if (!r.ok || !r.json) fail(r, 'That project is not reachable with this connection.');
    return projectOf(origin)(r.json);
  }
  // A merge request. An open one for the same source branch is returned instead of an error.
  async function createMergeRequest(origin, token, projectId, { title, source, target, description }) {
    const base = `/projects/${encodeURIComponent(projectId)}/merge_requests`;
    const r = await api(origin, base, { method: 'POST', bearer: token, json: { source_branch: source, target_branch: target, title, description } });
    if (r.status === 201 && r.json) return { url: r.json.web_url, number: r.json.iid, existing: false };
    if (r.status === 409) {
      const found = await api(origin, `${base}?source_branch=${encodeURIComponent(source)}&state=opened`, { bearer: token });
      if (found.ok && Array.isArray(found.json) && found.json[0]) return { url: found.json[0].web_url, number: found.json[0].iid, existing: true };
    }
    fail(r, 'GitLab did not open the merge request.');
  }

  return { SCOPE, hostOf, authorizeUrl, exchangeCode, refresh, currentUser, listProjects, getProject, createMergeRequest };
}

module.exports = { createGitlab, SCOPE };
