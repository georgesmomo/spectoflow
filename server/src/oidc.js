'use strict';
/*
 * OpenID Connect, the relying party's half (D88, d13): discovery, the authorization request with PKCE, the code exchange and the
 * validation of the ID token — with Node's own `crypto`, no library. Verified against OpenID Connect Core 1.0 (§3.1.2 authentication
 * request, §3.1.3 token endpoint, §3.1.3.7 ID token validation, §5.3 UserInfo), OpenID Connect Discovery 1.0 (§4), RFC 7636 (PKCE),
 * RFC 6749 §2.3.1 (client authentication) and RFC 7515/7517 (JWS/JWK).
 *
 * What is accepted, deliberately narrow:
 *   signature   RS256 (RSA ≥ 2048 bits) and ES256 (P-256), by a key from the provider's JWKS — chosen by `kid`, never by a key the token
 *               carries (`jwk`, `jku`, `x5u` headers are ignored). `none`, every HS* (a symmetric key would be the client secret: the
 *               classic algorithm-confusion attack) and anything else are refused; a `crit` header is refused (RFC 7515 §4.1.11).
 *   claims      `iss` equal to the configured issuer (exact string, a trailing slash counts); `aud` containing the client id and, when it
 *               holds several audiences, `azp` equal to the client id (Core §3.1.3.7 steps 3-5); `exp` in the future and `iat` / `nbf` not
 *               in it (60 s of clock skew); `nonce` equal to the one this login sent; a non-empty `sub`; `at_hash`, when the token has
 *               one, equal to the access token's hash (§3.1.3.6).
 *   endpoints   https (http only for localhost, for a test double), no credentials in them, no redirects followed, bodies capped.
 * `fetch` and `now` are injectable.
 */
const crypto = require('crypto');

const SIGNING_ALGS = ['RS256', 'ES256'];
const SKEW_S = 60;
const MAX_BODY = 1024 * 1024;
const HTTP_TIMEOUT_MS = 10000;

class OidcError extends Error {
  // `code` is a short stable word (audited, shown to nobody as is); `message` is safe to show an administrator.
  constructor(code, message) { super(message); this.name = 'OidcError'; this.code = code; }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;
function fromB64u(s, what) {
  if (typeof s !== 'string' || !BASE64URL_RE.test(s)) throw new OidcError('id_token', `the ID token is malformed (${what})`);
  return Buffer.from(s, 'base64url');
}

// ---- addresses --------------------------------------------------------------------------------------------------------

const isLocalHost = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
// → URL, or throws. An endpoint the provider names (or the admin types) must be https, with no credentials or fragment.
function checkUrl(value, what, { allowHttp = false } = {}) {
  let u;
  try { u = new URL(String(value)); } catch { throw new OidcError('discovery', `${what} is not a valid URL`); }
  const okScheme = u.protocol === 'https:' || (allowHttp && u.protocol === 'http:' && isLocalHost(u.hostname));
  if (!okScheme) throw new OidcError('discovery', `${what} must be an https URL`);
  if (u.username || u.password) throw new OidcError('discovery', `${what} must not contain credentials`);
  if (u.hash) throw new OidcError('discovery', `${what} must not contain a fragment`);
  return u;
}

// ---- http -------------------------------------------------------------------------------------------------------------

async function readCapped(res, max) {
  const len = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (len > max) throw new OidcError('http', 'the provider answered with a body that is too large');
  if (!res.body || typeof res.body.getReader !== 'function') { const t = await res.text(); if (t.length > max) throw new OidcError('http', 'the provider answered with a body that is too large'); return t; }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { try { await reader.cancel(); } catch { /* gone */ } throw new OidcError('http', 'the provider answered with a body that is too large'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// → { status, json, headers }. Redirects are not followed (an Authorization header or a client secret must not travel on).
async function request(fetchImpl, url, { method = 'GET', headers = {}, body, allowHttp = false, what = 'the provider' } = {}) {
  checkUrl(url, `${what}'s address`, { allowHttp });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method, headers: { accept: 'application/json', ...headers }, body, redirect: 'manual', signal: ac.signal });
    if (res.status >= 300 && res.status < 400) throw new OidcError('http', `${what} redirected the request (${res.status}) — use its final address`);
    const text = await readCapped(res, MAX_BODY);
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers };
  } catch (e) {
    if (e instanceof OidcError) throw e;
    throw new OidcError('http', `${what} did not answer (${e.name === 'AbortError' ? 'timed out' : String((e.cause && (e.cause.code || e.cause.message)) || e.message).slice(0, 120)})`);
  } finally { clearTimeout(timer); }
}

