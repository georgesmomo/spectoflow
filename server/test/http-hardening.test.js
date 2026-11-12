'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { Writable } = require('node:stream');
const argon2 = require('argon2');
const { buildApp, BODY_LIMIT } = require('../src/app');
const { createDb } = require('../src/db');
const { fakeEmailer, bootApp, json } = require('./helpers/boot');

async function injectApp(opts = {}) {
  const db = await createDb('sqlite::memory:'); await db.migrate();
  const emailer = opts.emailer || fakeEmailer();
  const app = await buildApp({ db, insecureDev: false, baseUrl: 'https://dashboard.example.com', publicDir: __dirname, emailer, ...opts });
  return { app, db, emailer };
}
const signup = (a, email = 'alice@example.com', headers = {}) => a.inject({ method: 'POST', url: '/signup', headers, payload: { email, password: 'a-real-password-123' } });

// ---- 7. security headers ----
test('SECURITY: every response (HTML, JSON, 401, static, 404) carries the security headers; HSTS only when BASE_URL is https', async () => {
  const { app, db } = await injectApp({ publicDir: undefined });
  try {
    const cookie = (await signup(app)).cookies.find((c) => c.name === 'spf_session').value;
    const responses = [
      await app.inject({ method: 'GET', url: '/login' }),                                    // HTML
      await app.inject({ method: 'GET', url: '/healthz' }),                                  // JSON
      await app.inject({ method: 'GET', url: '/api/hub/projects' }),                         // 401 JSON
      await app.inject({ method: 'GET', url: '/', cookies: { spf_session: cookie } }),       // static file via sendFile
      await app.inject({ method: 'GET', url: '/nope.js', cookies: { spf_session: cookie } }), // 404
    ];
    for (const r of responses) {
      assert.strictEqual(r.headers['x-content-type-options'], 'nosniff', r.statusCode + ' ' + r.body.slice(0, 40));
      assert.strictEqual(r.headers['x-frame-options'], 'DENY');
      assert.strictEqual(r.headers['referrer-policy'], 'same-origin');
      assert.strictEqual(r.headers['content-security-policy'], "frame-ancestors 'none'");
      assert.match(r.headers['strict-transport-security'], /max-age=\d+/);
    }
  } finally { await app.close(); await db.destroy(); }
  const plain = await injectApp({ baseUrl: 'http://127.0.0.1:3000' });
  try {
    const r = await plain.app.inject({ method: 'GET', url: '/healthz' });
    assert.strictEqual(r.headers['x-frame-options'], 'DENY');
    assert.strictEqual(r.headers['strict-transport-security'], undefined);
  } finally { await plain.app.close(); await plain.db.destroy(); }
});

