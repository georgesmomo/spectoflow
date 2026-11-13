'use strict';
// Delivering from the online dashboard (D86): the relay carries `deliver.run`, gated by project.deliver and nothing else, with the
// actor on the frame and an audit entry. What may be delivered (an ssh environment, or compose on a runner, with remote runs on)
// is the machine's decision (test/remote-deliver.test.js on the hub side).
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { test } = require('node:test');
const assert = require('node:assert');
const { boot, member, online, post, audit } = require('./helpers/accounts');

const R = (db) => db.SYSTEM_ROLE_IDS;
const role = (ctx, name, permissionKeys) => ctx.db.createRole({ scope: 'project', ownerUserId: ctx.ownerUserId, name, permissionKeys });
const deliver = (who, serverId, env = 'vps') => post(who, `/api/deliver?p=${serverId}`, { env });

test('deliver.run needs project.deliver: not write, not run_agents; Owner and Admin hold it, an Editor and a Viewer do not', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx, { reply: () => ({ result: { started: true, env: 'vps' } }) });
    const who = async (email, roleId) => { const u = await member(ctx, email); await ctx.db.addProjectMember(m.serverId, u.id, roleId); return u; };
    const editor = await who('editor@example.com', R(ctx.db).EDITOR);
    const viewer = await who('viewer@example.com', R(ctx.db).VIEWER);
    const admin = await who('admin@example.com', R(ctx.db).ADMIN);
    const writer = await who('writer@example.com', (await role(ctx, 'Writer', ['project.read', 'project.write', 'project.run_agents'])).id);
    const deployer = await who('deployer@example.com', (await role(ctx, 'Deployer', ['project.read', 'project.deliver'])).id);
    for (const [name, u] of [['editor', editor], ['viewer', viewer], ['writer (write + run_agents)', writer]]) assert.strictEqual((await deliver(u, m.serverId)).status, 403, name);
    assert.strictEqual(m.ops().filter((f) => f.op === 'deliver.run').length, 0, 'nothing reached the machine');
    for (const [name, u] of [['owner', ctx], ['admin', admin], ['a role with only deliver', deployer]]) {
      const r = await deliver(u, m.serverId);
      assert.strictEqual(r.status, 200, name);
      assert.deepStrictEqual(await r.json(), { started: true, env: 'vps' });
    }
    // A non-member does not learn the project exists.
    const stranger = await member(ctx, 'stranger@example.com');
    assert.strictEqual((await deliver(stranger, m.serverId)).status, 404);
    // The frame: the op, its argument, the actor — and no account or repository credential.
    const frame = m.ops().filter((f) => f.op === 'deliver.run').at(-1);
    assert.deepStrictEqual(frame.args, { env: 'vps' });
    assert.deepStrictEqual(frame.actor, { userId: deployer.id });
    assert.strictEqual(frame.account, undefined);
    assert.strictEqual(frame.repo, undefined);
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});

test('every delivery is audited with who started it and which environment, and a refusal by the machine is recorded with its status', async () => {
  const ctx = await boot();
  try {
    let refuse = false;
    const m = await online(ctx, { reply: () => (refuse ? { error: { status: 403, message: '"local" is a compose environment: it can only be delivered ...' } } : { result: { started: true, env: 'vps' } }) });
    assert.strictEqual((await deliver(ctx, m.serverId, 'vps')).status, 200);
    refuse = true;
    const refused = await deliver(ctx, m.serverId, 'local');
    assert.strictEqual(refused.status, 403);
    assert.match((await refused.json()).error, /compose environment/);
    const entries = (await audit(ctx, { action: 'op.deliver.run' })).reverse();
    assert.deepStrictEqual(entries.map((e) => [e.actor.id, e.target, e.detail.status]), [[ctx.ownerUserId, 'vps', 200], [ctx.ownerUserId, 'local', 403]]);
    assert.ok(entries.every((e) => e.projectId === m.serverId));
  } finally { await ctx.app.close(); await ctx.db.destroy(); }
});
