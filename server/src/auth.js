'use strict';
/*
 * C2 access control: real accounts, real per-device sessions. A session token (same shape as a
 * machine token — `spf_` + 32 random bytes) is looked up by its SHA-256 hash (server/src/db.js's
 * `sessions` model, Task 4) — there is nothing to sign and no shared secret, unlike C1's now-removed
 * single-access-key HMAC cookie. `req.user = {id, email}` is decorated onto every authenticated
 * request for downstream routes/hooks to read.
 */
const fastifyCookie = require('@fastify/cookie');
const fastifyRateLimit = require('@fastify/rate-limit');
const { sessionCookieOptions } = require('./security');

const COOKIE = 'spf_session';
const THIRTY_DAYS_S = 30 * 24 * 60 * 60;
const PUBLIC_EXACT = ['/healthz', '/login', '/signup'];
const PUBLIC_PREFIXES = ['/connector/', '/login-assets/', '/verify-email/', '/password-reset/'];
// Only the invitation LANDING PAGE (`GET /invitations/:token`) is public — a plain prefix match
// would also cover `/invitations/:token/accept`, which must require a real session (per the spec's
// flow: sign in/up first, then come back and accept), so this matches a bare `/invitations/<token>`
// path only, never one with a further segment like `/accept`.
const INVITATION_PAGE_RE = /^\/invitations\/[^/]+$/;
const isPublic = (url) => {
  const path = url.split('?')[0];
  return PUBLIC_EXACT.includes(path) || PUBLIC_PREFIXES.some((p) => path.startsWith(p)) || INVITATION_PAGE_RE.test(path);
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Emailed links (verification, password reset) must never be built from a request's Host header —
// it's fully attacker-controlled (directly, or via X-Forwarded-Host under TRUST_PROXY=1) and a
// spoofed value would put a real, valid single-use token into a link pointing at an attacker's
// domain. `baseUrl` is threaded in explicitly from server/src/index.js's BASE_URL env var instead.
// The only exception is --insecure-dev with no baseUrl configured (local dev / tests): there is no
// real attacker in that mode, so falling back to the request's own Host header is safe there.
function resolveBaseUrl(req, insecureDev, baseUrl) {
  if (baseUrl) return baseUrl;
  if (insecureDev) return `${req.protocol}://${req.hostname}`;
  throw new Error('baseUrl is required when insecureDev is false');
}

async function registerAuth(fastify, { db, insecureDev, emailer, baseUrl, audit }) {
  await fastify.register(fastifyCookie);
  await fastify.register(fastifyRateLimit, { global: false });

  function setSessionCookie(reply, token) {
    reply.setCookie(COOKIE, token, sessionCookieOptions({ insecureDev, baseUrl }, THIRTY_DAYS_S));
  }
  // Work that must not change a response's timing (sending mail) runs after the reply; onClose waits
  // for it so a shutdown never cuts a send in half.
  const background = new Set();
  function inBackground(fn) {
    const p = Promise.resolve().then(fn).catch((err) => fastify.log.error(err, 'background task failed')).finally(() => background.delete(p));
    background.add(p);
  }
  fastify.addHook('onClose', async () => { await Promise.allSettled([...background]); });
  const limit = (max, timeWindow = '15 minutes') => ({ config: { rateLimit: { max, timeWindow } } });
  function clientMeta(req) { return { userAgent: (req.headers['user-agent'] || '').slice(0, 300), ip: req.ip }; }

  fastify.get('/signup', async (_req, reply) => reply.type('text/html').send(SIGNUP_HTML));
  fastify.post('/signup', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const email = req.body && req.body.email;
    const password = req.body && req.body.password;
    if (typeof email !== 'string' || !EMAIL_RE.test(email)) return reply.code(400).send({ error: 'A valid email is required.' });
    if (typeof password !== 'string' || password.length < 12) return reply.code(400).send({ error: 'Password must be at least 12 characters.' });
    const mode = await db.getSignupMode();
    if (mode === 'disabled') return reply.code(403).send({ error: 'Signup is currently disabled on this instance.' });
    if (mode === 'invite_only' && !(await db.hasPendingInvitationForEmail(email))) {
      return reply.code(403).send({ error: 'Signup is invite-only on this instance — you need a pending project invitation sent to this email.' });
    }
    if (await db.findUserByEmail(email)) return reply.code(409).send({ error: 'An account with that email already exists.' });
    const user = await db.createUser(email, password);
    await audit.record(req, { action: 'auth.signup', actorUserId: user.id, target: user.id });
    // No automatic promotion on a real instance: whoever signs up first on a fresh internet-facing
    // server must not own it. The operator bootstraps the first Platform Admin explicitly with
    // `node cli.js admin create --email=…`. Only --insecure-dev (local, loopback-only) keeps the old
    // "first account is the admin" convenience.
    if (insecureDev && (await db.countUsers()) === 1) await db.assignPlatformRole(user.id, db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN);
    const session = await db.createSession(user.id, clientMeta(req));
    setSessionCookie(reply, session.token);
    const verifyToken = await db.createEmailVerificationToken(user.id);
    const verifyUrl = `${resolveBaseUrl(req, insecureDev, baseUrl)}/verify-email/${verifyToken}`;
    try {
      await emailer.sendVerificationEmail(user.email, verifyUrl);
    } catch (err) {
      fastify.log.error(err, 'failed to send verification email on signup');
    }
    return { ok: true, userId: user.id };
  });

  fastify.get('/login', async (_req, reply) => reply.type('text/html').send(LOGIN_HTML));
  fastify.post('/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const email = req.body && req.body.email;
    const password = req.body && req.body.password;
    const user = typeof email === 'string' ? await db.findUserByEmail(email) : null;
    // Always one argon2 verification — against a dummy hash when the email is unknown — so an
    // unknown email and a wrong password are indistinguishable by response and by timing.
    const ok = await db.verifyPassword(user, typeof password === 'string' ? password : '');
    if (!user || typeof password !== 'string' || !ok) {
      await audit.record(req, { action: 'auth.login_failed', actorUserId: null, target: user ? user.id : null, detail: { unknownAccount: !user } });
      return reply.code(401).send({ error: 'Incorrect email or password.' });
    }
    await db.touchLastLogin(user.id);
    const session = await db.createSession(user.id, clientMeta(req));
    setSessionCookie(reply, session.token);
    await audit.record(req, { action: 'auth.login', actorUserId: user.id, target: session.id });
    return { ok: true };
  });

  fastify.post('/logout', async (req, reply) => {
    const token = req.cookies[COOKIE];
    const session = token && await db.findSessionByToken(token);
    if (session) { await db.revokeSession(session.id); await audit.record(req, { action: 'auth.logout', actorUserId: session.userId, target: session.id }); }
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  fastify.get('/verify-email/:token', limit(30), async (req, reply) => {
    const userId = await db.consumeEmailVerificationToken(req.params.token);
    if (!userId) return reply.code(400).type('text/html').send(VERIFY_FAIL_HTML);
    await db.markEmailVerified(userId);
    await audit.record(req, { action: 'auth.email_verified', actorUserId: userId, target: userId });
    return reply.type('text/html').send(VERIFY_OK_HTML);
  });
  fastify.post('/account/resend-verification', limit(5), async (req, reply) => {
    const token = await db.createEmailVerificationToken(req.user.id);
    const user = await db.findUserById(req.user.id);
    const url = `${resolveBaseUrl(req, insecureDev, baseUrl)}/verify-email/${token}`;
    try {
      await emailer.sendVerificationEmail(user.email, url);
    } catch (err) {
      fastify.log.error(err, 'failed to send verification email on resend');
    }
    return { ok: true };
  });

  fastify.post('/password-reset/request', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const email = req.body && req.body.email;
    // The lookup, the token and the mail all happen after the reply, so the response (body AND
    // timing) is the same whether or not the account exists.
    inBackground(async () => {
      const user = typeof email === 'string' ? await db.findUserByEmail(email) : null;
      if (!user) return;
      const token = await db.createPasswordResetToken(user.id);
      await audit.record(req, { action: 'auth.password_reset_requested', actorUserId: user.id, target: user.id });
      const url = `${resolveBaseUrl(req, insecureDev, baseUrl)}/password-reset/${token}`;
      try {
        await emailer.sendPasswordResetEmail(user.email, url);
      } catch (err) {
        fastify.log.error(err, 'failed to send password reset email');
      }
    });
    return { ok: true }; // identical response whether or not the email exists
  });
  fastify.get('/password-reset/:token', limit(30), async (req, reply) => {
    const token = req.params.token;
    if (typeof token !== 'string' || !/^spf_[A-Za-z0-9_-]+$/.test(token)) {
      return reply.code(400).type('text/html').send(PASSWORD_RESET_INVALID_HTML);
    }
    return reply.type('text/html').send(PASSWORD_RESET_HTML(token));
  });
  fastify.post('/password-reset/confirm', limit(10), async (req, reply) => {
    const { token, newPassword } = req.body || {};
    if (typeof newPassword !== 'string' || newPassword.length < 12) return reply.code(400).send({ error: 'Password must be at least 12 characters.' });
    const userId = typeof token === 'string' ? await db.consumePasswordResetToken(token) : null;
    if (!userId) return reply.code(400).send({ error: 'This link is invalid or has expired.' });
    await db.updatePassword(userId, newPassword);
    await db.revokeAllSessionsForUser(userId);
    await audit.record(req, { action: 'auth.password_reset', actorUserId: userId, target: userId });
    return { ok: true };
  });

  fastify.addHook('onRequest', async (req, reply) => {
    if (isPublic(req.raw.url)) return;
    const token = req.cookies[COOKIE];
    const session = token && await db.findSessionByToken(token);
    if (!session) return reply.code(401).send({ error: 'Sign in required.' });
    await db.touchSession(session.id);
    req.user = { id: session.userId };
    req.sessionId = session.id;
  });
}