test('SECURITY: the SSE event stream (which bypasses onSend) carries the security headers too', async () => {
  const ctx = await bootApp();
  try {
    const row = await ctx.db.upsertProject({ machineId: ctx.machine.id, localId: 'aaaaaa', name: 'Alpha', kind: 'spectoflow' });
    await ctx.db.setPublished(row.id, true);
    await ctx.db.addProjectMember(row.id, ctx.ownerUserId, ctx.db.SYSTEM_ROLE_IDS.OWNER);
    const res = await ctx.authedFetch(`/api/events?p=${row.id}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    await res.body.cancel();
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

// ---- 8. CSRF + cookie flags ----
test('SECURITY: the session cookie is HttpOnly, SameSite=Lax and Secure (https, and any non-insecure-dev server)', async () => {
  const { app, db } = await injectApp();
  try {
    const r = await signup(app);
    const c = r.cookies.find((x) => x.name === 'spf_session');
    assert.strictEqual(c.httpOnly, true); assert.strictEqual(c.secure, true); assert.strictEqual(String(c.sameSite).toLowerCase(), 'lax');
    const login = await app.inject({ method: 'POST', url: '/login', payload: { email: 'alice@example.com', password: 'a-real-password-123' } });
    const lc = login.cookies.find((x) => x.name === 'spf_session');
    assert.strictEqual(lc.httpOnly, true); assert.strictEqual(lc.secure, true);
  } finally { await app.close(); await db.destroy(); }
  const dev = await injectApp({ insecureDev: true, baseUrl: 'http://127.0.0.1:3000' });
  try {
    const c = (await signup(dev.app)).cookies.find((x) => x.name === 'spf_session');
    assert.strictEqual(c.httpOnly, true); assert.ok(!c.secure); // plain-http local dev only
  } finally { await dev.app.close(); await dev.db.destroy(); }
});

test('SECURITY (CSRF): a state-changing request declaring a foreign Origin or Sec-Fetch-Site: cross-site is refused, with or without a valid session cookie', async () => {
  const { app, db } = await injectApp();
  try {
    const r = await signup(app);
    const cookies = { spf_session: r.cookies.find((c) => c.name === 'spf_session').value };
    const post = (headers) => app.inject({ method: 'POST', url: '/api/account/machines', cookies, headers, payload: { name: 'csrf' } });
    assert.strictEqual((await post({ origin: 'https://evil.example' })).statusCode, 403);
    assert.strictEqual((await post({ origin: 'null' })).statusCode, 403);
    assert.strictEqual((await post({ 'sec-fetch-site': 'cross-site' })).statusCode, 403);
    assert.strictEqual((await post({ 'sec-fetch-site': 'same-site' })).statusCode, 403);
    assert.strictEqual((await app.inject({ method: 'POST', url: '/logout', cookies, headers: { origin: 'https://evil.example' } })).statusCode, 403);
    // login CSRF too: no cookie needed to be refused
    assert.strictEqual((await app.inject({ method: 'POST', url: '/login', headers: { origin: 'https://evil.example' }, payload: { email: 'alice@example.com', password: 'a-real-password-123' } })).statusCode, 403);
    // the same-origin browser flow, and non-browser clients (no Origin/Sec-Fetch-Site), still work
    assert.strictEqual((await post({ origin: 'https://dashboard.example.com', 'sec-fetch-site': 'same-origin' })).statusCode, 200);
    assert.strictEqual((await post({})).statusCode, 200);
    // reads are never blocked by the check
    assert.strictEqual((await app.inject({ method: 'GET', url: '/api/account', cookies, headers: { origin: 'https://evil.example' } })).statusCode, 200);
    // and the machine connector (Bearer token, no cookie) is exempt
    assert.notStrictEqual((await app.inject({ method: 'POST', url: '/connector/whoami', headers: { origin: 'https://evil.example', authorization: 'Bearer nope' } })).statusCode, 403);
  } finally { await app.close(); await db.destroy(); }
});

// ---- 5. limits ----
test('SECURITY: request bodies above the limit are refused (413); the limit is 1 MB', async () => {
  assert.strictEqual(BODY_LIMIT, 1024 * 1024);
  const { app, db } = await injectApp();
  try {
    const big = await app.inject({ method: 'POST', url: '/login', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(BODY_LIMIT + 10) }) });
    assert.strictEqual(big.statusCode, 413);
  } finally { await app.close(); await db.destroy(); }
});

test('SECURITY: a WebSocket frame above maxPayload is refused and the connection closed (1009)', async () => {
  const ctx = await bootApp();
  try {
    const code = await new Promise((resolve, reject) => {
      const ws = new WebSocket(ctx.url.replace(/^http/, 'ws') + '/connector/ws');
      const t = setTimeout(() => reject(new Error('socket not closed')), 8000);
      ws.addEventListener('open', () => ws.send('x'.repeat(11 * 1024 * 1024)));
      ws.addEventListener('close', (ev) => { clearTimeout(t); resolve(ev.code); });
      ws.addEventListener('error', () => {});
    });
    assert.strictEqual(code, 1009);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('SECURITY: password-reset confirm, verification resend and email verification are rate-limited', async () => {
  const { app, db } = await injectApp();
  try {
    const r = await signup(app);
    const cookies = { spf_session: r.cookies.find((c) => c.name === 'spf_session').value };
    let last;
    for (let i = 0; i < 11; i++) last = await app.inject({ method: 'POST', url: '/password-reset/confirm', payload: { token: 'spf_nope', newPassword: 'a-brand-new-password-1' } });
    assert.strictEqual(last.statusCode, 429);
    for (let i = 0; i < 6; i++) last = await app.inject({ method: 'POST', url: '/account/resend-verification', cookies });
    assert.strictEqual(last.statusCode, 429);
    for (let i = 0; i < 31; i++) last = await app.inject({ method: 'GET', url: '/verify-email/spf_nope' });
    assert.strictEqual(last.statusCode, 429);
  } finally { await app.close(); await db.destroy(); }
});

// ---- 6. enumeration / timing ----
test('SECURITY: login for an unknown email does the same argon2 work and gives the same response as a wrong password', async () => {
  const { app, db } = await injectApp();
  const realVerify = argon2.verify; let verifies = 0;
  try {
    await signup(app);
    argon2.verify = (...a) => { verifies++; return realVerify(...a); };
    const wrong = await app.inject({ method: 'POST', url: '/login', payload: { email: 'alice@example.com', password: 'not-the-password-1' } });
    const wrongVerifies = verifies; verifies = 0;
    const unknown = await app.inject({ method: 'POST', url: '/login', payload: { email: 'nobody@example.com', password: 'not-the-password-1' } });
    assert.strictEqual(verifies, 1); assert.strictEqual(wrongVerifies, 1);
    assert.strictEqual(unknown.statusCode, wrong.statusCode); assert.strictEqual(unknown.body, wrong.body);
    // non-string password: same path, same answer
    const weird = await app.inject({ method: 'POST', url: '/login', payload: { email: 'nobody@example.com', password: { $ne: 1 } } });
    assert.strictEqual(weird.statusCode, 401); assert.strictEqual(weird.body, wrong.body);
  } finally { argon2.verify = realVerify; await app.close(); await db.destroy(); }
});

test('SECURITY: login timing for an unknown email is comparable to a wrong password (no fast path)', async () => {
  const { app, db } = await injectApp();
  try {
    await signup(app);
    await app.inject({ method: 'POST', url: '/login', payload: { email: 'warm@example.com', password: 'warm-up-password-1' } }); // lazily builds the dummy hash
    const time = async (email) => { const t = process.hrtime.bigint(); await app.inject({ method: 'POST', url: '/login', payload: { email, password: 'not-the-password-1' } }); return Number(process.hrtime.bigint() - t) / 1e6; };
    const wrong = [], unknown = [];
    for (let i = 0; i < 3; i++) { wrong.push(await time('alice@example.com')); unknown.push(await time('nobody@example.com')); }
    const med = (xs) => xs.sort((a, b) => a - b)[1];
    assert.ok(med(unknown) > med(wrong) * 0.4, `unknown ${med(unknown).toFixed(1)}ms vs wrong ${med(wrong).toFixed(1)}ms`);
  } finally { await app.close(); await db.destroy(); }
});

test('SECURITY: password-reset request answers identically (body and speed) whether or not the email exists, even when mail sending is slow', async () => {
  const emailer = fakeEmailer();
  const origSend = emailer.sendPasswordResetEmail;
  emailer.sendPasswordResetEmail = async (...a) => { await new Promise((r) => setTimeout(r, 400)); return origSend(...a); };
  const { app, db } = await injectApp({ emailer });
  try {
    await signup(app);
    const timed = async (email) => { const t = Date.now(); const r = await app.inject({ method: 'POST', url: '/password-reset/request', payload: { email } }); return { ms: Date.now() - t, r }; };
    const known = await timed('alice@example.com');
    const unknown = await timed('nobody@example.com');
    assert.strictEqual(known.r.statusCode, 200); assert.strictEqual(known.r.body, unknown.r.body);
    assert.ok(known.ms < 300, `the reply must not wait for the mail (took ${known.ms}ms)`);
    for (let i = 0; i < 100 && !emailer.sent.some((m) => m.kind === 'reset'); i++) await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(emailer.sent.filter((m) => m.kind === 'reset').length, 1, 'the mail is still sent');
  } finally { await app.close(); await db.destroy(); }
});

// ---- 11. logger ----
test('structured logger redacts authorization/cookie headers and masks tokens in logged URLs', async () => {
  const lines = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(chunk.toString()); cb(); } });
  const { app, db } = await injectApp({ logger: { level: 'info', stream } });
  try {
    app.log.info({ req: { headers: { authorization: 'Bearer SUPERSECRET1', cookie: 'spf_session=SUPERSECRET2' } } }, 'probe');
    await app.inject({ method: 'GET', url: '/password-reset/spf_RESETTOKEN123', headers: { cookie: 'spf_session=SUPERSECRET3', authorization: 'Bearer SUPERSECRET4' } });
    const out = lines.join('');
    assert.ok(out.includes('probe'));
    assert.ok(out.includes('"incoming request"'), 'requests are logged');
    for (const secret of ['SUPERSECRET1', 'SUPERSECRET2', 'SUPERSECRET3', 'SUPERSECRET4', 'RESETTOKEN123']) assert.ok(!out.includes(secret), `${secret} leaked into the logs`);
  } finally { await app.close(); await db.destroy(); }
});