// ---- discovery (Discovery 1.0 §4) ----------------------------------------------------------------------------------------

const discoveryUrl = (issuer) => issuer.replace(/\/+$/, '') + '/.well-known/openid-configuration';

// → { issuer, authorizationEndpoint, tokenEndpoint, jwksUri, userinfoEndpoint, tokenAuthMethods, algs, warnings }
async function discover(fetchImpl, issuer, { allowHttp = false } = {}) {
  checkUrl(issuer, 'the issuer', { allowHttp });
  const r = await request(fetchImpl, discoveryUrl(issuer), { allowHttp, what: 'the provider' });
  if (r.status !== 200 || !r.json || typeof r.json !== 'object') throw new OidcError('discovery', `the provider's discovery document could not be read (${discoveryUrl(issuer)} answered ${r.status})`);
  const d = r.json;
  // §4.3: the issuer in the document MUST be identical to the one it was fetched for — else a document could vouch for another issuer.
  if (d.issuer !== issuer) throw new OidcError('discovery', `the discovery document says its issuer is "${String(d.issuer).slice(0, 200)}", not "${issuer}" — the issuer must be written exactly as the provider publishes it (a trailing slash counts)`);
  const endpoint = (k, required = true) => { if (d[k] === undefined && !required) return null; return checkUrl(d[k], `the provider's ${k}`, { allowHttp }).href; };
  const out = { issuer, authorizationEndpoint: endpoint('authorization_endpoint'), tokenEndpoint: endpoint('token_endpoint'), jwksUri: endpoint('jwks_uri'), userinfoEndpoint: endpoint('userinfo_endpoint', false), warnings: [] };
  if (Array.isArray(d.response_types_supported) && !d.response_types_supported.includes('code')) throw new OidcError('discovery', 'the provider does not offer the authorization code flow (response_type "code")');
  if (Array.isArray(d.grant_types_supported) && !d.grant_types_supported.includes('authorization_code')) throw new OidcError('discovery', 'the provider does not offer the authorization_code grant');
  if (Array.isArray(d.code_challenge_methods_supported) && !d.code_challenge_methods_supported.includes('S256')) throw new OidcError('discovery', 'the provider does not support PKCE with S256, which every sign-in here uses');
  const algs = Array.isArray(d.id_token_signing_alg_values_supported) ? d.id_token_signing_alg_values_supported : ['RS256']; // REQUIRED by the spec; RS256 is its default
  if (!algs.some((a) => SIGNING_ALGS.includes(a))) throw new OidcError('discovery', `the provider signs ID tokens with ${algs.join(', ') || 'nothing we know'}; spectoflow accepts ${SIGNING_ALGS.join(' or ')}`);
  out.algs = algs.filter((a) => SIGNING_ALGS.includes(a));
  out.tokenAuthMethods = Array.isArray(d.token_endpoint_auth_methods_supported) ? d.token_endpoint_auth_methods_supported : ['client_secret_basic']; // §3 default
  return out;
}

// ---- JWKS ---------------------------------------------------------------------------------------------------------------

// The provider's keys, fetched when first needed, kept for as long as it says (bounded 5 min – 24 h, 1 h by default) and fetched again —
// at most once a minute — when a token names a key we do not have (a rotation). Only a refetch counts towards that minute: the routine
// first read of the set does not, or a key rotated within a minute of someone's sign-in would fail the next sign-in (seen with Keycloak).
function createJwksCache({ fetch: fetchImpl, now = Date.now, allowHttp = false }) {
  const byUri = new Map(); // uri → { keys, fetchedAt, expiresAt, lastTry } (lastTry: when an unknown kid last made us read it again; 0 = never)
  async function load(uri, { refetch = false } = {}) {
    const r = await request(fetchImpl, uri, { allowHttp, what: "the provider's key set" });
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.keys)) throw new OidcError('jwks', `the provider's key set could not be read (${uri} answered ${r.status})`);
    const cc = r.headers && r.headers.get && /max-age=(\d+)/i.exec(r.headers.get('cache-control') || '');
    const ttl = Math.min(Math.max(cc ? Number(cc[1]) * 1000 : 3600000, 300000), 86400000);
    const entry = { keys: r.json.keys.filter((k) => k && typeof k === 'object').slice(0, 50), fetchedAt: now(), expiresAt: now() + ttl, lastTry: refetch ? now() : 0 };
    byUri.set(uri, entry);
    return entry;
  }
  async function keysFor(uri, { forceIfMissing } = {}) {
    let e = byUri.get(uri);
    if (!e || e.expiresAt <= now()) e = await load(uri);
    return { entry: e, refetch: async () => { const cur = byUri.get(uri); if (cur && cur.lastTry && now() - cur.lastTry < 60000) return cur; return load(uri, { refetch: true }); } };
  }
  return { keysFor, clear: () => byUri.clear() };
}