const FORM_STYLE = `body{font:14px system-ui;background:#0f1116;color:#e7e9f2;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
form{background:#171922;border:1px solid #2a2e3d;border-radius:10px;padding:28px;min-width:280px}
input{width:100%;box-sizing:border-box;padding:9px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2;margin-top:10px}
button{width:100%;margin-top:14px;padding:9px;border-radius:6px;border:none;background:#7c5cff;color:#fff;cursor:pointer}
p.err{color:#e0607a;min-height:18px} a{color:#7c5cff}`;

const LOGIN_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<form id="f"><h1 style="margin:0 0 4px;font-size:16px">spectoflow</h1><p style="margin:0 0 6px;color:#8b93a6">Sign in.</p>
<input id="email" type="email" placeholder="Email" autocomplete="email" autofocus />
<input id="password" type="password" placeholder="Password" autocomplete="current-password" />
<p class="err" id="err"></p><button type="submit">Sign in</button>
<p style="margin:14px 0 0;font-size:12.5px"><a href="/signup">Create an account</a></p></form>
<script>document.getElementById('f').addEventListener('submit',async(e)=>{e.preventDefault();
const r=await fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:document.getElementById('email').value,password:document.getElementById('password').value})});
if(r.ok) location.href='/'; else document.getElementById('err').textContent=(await r.json()).error||'Sign-in failed.';});</script></body></html>`;

const SIGNUP_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<form id="f"><h1 style="margin:0 0 4px;font-size:16px">spectoflow</h1><p style="margin:0 0 6px;color:#8b93a6">Create your account.</p>
<input id="email" type="email" placeholder="Email" autocomplete="email" autofocus />
<input id="password" type="password" placeholder="Password (12+ characters)" autocomplete="new-password" />
<p class="err" id="err"></p><button type="submit">Create account</button>
<p style="margin:14px 0 0;font-size:12.5px"><a href="/login">Already have an account?</a></p></form>
<script>document.getElementById('f').addEventListener('submit',async(e)=>{e.preventDefault();
const r=await fetch('/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:document.getElementById('email').value,password:document.getElementById('password').value})});
if(r.ok) location.href='/'; else document.getElementById('err').textContent=(await r.json()).error||'Could not create the account.';});</script></body></html>`;

