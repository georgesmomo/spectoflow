'use strict';
// Migration 0011 adds the fine project permissions. Nothing that worked before may stop working: a database that already holds
// custom roles and members is brought up to 0010, populated, then migrated.
const { test } = require('node:test');
const assert = require('node:assert');
const { createDb } = require('../src/db');

const NEW = ['project.run_agents', 'project.use_shared_accounts', 'project.manage_accounts', 'project.view_audit', 'project.deliver'];
const permsOf = async (db, roleId) => (await db.knex('role_permissions').where({ role_id: roleId }).select('permission_key')).map((r) => r.permission_key).sort();

async function oldDatabase() {
  const db = await createDb('sqlite::memory:');
  for (let i = 0; i < 10; i++) await db.knex.migrate.up();
  assert.strictEqual((await db.knex.migrate.currentVersion()), '0010', 'brought to the state of server 0.4.0');
  return db;
}

test('custom roles keep what they could do, and gain the new permissions that match it', async () => {
  const db = await oldDatabase();
  try {
    await db.knex('users').insert({ id: 'u1', email: 'a@example.com', password_hash: 'x' });
    const role = async (id, perms) => {
      await db.knex('roles').insert({ id, scope: 'project', owner_user_id: 'u1', name: id, is_system: false });
      await db.knex('role_permissions').insert(perms.map((permission_key) => ({ role_id: id, permission_key })));
    };
    await role('writer', ['project.read', 'project.write']);
    await role('adminish', ['project.read', 'project.write', 'project.manage_settings', 'project.manage_members']);
    await role('reader', ['project.read']);
    await role('inviter', ['project.read', 'project.manage_members']);
    await role('settings-only', ['project.read', 'project.write', 'project.manage_settings']);
    // A member of a real project, with a custom writer role, before the migration.
    await db.knex('machines').insert({ id: 'm1', name: 'laptop', token_hash: 'h', owner_user_id: 'u1' });
    await db.knex('projects').insert({ id: 'p1', machine_id: 'm1', local_id: 'aaaaaa', name: 'Alpha', kind: 'spectoflow', published: true });
    await db.knex('project_members').insert({ project_id: 'p1', user_id: 'u1', role_id: 'writer' });

    await db.migrate();

    assert.deepStrictEqual(await permsOf(db, 'writer'), ['project.read', 'project.run_agents', 'project.use_shared_accounts', 'project.write']);
    assert.deepStrictEqual(await permsOf(db, 'adminish'), ['project.manage_members', 'project.manage_settings', 'project.read', 'project.write', 'project.manage_budgets', ...NEW].sort()); // (0013 gave it manage_budgets as well)
    assert.deepStrictEqual(await permsOf(db, 'reader'), ['project.read'], 'a reader gains nothing');
    assert.deepStrictEqual(await permsOf(db, 'inviter'), ['project.manage_members', 'project.read'], 'managing members alone is not running agents or managing accounts');
    assert.deepStrictEqual(await permsOf(db, 'settings-only'), ['project.manage_settings', 'project.read', 'project.run_agents', 'project.use_shared_accounts', 'project.write']);
    // The member who could run agents (project.write) still can.
    const held = await db.resolveProjectPermissions('u1', 'p1');
    assert.ok(held.has('project.write') && held.has('project.run_agents') && held.has('project.use_shared_accounts'));
    assert.ok(!held.has('project.manage_accounts') && !held.has('project.view_audit') && !held.has('project.manage_budgets'));
  } finally { await db.destroy(); }
});

test('system roles: Owner and Admin hold the identical full set, an Editor runs agents, a Viewer gains nothing', async () => {
  const db = await createDb('sqlite::memory:'); await db.migrate();
  try {
    const ALL = ['project.deliver', 'project.manage_accounts', 'project.manage_budgets', 'project.manage_members', 'project.manage_settings', 'project.read', 'project.run_agents', 'project.use_shared_accounts', 'project.view_audit', 'project.write'];
    assert.deepStrictEqual(await permsOf(db, 'sys-owner'), ALL);
    assert.deepStrictEqual(await permsOf(db, 'sys-admin'), ALL);
    assert.deepStrictEqual(await permsOf(db, 'sys-editor'), ['project.read', 'project.run_agents', 'project.use_shared_accounts', 'project.write']);
    assert.deepStrictEqual(await permsOf(db, 'sys-viewer'), ['project.read']);
    const rows = await db.knex('permissions').whereIn('key', NEW);
    assert.strictEqual(rows.length, 5);
    assert.ok(rows.every((r) => r.scope === 'project' && r.label.length > 5));
    assert.ok(!/run agents/i.test((await db.knex('permissions').where({ key: 'project.write' }).first()).label), 'write no longer claims to run agents');
  } finally { await db.destroy(); }
});

test('the migration sets an audit salt and keeps existing rows; rolling it back removes everything it added', async () => {
  const db = await oldDatabase();
  try {
    await db.knex('users').insert({ id: 'u1', email: 'a@example.com', password_hash: 'x' });
    await db.migrate();
    assert.match(await db.getAuditSalt(), /^[0-9a-f]{48}$/);
    assert.strictEqual((await db.knex('users')).length, 1);
    await db.knex.migrate.down(); // 0014 (single sign-on)
    await db.knex.migrate.down(); // 0013 (budgets)
    await db.knex.migrate.down(); // 0012 (repositories)
    await db.knex.migrate.down(); // 0011 (this one)
    assert.strictEqual(await db.knex.migrate.currentVersion(), '0010');
    for (const table of ['agent_accounts', 'project_accounts', 'audit_log']) assert.strictEqual(await db.knex.schema.hasTable(table), false, table);
    assert.strictEqual((await db.knex('permissions').whereIn('key', NEW)).length, 0);
    assert.strictEqual((await db.knex('role_permissions').whereIn('permission_key', NEW)).length, 0);
    assert.strictEqual(await db.knex.schema.hasColumn('projects', 'forbid_personal_accounts'), false);
    await db.migrate(); // and forward again
    assert.strictEqual((await db.knex('permissions').whereIn('key', NEW)).length, 5);
  } finally { await db.destroy(); }
});