// The JWK for this token's header → a KeyObject (or several candidates when the token names no kid), after checking it is fit for the algorithm.
function candidateKeys(keys, header) {
  const kty = header.alg === 'RS256' ? 'RSA' : 'EC';
  const out = [];
  for (const jwk of keys) {
    if (jwk.kty !== kty) continue;
    if (header.kid !== undefined && jwk.kid !== header.kid) continue;
    if (jwk.use !== undefined && jwk.use !== 'sig') continue;
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) continue;
    if (jwk.alg !== undefined && jwk.alg !== header.alg) continue;
    try {
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      if (kty === 'RSA' && (key.asymmetricKeyDetails.modulusLength || 0) < 2048) continue; // a weak RSA key is not a key
      if (kty === 'EC' && (jwk.crv !== 'P-256' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1')) continue;
      out.push(key);
    } catch { /* not a usable key */ }
  }
  return out.slice(0, 5);
}

// ---- the ID token (Core §3.1.3.7) ---------------------------------------------------------------------------------------------

function parseJwt(token) {
  if (typeof token !== 'string' || token.length > 16384) throw new OidcError('id_token', 'the ID token is missing or too large');
  const parts = token.split('.');
  if (parts.length !== 3) throw new OidcError('id_token', 'the ID token is not a signed JWT (it must have three parts)');
  let header, payload;
  try { header = JSON.parse(fromB64u(parts[0], 'header').toString('utf8')); payload = JSON.parse(fromB64u(parts[1], 'payload').toString('utf8')); }
  catch (e) { if (e instanceof OidcError) throw e; throw new OidcError('id_token', 'the ID token is malformed (not JSON)'); }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object' || Array.isArray(header) || Array.isArray(payload)) throw new OidcError('id_token', 'the ID token is malformed');
  return { header, payload, signingInput: Buffer.from(parts[0] + '.' + parts[1]), signature: fromB64u(parts[2], 'signature') };
}

function verifySignature(alg, key, signingInput, signature) {
  if (alg === 'RS256') return crypto.verify('RSA-SHA256', signingInput, key, signature);
  // JWS gives ECDSA as the raw r‖s (RFC 7518 §3.4), not DER.
  if (signature.length !== 64) return false;
  return crypto.verify('SHA256', signingInput, { key, dsaEncoding: 'ieee-p1363' }, signature);
}

const timingEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// opts: { disc (discover()), jwks (createJwksCache()), clientId, nonce, accessToken?, now? } → the claims.
async function verifyIdToken(token, { disc, jwks, clientId, nonce, accessToken, now = Date.now }) {
  const jwt = parseJwt(token);
  const { header, payload } = jwt;
  if (!SIGNING_ALGS.includes(header.alg)) throw new OidcError('id_token', `the ID token is signed with "${String(header.alg).slice(0, 20)}", which is not accepted (${SIGNING_ALGS.join(', ')} only)`);
  if (header.crit !== undefined) throw new OidcError('id_token', 'the ID token carries critical header extensions that are not understood');
  if (header.kid !== undefined && (typeof header.kid !== 'string' || header.kid.length > 200)) throw new OidcError('id_token', 'the ID token names an invalid key id');
  // The signature, by a key of the provider's own set.
  let { entry, refetch } = await jwks.keysFor(disc.jwksUri);
  let keys = candidateKeys(entry.keys, header);
  if (!keys.length) { entry = await refetch(); keys = candidateKeys(entry.keys, header); } // an unknown kid: the provider may have rotated its keys
  if (!keys.length) throw new OidcError('id_token', 'the ID token is signed with a key the provider does not publish');
  if (!keys.some((k) => { try { return verifySignature(header.alg, k, jwt.signingInput, jwt.signature); } catch { return false; } })) throw new OidcError('id_token', 'the ID token signature is not valid');
  // The claims.
  const nowS = Math.floor(now() / 1000);
  if (payload.iss !== disc.issuer) throw new OidcError('id_token', 'the ID token was issued by another issuer');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId)) throw new OidcError('id_token', 'the ID token was not issued for this application (aud)');
  if (aud.length > 1 && payload.azp === undefined) throw new OidcError('id_token', 'the ID token has several audiences and no azp');
  if (payload.azp !== undefined && payload.azp !== clientId) throw new OidcError('id_token', 'the ID token was issued to another party (azp)');
  if (typeof payload.exp !== 'number' || !isFinite(payload.exp)) throw new OidcError('id_token', 'the ID token has no expiry');
  if (payload.exp + SKEW_S <= nowS) throw new OidcError('id_token', 'the ID token has expired');
  if (typeof payload.iat !== 'number' || !isFinite(payload.iat)) throw new OidcError('id_token', 'the ID token has no issue time');
  if (payload.iat - SKEW_S > nowS) throw new OidcError('id_token', 'the ID token was issued in the future');
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf - SKEW_S > nowS)) throw new OidcError('id_token', 'the ID token is not valid yet');
  if (typeof payload.nonce !== 'string' || !timingEqual(payload.nonce, nonce)) throw new OidcError('id_token', 'the ID token does not answer this sign-in (nonce)');
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) throw new OidcError('id_token', 'the ID token has no usable subject');
  if (payload.at_hash !== undefined && accessToken) {
    const half = crypto.createHash('sha256').update(accessToken).digest().subarray(0, 16);
    if (typeof payload.at_hash !== 'string' || !timingEqual(payload.at_hash, b64u(half))) throw new OidcError('id_token', 'the ID token does not match the access token (at_hash)');
  }
  return payload;
}

