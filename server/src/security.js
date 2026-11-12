'use strict';
/*
 * Cross-cutting HTTP hardening: response security headers on everything (HTML, JSON, static files),
 * and a same-origin requirement on state-changing requests (CSRF) that complements the session
 * cookie's SameSite=Lax.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Headers for every response. `frame-ancestors 'none'` + X-Frame-Options: nothing here may be framed
// (clickjacking). HSTS only when this server is reached over https (BASE_URL), never on plain http.
function securityHeaders(baseUrl) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "frame-ancestors 'none'",
  };
  if (baseUrl && /^https:\/\//i.test(baseUrl)) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

// The session cookie: HttpOnly always, Secure everywhere except a local --insecure-dev server on
// plain http, SameSite=Lax (a top-level GET from an emailed link still carries it; cross-site POSTs
// do not — and the same-origin check below covers the rest).
function sessionCookieOptions({ insecureDev, baseUrl }, maxAge) {
  const https = !!baseUrl && /^https:\/\//i.test(baseUrl);
  return { httpOnly: true, secure: !insecureDev || https, sameSite: 'lax', path: '/', maxAge };
}

function originOf(baseUrl) {
  try { return baseUrl ? new URL(baseUrl).origin : null; } catch (_) { return null; }
}

function registerSecurity(app, { baseUrl, insecureDev }) {
  const headers = securityHeaders(baseUrl);
  const baseOrigin = originOf(baseUrl);
  app.decorate('securityHeaders', headers);

  app.addHook('onSend', async (_req, reply, payload) => {
    for (const [k, v] of Object.entries(headers)) reply.header(k, v);
    return payload;
  });

  // A browser always sends Origin on a cross-origin (and on most same-origin) POST/PUT/PATCH/DELETE,
  // and Sec-Fetch-Site on every request: a state-changing request that declares itself cross-site is
  // refused whatever cookie it carries. Requests with neither header are not browser requests (curl,
  // scripts, tests) and cannot be forged by a victim's browser, so they pass. Machines authenticate
  // with a Bearer token on /connector/*, never a cookie, and are exempt.
  app.addHook('onRequest', async (req, reply) => {
    if (SAFE_METHODS.has(req.raw.method)) return;
    if (req.raw.url.startsWith('/connector/')) return;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let ok = origin === baseOrigin;
      if (!ok && insecureDev) { try { ok = new URL(origin).host === req.headers.host; } catch (_) { ok = false; } }
      if (!ok) return reply.code(403).send({ error: 'Cross-origin request refused.' });
      return;
    }
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return reply.code(403).send({ error: 'Cross-origin request refused.' });
  });
}

module.exports = { registerSecurity, securityHeaders, sessionCookieOptions };
