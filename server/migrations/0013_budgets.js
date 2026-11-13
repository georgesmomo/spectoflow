'use strict';
/*
 * Phase 7a (D87): enforced budgets.
 *
 *   project_budgets  what a project (and, inside it, one shared agent account) may spend: per run, per UTC day, per UTC month, in USD
 *                    and/or tokens. One row per (project, scope); a null column = no ceiling on that. Set by whoever holds
 *                    `project.manage_budgets` (Owner and Admin).
 *   usage_ledger     what the machines reported back: one row per finished agent run (its `run-end` event, or the run records of a
 *                    snapshot — whichever arrives first; (project, run) is unique so neither is counted twice). The relay refuses to start
 *                    a run on a project over its budget by summing this table, and hands the machine the room that is left so the
 *                    agent is stopped mid-run when it is crossed. Costs are what the agent reported; a run stopped before it could
 *                    report carries an ESTIMATE, flagged. No foreign keys to users or accounts: a ledger must outlive them.
 *
 * Existing roles keep working: Owner and Admin gain the new permission; a custom role that was admin in all but name (it could manage
 * both settings and members) gets it too, like 0011 did for the other management permissions.
 */
const PERMISSION = { key: 'project.manage_budgets', scope: 'project', label: 'Set the project’s agent budgets' };

exports.up = async (knex) => {
  await knex.schema.createTable('project_budgets', (t) => {
    t.string('project_id', 20).notNullable().references('id').inTable('projects').onDelete('CASCADE');
    t.string('scope_key', 40).notNullable();                    // 'project' | 'account:<agent account id>'
    t.string('account_id', 20).nullable();
    t.double('per_run_usd').nullable();
    t.double('per_day_usd').nullable();
    t.double('per_month_usd').nullable();
    t.bigInteger('per_day_tokens').nullable();
    t.bigInteger('per_month_tokens').nullable();
    t.string('updated_by', 20).nullable();
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    t.primary(['project_id', 'scope_key']);
  });
  await knex.schema.createTable('usage_ledger', (t) => {
    t.increments('id');
    t.string('project_id', 20).notNullable().references('id').inTable('projects').onDelete('CASCADE');
    t.string('run_id', 60).notNullable();
    t.timestamp('at').notNullable().defaultTo(knex.fn.now());
    t.string('day', 10).notNullable();                         // the UTC day and month the run ended in: what budgets are summed by
    t.string('month', 7).notNullable();                        // (plain strings: the same on every database driver, unlike timestamp comparisons)
    t.string('actor_user_id', 20).nullable();
    t.string('account_id', 20).nullable();
    t.string('agent', 30).nullable();
    t.string('model', 100).nullable();
    t.double('cost_usd').nullable();
    t.boolean('cost_estimated').notNullable().defaultTo(false);
    t.bigInteger('tokens').notNullable().defaultTo(0);
    t.string('status', 20).nullable();
    t.unique(['project_id', 'run_id']);
    t.index(['project_id', 'day']);
    t.index(['project_id', 'month']);
  });

  await knex('permissions').insert(PERMISSION);
  await knex('role_permissions').insert([{ role_id: 'sys-owner', permission_key: PERMISSION.key }, { role_id: 'sys-admin', permission_key: PERMISSION.key }]);
  const holders = async (key) => (await knex('role_permissions').where({ permission_key: key }).select('role_id')).map((r) => r.role_id);
  const settings = new Set(await holders('project.manage_settings'));
  const ids = (await holders('project.manage_members')).filter((id) => settings.has(id));
  const custom = ids.length ? (await knex('roles').whereIn('id', ids).where({ scope: 'project', is_system: false }).select('id')).map((r) => r.id) : [];
  if (custom.length) await knex('role_permissions').insert(custom.map((role_id) => ({ role_id, permission_key: PERMISSION.key })));
};

exports.down = async (knex) => {
  await knex('role_permissions').where({ permission_key: PERMISSION.key }).delete();
  await knex('permissions').where({ key: PERMISSION.key }).delete();
  await knex.schema.dropTableIfExists('usage_ledger');
  await knex.schema.dropTableIfExists('project_budgets');
};
