'use strict';
/*
 * Phase 6b (D86): repositories. Three tables and a short-lived one.
 *
 *   integrations      the instance's own GitHub App (created through the manifest flow) or GitLab OAuth application: one row per
 *                     provider. Every secret in it (the app's client secret, its private key, the webhook secret) is a vault envelope.
 *   repo_connections  what a member connected: a GitHub App installation (no secret: installation tokens are minted on demand),
 *                     a GitLab OAuth grant (access + refresh token, sealed), or a pasted access token (sealed).
 *   project_repos     the repository a project is linked to, and through which connection.
 *   oauth_states      one-time `state` (+ PKCE verifier) of a flow in progress: bound to the member, gone after ten minutes.
 *
 * The permission to set the integrations up is a platform one: whoever runs the instance (Platform Admin by default).
 */
exports.up = async (knex) => {
  await knex.schema.createTable('integrations', (t) => {
    t.string('provider', 20).primary();                       // 'github' | 'gitlab'
    t.string('host', 253).notNullable();                      // github.com, or the GitLab host
    t.string('app_id', 40).nullable();                        // GitHub App id
    t.string('slug', 100).nullable();                         // GitHub App slug (…/apps/<slug>)
    t.string('client_id', 120).notNullable();
    t.text('client_secret_ciphertext').notNullable();
    t.text('private_key_ciphertext').nullable();              // GitHub App private key (PEM)
    t.text('webhook_secret_ciphertext').nullable();
    t.string('bot_user_id', 20).nullable();                   // GitHub: the numeric id of <slug>[bot], for the commit email
    t.string('html_url', 400).nullable();
    t.boolean('public_app').notNullable().defaultTo(false);
    t.string('created_by', 20).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable('repo_connections', (t) => {
    t.string('id', 20).primary();
    t.string('owner_user_id', 20).notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('provider', 20).notNullable();
    t.string('kind', 20).notNullable();                       // 'app_installation' | 'oauth' | 'token'
    t.string('host', 253).notNullable();                      // github.com, or the GitLab host the connection is on
    t.string('label', 100).notNullable();
    t.string('account_login', 120).nullable();                // the org / user the connection is on
    t.string('account_type', 30).nullable();
    t.string('external_id', 40).nullable();                   // installation id, or the provider user id
    t.text('secret_ciphertext').nullable();                   // vault envelope: oauth tokens (JSON) or a pasted token
    t.string('key_hint', 20).nullable();                      // "…abcd" of a pasted token
    t.timestamp('token_expires_at').nullable();               // an OAuth access token's expiry (not a secret)
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_used_at').nullable();
    t.index(['owner_user_id']);
  });
  await knex.schema.createTable('project_repos', (t) => {
    t.string('project_id', 20).primary().references('id').inTable('projects').onDelete('CASCADE');
    t.string('connection_id', 20).notNullable();
    t.string('provider', 20).notNullable();
    t.string('host', 253).notNullable();
    t.string('repo_id', 40).nullable();
    t.string('full_name', 300).notNullable();
    t.string('clone_url', 400).notNullable();
    t.string('web_url', 400).nullable();
    t.string('default_branch', 200).nullable();
    t.string('linked_by_user_id', 20).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['connection_id']);
  });
  await knex.schema.createTable('oauth_states', (t) => {
    t.string('state_hash', 64).primary();
    t.string('purpose', 30).notNullable();
    t.string('user_id', 20).notNullable();
    t.string('verifier', 128).nullable();
    t.text('data').nullable();
    t.timestamp('expires_at').notNullable();
  });
  await knex('permissions').insert({ key: 'platform.manage_integrations', scope: 'platform', label: 'Set up the GitHub App and the GitLab application' });
  await knex('role_permissions').insert({ role_id: 'sys-platform-admin', permission_key: 'platform.manage_integrations' });
};

exports.down = async (knex) => {
  await knex('role_permissions').where({ permission_key: 'platform.manage_integrations' }).delete();
  await knex('permissions').where({ key: 'platform.manage_integrations' }).delete();
  await knex.schema.dropTableIfExists('oauth_states');
  await knex.schema.dropTableIfExists('project_repos');
  await knex.schema.dropTableIfExists('repo_connections');
  await knex.schema.dropTableIfExists('integrations');
};
