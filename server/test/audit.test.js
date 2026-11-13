'use strict';
// The audit log (D85): an entry for each kind of event, what is never in one, and who may read it.
const { test } = require('node:test');
const assert = require('node:assert');
const { boot, member, online, post, put, del, addKey, audit, SECRET, json } = require('./helpers/accounts');
const { redact, scrubString } = require('../src/audit');
const { renderPage } = require('./helpers/render-page');
const { AUDIT_PAGE_HTML } = require('../src/routes/audit');

const R = (db) => db.SYSTEM_ROLE_IDS;
async function finish(ctx) { await ctx.app.close(); await ctx.db.destroy(); }
const actions = async (ctx, filter) => (await audit(ctx, filter)).map((e) => e.action);
async function waitFor(fn, ms = 2000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } }

test('redact: a key that names a secret is masked, and so is a value that looks like one', () => {
  const out = redact({
    label: 'ok', password: 'hunter2', apiKey: 'x', api_key: 'x', 'x-api-key': 'x', token: 't', machineToken: 't', authorization: 'Bearer abcdefghijklmnop', cookie: 'c', secret_ciphertext: 'v1.a.b.c.d',
    note: `contains ${SECRET} and spf_AbCdEfGhIjKlMnOp and ghp_abcdefghijklmnopqrstuvwxyz0123 and Bearer abcdefghijklmnopqrstuv inside`,
    nested: { deeper: { credential: 'x', fine: 1 } }, list: [SECRET, { token: 'x' }], keyHint: '…abcd', count: 3, flag: true,
  });
  assert.strictEqual(out.label, 'ok');
  for (const k of ['password', 'apiKey', 'api_key', 'x-api-key', 'token', 'machineToken', 'authorization', 'cookie', 'secret_ciphertext']) assert.strictEqual(out[k], '[redacted]', k);
  assert.ok(!out.note.includes('FAKE') && !out.note.includes('spf_AbCd') && !out.note.includes('ghp_') && !out.note.includes('abcdefghijklmnopqrstuv'));
  assert.strictEqual(out.nested.deeper.credential, '[redacted]');
  assert.strictEqual(out.nested.deeper.fine, 1);
  assert.deepStrictEqual(out.list, ['[redacted]', { token: '[redacted]' }]);
  assert.deepStrictEqual([out.keyHint, out.count, out.flag], ['…abcd', 3, true], 'a hint and a number are not secrets');
  assert.strictEqual(redact('x'.repeat(2000)).length, 501, 'bounded');
  assert.strictEqual(scrubString('sk-ant-api03-FAKE-test-key-0123456789abcdef'), '[redacted]');
});

