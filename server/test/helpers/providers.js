'use strict';
/*
 * A scripted GitHub and GitLab, as a `fetch` the server is built with (buildApp({ fetch })). It answers the endpoints the server
 * really calls — checked against the providers' documentation — and refuses what a real one would refuse (a JWT that does not
 * verify against the App's key, a refresh token used twice, an installation the user cannot reach), so the tests exercise the
 * server's side of every exchange. It is NOT a real GitHub or GitLab: nothing here proves those services accept these calls.
 */
const crypto = require('crypto');

const GH = {
  API: 'https://api.github.com', WEB: 'https://github.com',
  clientSecret: 'FAKE-github-client-secret-0123456789abcdef', webhookSecret: 'FAKE-github-webhook-secret-fedcba9876543210',
  userToken: 'ghu_FAKEuserTokenFAKEuserTokenFAKE0123456789', installToken: 'ghs_FAKEinstallTokenFAKEinstallToken0123456789', pat: 'github_pat_FAKE0123456789abcdefghijklmnop',
};
const GL = { HOST: 'gitlab.example.com', clientId: 'gl-app-id-0123456789abcdef', clientSecret: 'gloas-FAKE-gitlab-app-secret-0123456789', access1: 'FAKE-gl-access-token-1-0123456789', refresh1: 'FAKE-gl-refresh-token-1-0123456789', pat: 'glpat-FAKE0123456789abcdefgh' };