// ---- PKCE, the request, the exchange -----------------------------------------------------------------------------------------

function pkce() {
  const verifier = b64u(crypto.randomBytes(32)); // 43 characters, RFC 7636 §4.1
  return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()) };
}

function authorizationUrl(disc, { clientId, redirectUri, scope, state, nonce, challenge }) {
  const u = new URL(disc.authorizationEndpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  return u.href;
}

const formEncode = (s) => encodeURIComponent(s).replace(/%20/g, '+');
// RFC 6749 §2.3.1: the client id and secret are form-urlencoded first, then Basic-encoded.
function clientAuth(method, clientId, clientSecret) {
  if (method === 'none' || !clientSecret) return { headers: {}, params: { client_id: clientId } };
  if (method === 'client_secret_post') return { headers: {}, params: { client_id: clientId, client_secret: clientSecret } };
  return { headers: { authorization: 'Basic ' + Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString('base64') }, params: {} };
}

// → { idToken, accessToken }. The error a provider answers with is reduced to its OAuth error code (never its description or body).
async function exchangeCode(fetchImpl, disc, { clientId, clientSecret, authMethod, code, redirectUri, verifier, allowHttp = false }) {
  const auth = clientAuth(authMethod, clientId, clientSecret);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, ...auth.params });
  const r = await request(fetchImpl, disc.tokenEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...auth.headers }, body: body.toString(), allowHttp, what: "the provider's token endpoint" });
  if (r.status !== 200 || !r.json) {
    const e = r.json && typeof r.json.error === 'string' && /^[a-z_]{1,40}$/.test(r.json.error) ? r.json.error : `http_${r.status}`;
    throw new OidcError('token', `the provider refused the sign-in code (${e})`);
  }
  if (typeof r.json.id_token !== 'string') throw new OidcError('token', 'the provider answered without an ID token — is the "openid" scope allowed for this client?');
  return { idToken: r.json.id_token, accessToken: typeof r.json.access_token === 'string' ? r.json.access_token : null };
}

// UserInfo (Core §5.3): used only for a claim the ID token lacks (the email). Its `sub` MUST equal the ID token's (§5.3.2).
async function userInfo(fetchImpl, disc, accessToken, sub, { allowHttp = false } = {}) {
  if (!disc.userinfoEndpoint || !accessToken) return null;
  const r = await request(fetchImpl, disc.userinfoEndpoint, { headers: { authorization: `Bearer ${accessToken}` }, allowHttp, what: "the provider's userinfo endpoint" });
  if (r.status !== 200 || !r.json || typeof r.json !== 'object') return null;
  if (r.json.sub !== sub) throw new OidcError('userinfo', 'the userinfo answer is about another subject');
  return r.json;
}

// ---- email -------------------------------------------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailVerified = (v) => v === true || v === 'true';
const domainOf = (email) => String(email).slice(String(email).lastIndexOf('@') + 1).toLowerCase();
const domainAllowed = (email, domains) => (domains || []).includes(domainOf(email));

module.exports = {
  SIGNING_ALGS, OidcError, checkUrl, discoveryUrl, discover, createJwksCache, candidateKeys, parseJwt, verifyIdToken, pkce, authorizationUrl, clientAuth, exchangeCode, userInfo,
  EMAIL_RE, emailVerified, domainOf, domainAllowed, b64u, request,
};
