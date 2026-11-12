'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { bootApp, loginCookie } = require('./helpers/boot');

// Connects like a real machine: opens the WebSocket, sends `auth`, resolves once `auth-ok` arrives.
function connectMachine(url, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.replace(/^http/, 'ws') + '/connector/ws');
    const closed = new Promise((res) => ws.addEventListener('close', (ev) => res(ev.code)));
    const t = setTimeout(() => reject(new Error('no auth-ok')), 5000);
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.addEventListener('message', (ev) => { if (JSON.parse(String(ev.data)).type === 'auth-ok') { clearTimeout(t); resolve({ ws, closed }); } });
    ws.addEventListener('error', () => {});
  });
}
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} did not happen within ${ms}ms`)), ms))]);

test('SECURITY: revoking a machine token closes its live WebSocket immediately', async () => {
  const ctx = await bootApp();
  try {
    const { ws, closed } = await connectMachine(ctx.url, ctx.machine.token);
    assert.strictEqual(ctx.registry.status(ctx.machine.id).connected, true);
    // Through the account page's own route, as the owner would.
    const r = await ctx.authedFetch(`/api/account/machines/${ctx.machine.id}`, { method: 'DELETE' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(await within(closed, 3000, 'the socket closing'), 4401);
    assert.strictEqual(ctx.registry.status(ctx.machine.id).connected, false);
    assert.notStrictEqual(ws.readyState, 1);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('SECURITY: a token revoked by another process (the CLI) is caught by the periodic re-check', async () => {
  const ctx = await bootApp({ revocationCheckMs: 100 });
  try {
    const { closed } = await connectMachine(ctx.url, ctx.machine.token);
    // Bypass db.revokeMachine (no in-process event), like `node cli.js token revoke` in another process.
    await ctx.db.knex('machines').where({ id: ctx.machine.id }).update({ revoked_at: ctx.db.knex.fn.now() });
    assert.strictEqual(await within(closed, 3000, 'the socket closing'), 4401);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('SECURITY: revoking a session (device revoke, logout, password change) ends its live event stream', async () => {
  const ctx = await bootApp();
  try {
    // A published project the owner can stream.
    const row = await ctx.db.upsertProject({ machineId: ctx.machine.id, localId: 'aaaaaa', name: 'Alpha', kind: 'spectoflow' });
    await ctx.db.setPublished(row.id, true);
    await ctx.db.addProjectMember(row.id, ctx.ownerUserId, ctx.db.SYSTEM_ROLE_IDS.OWNER);

    // A second login (second device) whose cookie we will revoke from the first one.
    const cookie2 = await loginCookie(ctx.url, 'owner@example.com');
    const res = await fetch(ctx.url + `/api/events?p=${row.id}`, { headers: { Cookie: cookie2 } });
    assert.strictEqual(res.status, 200);
    const reader = res.body.getReader();
    await reader.read(); // the `hello` event
    // Revoke that device from the first one, through the account page's own route.
    const { sessions, currentSessionId } = await (await ctx.authedFetch('/api/account/sessions')).json();
    const other = sessions.find((x) => x.id !== currentSessionId);
    assert.ok(other, 'the second device is listed');
    const del = await ctx.authedFetch(`/api/account/sessions/${other.id}`, { method: 'DELETE' });
    assert.strictEqual(del.status, 200);
    const end = await within(reader.read(), 3000, 'the event stream ending');
    assert.strictEqual(end.done, true);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});
