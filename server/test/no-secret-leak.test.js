'use strict';
// A stored API key is shown nowhere after it is entered: not in any API response, not in any page, not in a log line, not in a
// database column other than its sealed envelope, not in an audit entry. The one place it is meant to travel is the op frame
// to the machine that runs the agent.
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { test } = require('node:test');
const assert = require('node:assert');
const { Writable } = require('node:stream');
const { boot, member, online, post, put, del, addKey, SECRET, json } = require('./helpers/accounts');

const R = (db) => db.SYSTEM_ROLE_IDS;

test('the key appears only in the op frame to the machine: not in responses, pages, logs, the database or the audit log', async () => {
  const lines = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
  const ctx = await boot({ logger: { level: 'trace', stream } });
  const bodies = [];
  const seen = async (res) => { const text = await res.clone().text(); bodies.push(text); return res; };
  const call = async (who, path, o) => seen(await who.fetch(path, o));
  try {
    const m = await online(ctx);
    const editor = await member(ctx, 'editor-leak@example.com');
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);

    // The whole life of a key.
    const created = await seen(await post(ctx, '/api/accounts', { agent: 'claude', kind: 'api_key', label: 'Leaky?', apiKey: SECRET }));
    const id = (await created.json()).account.id;
    await call(ctx, '/api/connections');
    await call(editor, '/api/connections');
    await seen(await post(ctx, `/api/accounts/${id}/share`, { projectId: m.serverId }));
    await call(ctx, '/api/connections');
    await call(editor, '/api/connections');
    for (const path of ['/connections', `/projects/${m.serverId}/audit`, '/projects', `/projects/${m.serverId}/members`, '/account', '/roles', '/api/hub/projects', `/api/projects/${m.serverId}/members`, `/api/projects/${m.serverId}/audit`, `/api/project?p=${m.serverId}`]) await call(ctx, path);
    await seen(await put(ctx, `/api/projects/${m.serverId}/account-preference`, { accountId: id }));
    // Runs by two members (the machine receives the key), a refused run, a failed key.
    await seen(await post(ctx, `/api/run?p=${m.serverId}`, { prompt: 'go' }));
    await seen(await post(editor, `/api/run?p=${m.serverId}`, { prompt: 'go' }));
    await ctx.db.setForbidPersonal(m.serverId, true);
    await ctx.db.unshareAccount(m.serverId, id);
    await seen(await post(editor, `/api/run?p=${m.serverId}`, { prompt: 'go' }));
    await ctx.db.knex('agent_accounts').where({ id }).update({ secret_ciphertext: 'v1.deadbeef.AAAA.BBBB.CCCC' });
    await ctx.db.shareAccount(m.serverId, id, ctx.ownerUserId);
    await seen(await post(ctx, `/api/run?p=${m.serverId}`, { prompt: 'go' }));
    // Hostile log calls and a key in a URL, a header and a body field the server has no use for.
    ctx.app.log.info({ apiKey: SECRET, nested: { token: SECRET, fine: 1 } }, `a message with ${SECRET} in it`);
    ctx.app.log.error(new Error(`boom ${SECRET}`), `failed ${SECRET}`);
    await call(ctx, `/api/connections?key=${SECRET}`, { headers: { Authorization: `Bearer ${SECRET}`, 'X-Api-Key': SECRET } });
    await seen(await post(ctx, '/api/accounts', { agent: 'claude', kind: 'api_key', label: SECRET, apiKey: 'tiny', extra: SECRET }));
    await seen(await del(ctx, `/api/accounts/${id}`));

    // 1. the machine got the key exactly where it should have.
    const keyed = m.ops().filter((f) => f.account && f.account.secret === SECRET);
    assert.strictEqual(keyed.length, 2, 'two runs, two frames to the machine');
    assert.ok(m.ops().filter((f) => !keyed.includes(f)).every((f) => !JSON.stringify(f).includes(SECRET)));

    // 2. no response or page the browser got.
    bodies.forEach((b, i) => assert.ok(!b.includes(SECRET), `response #${i} carried the key`));
    // 3. no log line.
    const logs = lines.join('');
    assert.ok(logs.length > 500, 'something was logged');
    assert.ok(!logs.includes(SECRET), 'a log line carried the key');
    assert.ok(!/sk-ant-api03/.test(logs));
    // 4. no database column but the sealed envelope; and that column does not hold it either.
    const tables = (await ctx.db.knex.raw("select name from sqlite_master where type='table' and name not like 'knex_%' and name not like 'sqlite_%'")).map((r) => r.name);
    assert.ok(tables.includes('agent_accounts') && tables.includes('audit_log'));
    for (const t of tables) assert.ok(!JSON.stringify(await ctx.db.knex(t)).includes(SECRET), `table ${t}`);
    // 5. no audit entry (also checked by the table dump above, kept explicit).
    assert.ok(!JSON.stringify((await ctx.db.listAudit({ limit: 200 })).entries).includes(SECRET));
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('the sealed column is the only place the key is held, and it holds an envelope the key cannot be read out of', async () => {
  const ctx = await boot();
  try {
    const { body } = await addKey(ctx);
    const row = await ctx.db.knex('agent_accounts').where({ id: body.account.id }).first();
    for (const [col, value] of Object.entries(row)) {
      if (col === 'secret_ciphertext') { assert.match(value, /^v1\.[0-9a-f]{8}\./); continue; }
      assert.ok(!String(value).includes(SECRET), col);
    }
    assert.strictEqual(Buffer.from(row.secret_ciphertext.split('.')[4], 'base64url').includes(Buffer.from(SECRET)), false);
    // The model has no way to read it other than by asking for the envelope on purpose.
    assert.ok(!('secret_ciphertext' in (await ctx.db.findAccount(body.account.id))));
    assert.ok((await ctx.db.listAccountsForOwner(ctx.ownerUserId)).every((a) => !('secret_ciphertext' in a)));
    assert.ok((await ctx.db.listSharedAccounts('anything')).every((a) => !('secret_ciphertext' in a)));
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});