function fakeProviders({ now = () => Date.now() } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const calls = [];
  const st = {
    publicKey, privateKey, installationIds: ['42'], accountLogin: 'acme', accountType: 'Organization', installTokens: 0, jwtOk: [], prExists: false, prFails: false,
    repos: [
      { id: 1001, name: 'widgets', full_name: 'acme/widgets', private: true, default_branch: 'main', clone_url: 'https://github.com/acme/widgets.git', html_url: 'https://github.com/acme/widgets', owner: { login: 'acme' } },
      { id: 1002, name: 'gadgets', full_name: 'acme/gadgets', private: false, default_branch: 'develop', clone_url: 'https://github.com/acme/gadgets.git', html_url: 'https://github.com/acme/gadgets', owner: { login: 'acme' } },
    ],
    gl: { access: GL.access1, refresh: GL.refresh1, generation: 1, refreshes: 0, refreshDelayMs: 0, mrExists: false, validAccess: new Set([GL.access1]),
      projects: [{ id: 77, path_with_namespace: 'team/app', visibility: 'private', default_branch: 'main', http_url_to_repo: `https://${GL.HOST}/team/app.git`, web_url: `https://${GL.HOST}/team/app` }] },
  };
  const json = (status, body, headers = {}) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const bearer = (opts) => String((opts.headers || {}).Authorization || '').replace(/^Bearer /, '');
  const formOf = (opts) => Object.fromEntries(new URLSearchParams(opts.body || ''));
  const jsonOf = (opts) => { try { return JSON.parse(opts.body || '{}'); } catch { return {}; } };

  function verifyJwt(token) {
    const [h, p, s] = token.split('.');
    if (!s) return null;
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url'));
    if (!ok) return null;
    return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
  }

  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ method, url, host: u.host, path: u.pathname + u.search, headers: opts.headers || {}, body: opts.body });
    const path = u.pathname;

    // ---- GitHub ----
    if (u.host === 'api.github.com') {
      let m;
      if ((m = path.match(/^\/app-manifests\/([^/]+)\/conversions$/)) && method === 'POST') {
        if (m[1] !== 'goodcode123') return json(404, { message: 'Not Found' });
        return json(201, { id: 123, slug: 'spectoflow-test', node_id: 'A_x', client_id: 'Iv1.0123456789abcdef', client_secret: GH.clientSecret, webhook_secret: GH.webhookSecret, pem: privateKey, html_url: 'https://github.com/apps/spectoflow-test', name: 'spectoflow-test' });
      }
      if (path === `/users/${encodeURIComponent('spectoflow-test[bot]')}`) return json(200, { id: 777, login: 'spectoflow-test[bot]' });
      if (path === '/user/installations') {
        if (bearer(opts) !== GH.userToken) return json(401, { message: 'Bad credentials' });
        return json(200, { total_count: st.installationIds.length, installations: st.installationIds.map((id) => ({ id: Number(id), account: { login: st.accountLogin, type: st.accountType } })) });
      }
      if ((m = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/)) && method === 'POST') {
        const jwt = verifyJwt(bearer(opts));
        st.jwtOk.push(!!jwt);
        if (!jwt) return json(401, { message: 'A JSON web token could not be decoded' });
        if (!st.installationIds.includes(m[1])) return json(404, { message: 'Not Found' });
        st.installTokens++;
        return json(201, { token: `${GH.installToken}${st.installTokens}`, expires_at: new Date(now() + 3600e3).toISOString(), repository_selection: 'selected' });
      }
      if (path === '/installation/repositories') {
        if (!bearer(opts).startsWith('ghs_')) return json(401, { message: 'Bad credentials' });
        return json(200, { total_count: st.repos.length, repository_selection: 'selected', repositories: st.repos });
      }
      if ((m = path.match(/^\/repos\/([^/]+)\/([^/]+)$/))) {
        const r = st.repos.find((x) => x.full_name === `${m[1]}/${m[2]}`);
        return r ? json(200, r) : json(404, { message: 'Not Found' });
      }
      if ((m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls$/))) {
        if (method === 'POST') {
          if (st.prFails) return json(422, { message: 'Validation Failed: No commits between main and the branch' });
          if (st.prExists) return json(422, { message: 'A pull request already exists' });
          return json(201, { html_url: `https://github.com/${m[1]}/${m[2]}/pull/7`, number: 7 });
        }
        return json(200, st.prExists ? [{ html_url: `https://github.com/${m[1]}/${m[2]}/pull/3`, number: 3 }] : []);
      }
      if (path === '/user') {
        if (bearer(opts) === GH.pat) return json(200, { id: 5150, login: 'alice-gh' });
        return json(401, { message: 'Bad credentials' });
      }
    }
    if (u.host === 'github.com' && path === '/login/oauth/access_token') {
      const f = formOf(opts);
      st.lastOAuth = f;
      if (f.code !== 'ghcode' || f.client_secret !== GH.clientSecret || !f.code_verifier) return json(200, { error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.' });
      return json(200, { access_token: GH.userToken, token_type: 'bearer', scope: '' });
    }

    // ---- GitLab ----
    if (u.host === GL.HOST) {
      const g = st.gl;
      if (path === '/oauth/token' && method === 'POST') {
        const f = formOf(opts);
        st.lastGitlabToken = f;
        const issue = () => {
          g.generation++;
          g.access = `FAKE-gl-access-token-${g.generation}-0123456789`; g.refresh = `FAKE-gl-refresh-token-${g.generation}-0123456789`; g.validAccess.add(g.access);
          return json(200, { access_token: g.access, token_type: 'Bearer', expires_in: 7200, refresh_token: g.refresh, created_at: Math.floor(now() / 1000) });
        };
        if (f.client_secret !== GL.clientSecret) return json(401, { error: 'invalid_client' });
        if (f.grant_type === 'authorization_code') {
          if (f.code !== 'glcode' || !f.code_verifier) return json(400, { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' });
          g.generation = 0; return issue();
        }
        if (f.grant_type === 'refresh_token') {
          if (f.refresh_token !== g.refresh) return json(400, { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid.' });
          g.refreshes++;
          if (g.refreshDelayMs) await new Promise((r) => setTimeout(r, g.refreshDelayMs));
          return issue();
        }
        return json(400, { error: 'unsupported_grant_type' });
      }
      if (path.startsWith('/api/v4/')) {
        const t = bearer(opts);
        if (!g.validAccess.has(t) && t !== GL.pat) return json(401, { message: '401 Unauthorized' });
        if (path === '/api/v4/user') return json(200, { id: 9, username: t === GL.pat ? 'alice-glpat' : 'alice', name: 'Alice' });
        if (path === '/api/v4/projects' && method === 'GET') return json(200, g.projects, { 'x-next-page': '' });
        let m;
        if ((m = path.match(/^\/api\/v4\/projects\/([^/]+)\/merge_requests$/))) {
          if (method === 'POST') return g.mrExists ? json(409, { message: ['Another open merge request already exists for this source branch'] }) : json(201, { web_url: `https://${GL.HOST}/team/app/-/merge_requests/4`, iid: 4 });
          return json(200, [{ web_url: `https://${GL.HOST}/team/app/-/merge_requests/2`, iid: 2 }]);
        }
        if ((m = path.match(/^\/api\/v4\/projects\/([^/]+)$/))) {
          const p = g.projects.find((x) => x.path_with_namespace === decodeURIComponent(m[1]) || String(x.id) === m[1]);
          return p ? json(200, p) : json(404, { message: '404 Project Not Found' });
        }
      }
    }
    return json(404, { message: `fake provider: no route for ${method} ${url}` });
  }
  return { fetch: fetchImpl, calls, st, GH, GL, ofHost: (h) => calls.filter((c) => c.host === h) };
}

module.exports = { fakeProviders, GH, GL };
