'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { bootApp, json } = require('./helpers/boot');
const { feed } = require('./helpers/feed');

test('SECURITY: a reply is only accepted from the machine the op was sent to; request ids are unguessable', async () => {
  const { app, db, machine, authedFetch, ownerUserId } = await bootApp();
  try {
    const sockA = await feed(app, machine, [{ type: 'hello', machineName: 'laptop', projects: [{ localId: 'aaaaaa', name: 'Alpha', kind: 'spectoflow', stats: null }] }]);
    const serverId = (await (await authedFetch('/api/hub/projects')).json()).projects[0].id;
    // A second, unrelated machine (any connected machine could do this).
    const evil = db.createMachine('evil', ownerUserId); await evil.ready;
    await feed(app, evil, []);
    const pendingRes = authedFetch(`/api/task?p=${serverId}`, { method: 'POST', ...json({ title: 'hi' }) });
    await new Promise((r) => setTimeout(r, 50));
    const op = sockA.sent.find((f) => f.type === 'op');
    assert.ok(op);
    assert.match(String(op.reqId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'reqId is a random UUID, not a counter');
    // The other machine answers with the right reqId — must be ignored.
    await app.relay.onFrame(evil.id, { type: 'reply', reqId: op.reqId, result: { spoofed: true } });
    // The real machine answers afterwards — that is the response the browser must get.
    await app.relay.onFrame(machine.id, { type: 'reply', reqId: op.reqId, result: { genuine: true } });
    const res = await pendingRes;
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(await res.json(), { genuine: true });
  } finally { await app.close(); await db.destroy(); }
});
