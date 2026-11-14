'use strict';
/*
 * A fake OpenID Connect provider for the single sign-on tests (D88): a real HTTP server with real, locally generated RSA / EC keys. It
 * implements what a relying party touches — discovery, the authorization endpoint (answers at once with a code), the token endpoint
 * (checks the code, the redirect URI, the client's authentication and the PKCE verifier, signs an ID token), the key set and UserInfo —
 * and lets a test change what it says (`claims`, `tamper`) or break it (`failToken`).
 */
const crypto = require('crypto');
const http = require('http');

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

function makeKey(alg, kid) {
  if (alg === 'ES256') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    return { alg, kid, publicKey, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg } };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { alg: 'RS256', kid, publicKey, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' } };
}

function signJwt(header, payload, key) {
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  let sig;
  if (header.alg === 'RS256') sig = crypto.sign('RSA-SHA256', Buffer.from(input), key.privateKey);
  else if (header.alg === 'ES256') sig = crypto.sign('SHA256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  else if (header.alg === 'HS256') sig = crypto.createHmac('sha256', key.secret).update(input).digest();
  else sig = Buffer.alloc(0); // alg "none"
  return `${input}.${b64u(sig)}`;
}

// opts: { alg, issuerPath ('' | '/realms/x' | '/' …), clientId, clientSecret, authMethods, extraDiscovery }
async function createFakeIdp(opts = {}) {
  const idp = {
    alg: opts.alg || 'RS256', clientId: opts.clientId || 'spectoflow-client', clientSecret: opts.clientSecret === undefined ? 'idp-client-secret-xyz' : opts.clientSecret,
    key: null, keys: [], user: { sub: 'user-1', email: 'ada@example.com', email_verified: true }, claims: {}, tamper: null, failToken: null, omitEmail: false,
    requests: [], tokenRequests: [], codes: new Map(), authMethods: opts.authMethods || ['client_secret_basic', 'client_secret_post'], discoveryDelta: opts.extraDiscovery || {},
    now: () => Math.floor(Date.now() / 1000), userinfoCalls: 0, jwksCalls: 0, discoveryCalls: 0,
  };
  idp.key = makeKey(idp.alg, 'key-1');
  idp.keys = [idp.key];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const path = u.pathname;
    const send = (status, body, headers = {}) => { res.statusCode = status; for (const [k, v] of Object.entries({ 'content-type': 'application/json', ...headers })) res.setHeader(k, v); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    let raw = ''; for await (const c of req) raw += c;
    idp.requests.push({ method: req.method, path, query: Object.fromEntries(u.searchParams), headers: req.headers });
    const base = idp.base;
    if (path === `${idp.issuerPath}/.well-known/openid-configuration`) {
      idp.discoveryCalls++;
      return send(200, { issuer: idp.issuer, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks`, userinfo_endpoint: `${base}/userinfo`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: [idp.alg],
        token_endpoint_auth_methods_supported: idp.authMethods, subject_types_supported: ['public'], ...idp.discoveryDelta });
    }
    if (path === '/jwks') { idp.jwksCalls++; return send(200, { keys: idp.keys.map((k) => k.jwk) }, { 'cache-control': 'max-age=600' }); }
    if (path === '/authorize') {
      const q = Object.fromEntries(u.searchParams);
      if (q.response_type !== 'code' || q.client_id !== idp.clientId || q.code_challenge_method !== 'S256' || !q.code_challenge || !q.state || !q.nonce || !q.redirect_uri) return send(400, { error: 'invalid_request' });
      const code = 'code-' + crypto.randomBytes(8).toString('hex');
      idp.codes.set(code, { nonce: q.nonce, challenge: q.code_challenge, redirectUri: q.redirect_uri, user: { ...idp.user }, scope: q.scope });
      const back = new URL(q.redirect_uri);
      back.searchParams.set('code', code); back.searchParams.set('state', q.state);
      return send(302, '', { location: back.href });
    }
    if (path === '/token' && req.method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(raw));
      idp.tokenRequests.push({ form, authorization: req.headers.authorization || null });
      if (idp.failToken) return send(idp.failToken.status || 400, { error: idp.failToken.error || 'invalid_grant', error_description: 'secret detail that must never be shown' });
      // client authentication
      let id = form.client_id, secret = form.client_secret;
      if (req.headers.authorization && req.headers.authorization.startsWith('Basic ')) {
        const [i, s] = Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8').split(':');
        id = decodeURIComponent(i.replace(/\+/g, '%20')); secret = decodeURIComponent(s.replace(/\+/g, '%20'));
      }
      if (id !== idp.clientId || (idp.clientSecret && secret !== idp.clientSecret)) return send(401, { error: 'invalid_client' });
      const grant = idp.codes.get(form.code);
      idp.codes.delete(form.code); // a code works once
      if (form.grant_type !== 'authorization_code' || !grant || grant.redirectUri !== form.redirect_uri) return send(400, { error: 'invalid_grant' });
      if (b64u(sha256(form.code_verifier || '')) !== grant.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
      const accessToken = 'at-' + crypto.randomBytes(12).toString('hex');
      const now = idp.now();
      let claims = {
        iss: idp.issuer, sub: grant.user.sub, aud: idp.clientId, exp: now + 300, iat: now, nonce: grant.nonce,
        ...(idp.omitEmail ? {} : { email: grant.user.email, email_verified: grant.user.email_verified }), at_hash: b64u(sha256(accessToken).subarray(0, 16)), ...idp.claims,
      };
      let header = { alg: idp.key.alg, typ: 'JWT', kid: idp.key.kid };
      let key = idp.key;
      if (idp.tamper) { const t = idp.tamper({ header: { ...header }, claims: { ...claims }, key }) || {}; header = t.header || header; claims = t.claims || claims; key = t.key || key; }
      return send(200, { access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: signJwt(header, claims, key) });
    }
    if (path === '/userinfo') {
      idp.userinfoCalls++;
      const grant = idp.userinfoUser || idp.user;
      return send(200, { sub: idp.userinfoSub || grant.sub, email: grant.email, email_verified: grant.email_verified });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  idp.base = `http://127.0.0.1:${server.address().port}`;
  idp.issuerPath = opts.issuerPath === undefined ? '' : opts.issuerPath;
  idp.issuer = opts.issuer || idp.base + (idp.issuerPath === '/' ? '/' : idp.issuerPath);
  // For a trailing-slash issuer the discovery path drops the slash (Discovery §4).
  if (idp.issuerPath === '/') idp.issuerPath = '';
  idp.rotate = (kid = 'key-2') => { idp.key = makeKey(idp.alg, kid); idp.keys = [idp.key]; return idp.key; };
  idp.close = () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(r); });
  return idp;
}

module.exports = { createFakeIdp, signJwt, makeKey, b64u, sha256 };