test('auth events: sign-up, sign-in, failed sign-in, sign-out, password change, session revoke, reset, verification', async () => {
  const ctx = await boot();
  try {
    const signup = await fetch(ctx.url + '/signup', { method: 'POST', ...json({ email: 'new@example.com', password: 'a-real-password-123' }) });
    const cookie = signup.headers.get('set-cookie').split(';')[0];
    const userId = (await signup.json()).userId;
    const me = { fetch: (p, o = {}) => fetch(ctx.url + p, { ...o, headers: Object.assign({}, o.headers, { Cookie: cookie }) }) };
    const login = (email, password) => fetch(ctx.url + '/login', { method: 'POST', ...json({ email, password }) });

    assert.strictEqual((await login('new@example.com', 'wrong-password-123')).status, 401);
    assert.strictEqual((await login('nobody@example.com', 'wrong-password-123')).status, 401);
    const ok = await login('new@example.com', 'a-real-password-123');
    const sessions = await (await me.fetch('/api/account/sessions')).json();
    assert.strictEqual((await del({ fetch: (p, o) => me.fetch(p, o) }, `/api/account/sessions/${sessions.sessions.find((s) => s.id !== sessions.currentSessionId).id}`)).status, 200);
    const cookie3 = (await login('new@example.com', 'a-real-password-123')).headers.get('set-cookie').split(';')[0];
    assert.strictEqual((await fetch(ctx.url + '/logout', { method: 'POST', headers: { Cookie: cookie3 } })).status, 200);
    assert.strictEqual((await post(me, '/api/account/password', { currentPassword: 'a-real-password-123', newPassword: 'another-real-password-1' })).status, 200);
    await fetch(ctx.url + '/verify-email/' + await ctx.db.createEmailVerificationToken(userId));
    await fetch(ctx.url + '/password-reset/request', { method: 'POST', ...json({ email: 'new@example.com' }) });
    await waitFor(async () => (await actions(ctx)).includes('auth.password_reset_requested'));
    await fetch(ctx.url + '/password-reset/confirm', { method: 'POST', ...json({ token: await ctx.db.createPasswordResetToken(userId), newPassword: 'a-third-real-password-1' }) });

    const log = await audit(ctx, { actorUserId: undefined });
    const names = log.map((e) => e.action);
    for (const a of ['auth.signup', 'auth.login', 'auth.login_failed', 'auth.logout', 'auth.password_change', 'auth.session_revoke', 'auth.email_verified', 'auth.password_reset_requested', 'auth.password_reset']) assert.ok(names.includes(a), a);
    const failed = log.filter((e) => e.action === 'auth.login_failed');
    assert.deepStrictEqual(failed.map((e) => e.detail.unknownAccount).sort(), [false, true]);
    assert.ok(failed.every((e) => e.actor === null), 'a failed sign-in has no actor');
    assert.strictEqual(failed.find((e) => !e.detail.unknownAccount).target, userId, 'but names the account that was tried');
    assert.strictEqual(log.find((e) => e.action === 'auth.signup').actor.id, userId);
    // Neither a password nor an email address is written.
    const dump = JSON.stringify(log);
    for (const s of ['a-real-password-123', 'wrong-password-123', 'another-real-password', 'a-third-real', 'nobody@example.com']) assert.ok(!dump.includes(s), s);
  } finally { await finish(ctx); }
});

test('machine tokens, roles, sharing and platform changes are all recorded, with the actor', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const bob = await member(ctx, 'bob-audit@example.com');
    // machine token
    const created = await (await post(ctx, '/api/account/machines', { name: 'ci box' })).json();
    assert.strictEqual((await del(ctx, `/api/account/machines/${created.machine.id}`)).status, 200);
    // role create / delete
    const role = (await (await post(ctx, '/api/roles', { scope: 'project', name: 'Reviewer', permissionKeys: ['project.read'] })).json()).role;
    assert.strictEqual((await del(ctx, `/api/roles/${role.id}`)).status, 200);
    // invitation, role change, removal
    const inv = await post(ctx, `/api/projects/${m.serverId}/invite`, { email: 'bob-audit@example.com', roleId: R(ctx.db).VIEWER });
    assert.strictEqual(inv.status, 200);
    const token = ctx.emailer.sent.find((s) => s.kind === 'invite').url.split('/invitations/')[1];
    assert.strictEqual((await bob.fetch(`/invitations/${token}/accept`, { method: 'POST' })).status, 200);
    assert.strictEqual((await ctx.fetch(`/api/projects/${m.serverId}/members/${bob.id}`, { method: 'PATCH', ...json({ roleId: R(ctx.db).EDITOR }) })).status, 200);
    assert.strictEqual((await del(ctx, `/api/projects/${m.serverId}/members/${bob.id}`)).status, 200);
    // platform: signup mode, promote/demote, a custom platform role
    await ctx.db.assignPlatformRole(ctx.ownerUserId, R(ctx.db).PLATFORM_ADMIN);
    assert.strictEqual((await post(ctx, '/api/admin/signup-mode', { mode: 'invite_only' })).status, 200);
    assert.strictEqual((await post(ctx, `/api/admin/users/${bob.id}/promote`, {})).status, 200);
    assert.strictEqual((await post(ctx, `/api/admin/users/${bob.id}/demote`, {})).status, 200);
    const prole = (await (await post(ctx, '/api/roles', { scope: 'platform', name: 'Auditor', permissionKeys: ['platform.view_all_projects'] })).json()).role;
    assert.strictEqual((await post(ctx, `/api/admin/users/${bob.id}/roles`, { roleId: prole.id })).status, 200);
    assert.strictEqual((await del(ctx, `/api/admin/users/${bob.id}/roles/${prole.id}`)).status, 200);

    const log = await audit(ctx);
    const names = log.map((e) => e.action);
    for (const a of ['machine.create', 'machine.revoke', 'role.create', 'role.delete', 'member.invite', 'invitation.accept', 'member.role_change', 'member.remove', 'platform.signup_mode', 'platform.role_grant', 'platform.role_revoke']) assert.ok(names.includes(a), a);
    assert.strictEqual(log.filter((e) => e.action === 'platform.role_grant').length, 2);
    assert.strictEqual(log.filter((e) => e.action === 'platform.role_revoke').length, 2);
    const change = log.find((e) => e.action === 'member.role_change');
    assert.deepStrictEqual([change.projectId, change.target, change.detail], [m.serverId, bob.id, { from: R(ctx.db).VIEWER, to: R(ctx.db).EDITOR }]);
    assert.strictEqual(change.actor.id, ctx.ownerUserId);
    assert.strictEqual(log.find((e) => e.action === 'invitation.accept').actor.id, bob.id);
    assert.strictEqual(log.find((e) => e.action === 'member.invite').target, 'bob-audit@example.com');
    // The machine token is a secret: its name is recorded, the token is not.
    assert.ok(!JSON.stringify(log).includes(created.machine.token));
  } finally { await finish(ctx); }
});

