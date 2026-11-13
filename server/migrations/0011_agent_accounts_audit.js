'use strict';
/*
 * Phase 6a (D85): agent accounts (a member's API key or subscription login, shared per project), the audit log, and the fine
 * project permissions that go with them. Existing roles keep what they could do: whoever could run agents (project.write)
 * still can (project.run_agents), and the admin-like roles get the new management permissions.
 */
const crypto = require('crypto');

const NEW_PERMISSIONS = [
  { key: 'project.run_agents', scope: 'project', label: 'Start agents (runs, orchestrations, isolated work)' },
  { key: 'project.use_shared_accounts', scope: 'project', label: 'Use the project’s shared agent accounts, and share your own' },
  { key: 'project.manage_accounts', scope: 'project', label: 'Remove others’ shared accounts, forbid personal accounts' },
  { key: 'project.view_audit', scope: 'project', label: 'Read the project’s audit log' },
  { key: 'project.deliver', scope: 'project', label: 'Deliver (build, deploy) from the online dashboard' },
];
const ADMINLIKE = NEW_PERMISSIONS.map((p) => p.key);
// System roles: Owner and Admin hold everything (identical sets, as before — Owner is a status, not a longer list); an Editor
// runs agents and may share their own account; a Viewer gains nothing.
const SYSTEM_GRANTS = {
  'sys-owner': ADMINLIKE,
  'sys-admin': ADMINLIKE,
  'sys-editor': ['project.run_agents', 'project.use_shared_accounts'],
};

exports.up = async (knex) => {
  await knex.schema.createTable('agent_accounts', (t) => {
    t.string('id', 20).primary();
    t.string('owner_user_id', 20).notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('agent', 30).notNullable();
    t.string('kind', 20).notNullable();                       // 'api_key' | 'subscription'
    t.string('label', 100).notNullable();
    t.string('machine_id', 20).nullable();                    // a subscription login lives on one machine
    t.text('secret_ciphertext').nullable();                   // the vault envelope — api_key only
    t.string('key_hint', 20).nullable();                      // "…abcd"
    t.string('key_fingerprint', 16).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_used_at').nullable();
    t.index(['owner_user_id']);
  });
  await knex.schema.createTable('project_accounts', (t) => {
    t.string('project_id', 20).notNullable().references('id').inTable('projects').onDelete('CASCADE');
    t.string('account_id', 20).notNullable().references('id').inTable('agent_accounts').onDelete('CASCADE');
    t.string('shared_by_user_id', 20).notNullable().references('id').inTable('users');
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.primary(['project_id', 'account_id']);
  });
  await knex.schema.alterTable('projects', (t) => { t.boolean('forbid_personal_accounts').notNullable().defaultTo(false); });
  await knex.schema.alterTable('project_members', (t) => { t.string('preferred_account_id', 20).nullable(); });
  await knex.schema.alterTable('platform_settings', (t) => { t.string('audit_salt', 64).nullable(); });
  await knex('platform_settings').where({ id: 'singleton' }).update({ audit_salt: crypto.randomBytes(24).toString('hex') });

  // The audit log: no foreign keys on purpose — a record of what happened must outlive the user or project it names.
  await knex.schema.createTable('audit_log', (t) => {
    t.increments('id');
    t.timestamp('at').notNullable().defaultTo(knex.fn.now());
    t.string('actor_user_id', 20).nullable();
    t.string('project_id', 20).nullable();
    t.string('action', 60).notNullable();
    t.string('target', 200).nullable();
    t.string('ip_hash', 32).nullable();
    t.text('detail').nullable();                               // JSON, secrets redacted (server/src/audit.js)
    t.index(['project_id', 'id']);
    t.index(['actor_user_id', 'id']);
    t.index(['action']);
  });

  await knex('permissions').insert(NEW_PERMISSIONS);
  await knex('permissions').where({ key: 'project.write' }).update({ label: 'Edit tasks, write files, chat' });
  for (const [roleId, keys] of Object.entries(SYSTEM_GRANTS)) {
    await knex('role_permissions').insert(keys.map((permission_key) => ({ role_id: roleId, permission_key })));
  }
  // Custom roles (project scope): whoever could run agents still can; whoever could manage settings AND members is an admin
  // in all but name and gets the management permissions too.
  const holders = async (key) => (await knex('role_permissions').where({ permission_key: key }).select('role_id')).map((r) => r.role_id);
  const custom = async (ids) => (await knex('roles').whereIn('id', ids).where({ scope: 'project', is_system: false }).select('id')).map((r) => r.id);
  const writers = await custom(await holders('project.write'));
  const settings = new Set(await holders('project.manage_settings'));
  const adminLike = await custom((await holders('project.manage_members')).filter((id) => settings.has(id)));
  const rows = [];
  for (const id of writers) for (const k of ['project.run_agents', 'project.use_shared_accounts']) rows.push({ role_id: id, permission_key: k });
  for (const id of adminLike) for (const k of ['project.manage_accounts', 'project.view_audit', 'project.deliver']) rows.push({ role_id: id, permission_key: k });
  if (rows.length) await knex('role_permissions').insert(rows);
};

exports.down = async (knex) => {
  await knex('role_permissions').whereIn('permission_key', NEW_PERMISSIONS.map((p) => p.key)).delete();
  await knex('permissions').whereIn('key', NEW_PERMISSIONS.map((p) => p.key)).delete();
  await knex('permissions').where({ key: 'project.write' }).update({ label: 'Edit tasks, run agents, write files, chat' });
  await knex.schema.dropTableIfExists('audit_log');
  await knex.schema.alterTable('platform_settings', (t) => t.dropColumn('audit_salt'));
  await knex.schema.alterTable('project_members', (t) => t.dropColumn('preferred_account_id'));
  await knex.schema.alterTable('projects', (t) => t.dropColumn('forbid_personal_accounts'));
  await knex.schema.dropTableIfExists('project_accounts');
  await knex.schema.dropTableIfExists('agent_accounts');
};
