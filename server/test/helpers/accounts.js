'use strict';
/* Shared setup of the agent-account, audit and relay-account tests (D85). */
const { bootApp, loginCookie, json } = require('./boot');
const { createVault, generateKey } = require('../../src/vault');

// A recognisable fake key: every "no secret in X" test greps for it.
const SECRET = 'sk-ant-api03-FAKE-test-key-0123456789abcdef';
const OTHER_SECRET = 'sk-ant-api03-FAKE-other-key-9876543210fedcba';

// `vault: null` boots a server with no vault key (an instance that never configured one).
async function boot(opts = {}) {
  const { vault: given, ...rest } = opts;
  const vault = given === null ? undefined : (given || createVault({ key: generateKey() }));
  const ctx = await bootApp({ ...rest, vault });
  ctx.vault = ctx.app.vault;
  ctx.fetch = ctx.authedFetch; ctx.id = ctx.ownerUserId; // ctx itself is also "the owner", like a member() result
  return ctx;
}
// A second signed-in account.
async function member(ctx, email) {
  const u = await ctx.db.createUser(email, 'a-real-password-123');
  const cookie = await loginCookie(ctx.url, email);
  return { id: u.id, email, fetch: (p, o = {}) => fetch(ctx.url + p, { ...o, headers: Object.assign({}, o.headers, { Cookie: cookie }) }) };
}
// A published project on the owner's machine (ctx.machine), the owner as its Owner member.
async function project(ctx, { name = 'Alpha', localId = 'aaaaaa', agent } = {}) {
  const row = await ctx.db.upsertProject({ machineId: ctx.machine.id, localId, name, kind: 'spectoflow' });
  await ctx.db.setPublished(row.id, true);
  await ctx.db.addProjectMember(row.id, ctx.ownerUserId, ctx.db.SYSTEM_ROLE_IDS.OWNER);
  if (agent) await ctx.db.saveSnapshot(row.id, { config: { agent } });
  return row;
}
// The owner's machine comes online with one project, as the connector's `hello` + `snapshot` would announce it, and answers
// every op it is sent (`reply(frame)` → { result } | { error }). → { serverId, sock, ops() } — ops() lists the op frames received.
async function online(ctx, { agent = 'claude', reply } = {}) {
  const { feed } = require('./feed');
  const sock = await feed(ctx.app, ctx.machine, [
    { type: 'hello', machineName: 'laptop', projects: [{ localId: 'aaaaaa', name: 'Alpha', kind: 'spectoflow', stats: null }] },
    { type: 'snapshot', p: 'aaaaaa', project: { config: { agent } } },
  ]);
  const original = sock.send;
  sock.send = (s) => {
    original(s);
    const f = JSON.parse(s);
    if (f.type === 'op') setImmediate(() => ctx.app.relay.onFrame(ctx.machine.id, { type: 'reply', reqId: f.reqId, ...(reply ? reply(f) : { result: { ok: true } }) }));
  };
  const serverId = (await ctx.db.listPublishedByMachine(ctx.machine.id))[0].id;
  return { serverId, sock, ops: () => sock.sent.filter((f) => f.type === 'op') };
}
const post = (who, path, body) => who.fetch(path, { method: 'POST', ...json(body) });
const put = (who, path, body) => who.fetch(path, { method: 'PUT', ...json(body) });
const del = (who, path) => who.fetch(path, { method: 'DELETE' });
async function addKey(who, extra = {}) {
  const r = await post(who, '/api/accounts', { agent: 'claude', kind: 'api_key', label: 'Work key', apiKey: SECRET, ...extra });
  return { status: r.status, body: await r.json() };
}
async function audit(ctx, filter = {}) { return (await ctx.db.listAudit({ limit: 200, ...filter })).entries; }

module.exports = { boot, member, project, online, post, put, del, addKey, audit, SECRET, OTHER_SECRET, json };
