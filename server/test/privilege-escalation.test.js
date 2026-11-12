'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { bootApp, loginCookie, json } = require('./helpers/boot');

async function account(ctx, email) {
  const u = await ctx.db.createUser(email, 'a-real-password-123');
  const cookie = await loginCookie(ctx.url, email);
  return { id: u.id, fetch: (p, o = {}) => fetch(ctx.url + p, { ...o, headers: Object.assign({}, o.headers, { Cookie: cookie }) }) };
}
async function project(ctx) {
  const row = await ctx.db.upsertProject({ machineId: ctx.machine.id, localId: 'aaaaaa', name: 'Alpha', kind: 'spectoflow' });
  await ctx.db.setPublished(row.id, true);
  await ctx.db.addProjectMember(row.id, ctx.ownerUserId, ctx.db.SYSTEM_ROLE_IDS.OWNER);
  return row.id;
}

test('SECURITY: a member holding only manage_members cannot raise their own role or grant a role with more permissions than they hold', async () => {
  const ctx = await bootApp();
  const { db } = ctx;
  try {
    const projectId = await project(ctx);
    // A custom role: read + manage_members only (no write).
    const managerRole = await db.createRole({ scope: 'project', ownerUserId: ctx.ownerUserId, name: 'Manager', permissionKeys: ['project.read', 'project.manage_members'] });
    const manager = await account(ctx, 'manager@example.com');
    const viewer = await account(ctx, 'viewer@example.com');
    await db.addProjectMember(projectId, manager.id, managerRole.id);
    await db.addProjectMember(projectId, viewer.id, db.SYSTEM_ROLE_IDS.VIEWER);
    const patch = (who, userId, roleId) => who.fetch(`/api/projects/${projectId}/members/${userId}`, { method: 'PATCH', ...json({ roleId }) });

    // 1. Raising their own role to Admin/Editor.
    assert.strictEqual((await patch(manager, manager.id, db.SYSTEM_ROLE_IDS.ADMIN)).status, 403);
    assert.strictEqual((await patch(manager, manager.id, db.SYSTEM_ROLE_IDS.EDITOR)).status, 403);
    assert.strictEqual((await db.findMembership(projectId, manager.id)).roleId, managerRole.id);
    // 2. Raising someone else above themselves (a viewer becomes an Admin the manager then controls).
    assert.strictEqual((await patch(manager, viewer.id, db.SYSTEM_ROLE_IDS.ADMIN)).status, 403);
    assert.strictEqual((await patch(manager, viewer.id, db.SYSTEM_ROLE_IDS.EDITOR)).status, 403); // Editor carries project.write
    assert.strictEqual((await db.findMembership(projectId, viewer.id)).roleId, db.SYSTEM_ROLE_IDS.VIEWER);
    // 3. Inviting with a role above their own.
    const inviteAdmin = await manager.fetch(`/api/projects/${projectId}/invite`, { method: 'POST', ...json({ email: 'new@example.com', roleId: db.SYSTEM_ROLE_IDS.ADMIN }) });
    assert.strictEqual(inviteAdmin.status, 403);
    // 4. They can still do what is within their own permissions.
    assert.strictEqual((await patch(manager, viewer.id, managerRole.id)).status, 200);
    const inviteViewer = await manager.fetch(`/api/projects/${projectId}/invite`, { method: 'POST', ...json({ email: 'ok@example.com', roleId: db.SYSTEM_ROLE_IDS.VIEWER }) });
    assert.strictEqual(inviteViewer.status, 200);
    // 5. They cannot demote/remove a member who outranks them.
    const admin = await account(ctx, 'admin@example.com');
    await db.addProjectMember(projectId, admin.id, db.SYSTEM_ROLE_IDS.ADMIN);
    assert.strictEqual((await patch(manager, admin.id, db.SYSTEM_ROLE_IDS.VIEWER)).status, 403);
    assert.strictEqual((await manager.fetch(`/api/projects/${projectId}/members/${admin.id}`, { method: 'DELETE' })).status, 403);
    // The owner (all permissions) is unaffected.
    const ownerPatch = await ctx.authedFetch(`/api/projects/${projectId}/members/${admin.id}`, { method: 'PATCH', ...json({ roleId: db.SYSTEM_ROLE_IDS.EDITOR }) });
    assert.strictEqual(ownerPatch.status, 200);
  } finally { await ctx.app.close(); await db.destroy(); }
});

test('SECURITY: platform.manage_users alone cannot grant, revoke, promote or demote Platform Admin', async () => {
  const ctx = await bootApp();
  const { db } = ctx;
  try {
    // A platform role with manage_users only, held by "clerk".
    const role = await db.createRole({ scope: 'platform', ownerUserId: ctx.ownerUserId, name: 'Clerk', permissionKeys: ['platform.manage_users'] });
    const clerk = await account(ctx, 'clerk@example.com');
    await db.assignPlatformRole(clerk.id, role.id);
    const realAdmin = await account(ctx, 'realadmin@example.com');
    await db.assignPlatformRole(realAdmin.id, db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN);
    const victim = await account(ctx, 'victim@example.com');

    // Self-promotion through every path must be refused.
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${clerk.id}/promote`, { method: 'POST' })).status, 403);
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${clerk.id}/roles`, { method: 'POST', ...json({ roleId: db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN }) })).status, 400);
    assert.strictEqual(await db.isPlatformAdmin(clerk.id), false);
    // Nor can the clerk strip an admin.
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${realAdmin.id}/demote`, { method: 'POST' })).status, 403);
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${realAdmin.id}/roles/${db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN}`, { method: 'DELETE' })).status, 400);
    assert.strictEqual(await db.isPlatformAdmin(realAdmin.id), true);
    // A custom role with more permissions than the clerk holds cannot be granted by the clerk, even to themselves.
    const bigRole = await db.createRole({ scope: 'platform', ownerUserId: ctx.ownerUserId, name: 'Big', permissionKeys: ['platform.manage_users', 'platform.manage_signup', 'platform.view_all_projects'] });
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${clerk.id}/roles`, { method: 'POST', ...json({ roleId: bigRole.id }) })).status, 403);
    assert.strictEqual(await db.hasPlatformPermission(clerk.id, 'platform.manage_signup'), false);
    // ...and a platform role can't be minted with permissions the creator doesn't hold.
    const minted = await clerk.fetch('/api/roles', { method: 'POST', ...json({ scope: 'platform', name: 'x', permissionKeys: ['platform.manage_signup'] }) });
    assert.strictEqual(minted.status, 403);
    // The legitimate paths still work: a real Platform Admin promotes; the clerk can grant a role within its own permissions.
    const adminCookie = await loginCookie(ctx.url, 'realadmin@example.com');
    const promote = await fetch(ctx.url + `/api/admin/users/${victim.id}/promote`, { method: 'POST', headers: { Cookie: adminCookie } });
    assert.strictEqual(promote.status, 200);
    assert.strictEqual(await db.isPlatformAdmin(victim.id), true);
    const other = await account(ctx, 'other@example.com');
    assert.strictEqual((await clerk.fetch(`/api/admin/users/${other.id}/roles`, { method: 'POST', ...json({ roleId: role.id }) })).status, 200);
  } finally { await ctx.app.close(); await db.destroy(); }
});