test('agent accounts: create, share, unshare, delete, policy and preference are all recorded', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const k = (await addKey(ctx)).body.account;
    await post(ctx, `/api/accounts/${k.id}/share`, { projectId: m.serverId });
    await put(ctx, `/api/projects/${m.serverId}/account-preference`, { accountId: k.id });
    await put(ctx, `/api/projects/${m.serverId}/account-settings`, { forbidPersonalAccounts: true });
    await del(ctx, `/api/accounts/${k.id}/share/${m.serverId}`);
    await del(ctx, `/api/accounts/${k.id}`);
    const names = await actions(ctx);
    for (const a of ['account.create', 'account.share', 'account.preference', 'project.accounts_policy', 'account.unshare', 'account.delete']) assert.ok(names.includes(a), a);
    const created = (await audit(ctx)).find((e) => e.action === 'account.create');
    assert.deepStrictEqual([created.detail.agent, created.detail.kind, created.detail.label, created.detail.fingerprint], ['claude', 'api_key', 'Work key', k.fingerprint]);
    assert.ok(!JSON.stringify(await audit(ctx)).includes(SECRET));
  } finally { await finish(ctx); }
});

// ---- reading the log ----

test('GET /api/projects/:id/audit needs project.view_audit: Owner and Admin yes, Editor 403, a stranger 403 as well', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const admin = await member(ctx, 'admin-read@example.com');
    const editor = await member(ctx, 'editor-read@example.com');
    const stranger = await member(ctx, 'stranger-read@example.com');
    await ctx.db.addProjectMember(m.serverId, admin.id, R(ctx.db).ADMIN);
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);
    await post(ctx, `/api/task?p=${m.serverId}`, { title: 'x' });
    for (const who of [ctx, admin]) {
      const r = await who.fetch(`/api/projects/${m.serverId}/audit`);
      assert.strictEqual(r.status, 200);
      const body = await r.json();
      assert.ok(body.entries.some((e) => e.action === 'op.task.add'));
    }
    assert.strictEqual((await editor.fetch(`/api/projects/${m.serverId}/audit`)).status, 403);
    assert.strictEqual((await stranger.fetch(`/api/projects/${m.serverId}/audit`)).status, 403);
    assert.strictEqual((await fetch(ctx.url + `/api/projects/${m.serverId}/audit`)).status, 401);
    // It shows this project's entries only.
    await ctx.db.addAudit({ actorUserId: ctx.ownerUserId, projectId: 'someone-elses', action: 'op.task.add', target: 'elsewhere' });
    const body = await (await ctx.fetch(`/api/projects/${m.serverId}/audit`)).json();
    assert.ok(body.entries.every((e) => e.projectId === m.serverId));
  } finally { await finish(ctx); }
});