const VERIFY_OK_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<div style="text-align:center"><h1 style="font-size:16px">Email verified</h1><p style="color:#8b93a6">You're all set. <a href="/">Go to your dashboard</a>.</p></div></body></html>`;
const PASSWORD_RESET_HTML = (token) => `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<form id="f"><h1 style="margin:0 0 4px;font-size:16px">Reset your password</h1>
<input id="password" type="password" placeholder="New password (12+ characters)" autocomplete="new-password" autofocus />
<p class="err" id="err"></p><button type="submit">Set new password</button></form>
<script>document.getElementById('f').addEventListener('submit',async(e)=>{e.preventDefault();
const r=await fetch('/password-reset/confirm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(token).replace(/</g, '\\u003c')},newPassword:document.getElementById('password').value})});
if(r.ok) location.href='/login'; else document.getElementById('err').textContent=(await r.json()).error||'Could not reset the password.';});</script></body></html>`;
const PASSWORD_RESET_INVALID_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<div style="text-align:center"><h1 style="font-size:16px">Link expired or already used</h1><p style="color:#8b93a6">Sign in and request a new password reset from the login page.</p></div></body></html>`;
const VERIFY_FAIL_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title><style>${FORM_STYLE}</style></head><body>
<div style="text-align:center"><h1 style="font-size:16px">Link expired or already used</h1><p style="color:#8b93a6">Sign in and request a new verification email from your account page.</p></div></body></html>`;

module.exports = { registerAuth, COOKIE, isPublic };