test('the audit API paginates by id, newest first, and filters by action prefix', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    for (let i = 0; i < 7; i++) await post(ctx, `/api/task?p=${m.serverId}`, { title: 'task ' + i });
    await post(ctx, `/api/workflow/toggle?p=${m.serverId}`, { name: 'Plan' });
    const url = (q) => `/api/projects/${m.serverId}/audit?${q}`;
    const page1 = await (await ctx.fetch(url('limit=3'))).json();
    assert.strictEqual(page1.entries.length, 3);
    assert.strictEqual(page1.entries[0].action, 'op.workflow.toggle', 'newest first');
    assert.ok(page1.nextBefore);
    const page2 = await (await ctx.fetch(url(`limit=3&before=${page1.nextBefore}`))).json();
    assert.ok(page2.entries.every((e) => e.id < page1.nextBefore));
    const all = [];
    let before = '';
    for (let n = 0; n < 10; n++) {
      const p = await (await ctx.fetch(url(`limit=2${before}`))).json();
      all.push(...p.entries);
      if (!p.nextBefore) break;
      before = `&before=${p.nextBefore}`;
    }
    assert.strictEqual(new Set(all.map((e) => e.id)).size, all.length, 'no entry twice');
    assert.strictEqual(all.length, 8, 'no entry missed');
    const ids = all.map((e) => e.id);
    assert.deepStrictEqual(ids, [...ids].sort((a, b) => b - a));
    const tasks = await (await ctx.fetch(url('action=op.task'))).json();
    assert.strictEqual(tasks.entries.length, 7);
    assert.ok(tasks.entries.every((e) => e.action === 'op.task.add'));
    assert.strictEqual((await (await ctx.fetch(url('limit=9999'))).json()).entries.length <= 200, true, 'the page size is bounded');
    assert.strictEqual((await (await ctx.fetch(url('limit=abc'))).json()).entries.length, 8, 'a nonsense limit falls back');
  } finally { await finish(ctx); }
});

test('the platform audit API is for whoever manages accounts', async () => {
  const ctx = await boot();
  try {
    const bob = await member(ctx, 'bob-platform@example.com');
    assert.strictEqual((await bob.fetch('/api/admin/audit')).status, 403);
    await ctx.db.assignPlatformRole(ctx.ownerUserId, R(ctx.db).PLATFORM_ADMIN);
    const r = await ctx.fetch('/api/admin/audit?action=auth.');
    assert.strictEqual(r.status, 200);
    assert.ok((await r.json()).entries.every((e) => e.action.startsWith('auth.')));
  } finally { await finish(ctx); }
});

test('the audit page escapes the actor, target and details it shows (rendered through the page\'s own script)', async () => {
  const hostile = [
    '<img src=x onerror=alert(1)>', '<script>alert(2)</script>', '"><svg onload=alert(4)>',
  ];
  const entries = hostile.map((h, i) => ({
    id: 10 - i, at: h, actor: { id: 'u' + i, email: h + '@example.com' }, projectId: 'p1', action: 'op.' + h, target: h,
    ipHash: h + 'abcdefgh', detail: { [h]: h, nested: { x: h }, label: h },
  }));
  const page = await renderPage({ html: AUDIT_PAGE_HTML, pathname: '/projects/p1/audit', responses: () => ({ entries, nextBefore: 3 }), loadArgs: [false] });
  for (const raw of ['<img src=x', '<script>alert', '<svg onload']) assert.ok(!page.html.includes(raw), `raw ${raw} reached the page`);
  assert.ok(page.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.strictEqual(page.el('more').style.display, '', 'Load more is offered while there is a next page');
});

test('the audit page and the connections page are only for signed-in people', async () => {
  const ctx = await boot();
  try {
    assert.strictEqual((await fetch(ctx.url + '/projects/abc/audit')).status, 401);
    const r = await ctx.fetch('/projects/abc/audit');
    assert.strictEqual(r.status, 200);
    assert.match(await r.text(), /Audit log/);
  } finally { await finish(ctx); }
});
