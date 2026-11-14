'use strict';
/*
 * Phase 7b (D88, d13): single sign-on with any standard OpenID Connect provider.
 *
 *   oidc_config      the instance's one provider (a singleton row): issuer, client id, the client secret as a vault envelope, who may sign in
 *                    (allowed e-mail domains), what happens to a new person (auto-provision, a default platform role), whether an existing
 *                    account may be linked by verified e-mail, and "SSO only" (password sign-in off, except the break-glass administrator).
 *   user_identities  who an account is at the provider: (issuer, sub) → user. The `sub` is what identifies a person, never the e-mail
 *                    (Core §5.7: an e-mail can change hands) — the e-mail is only how a first link is made.
 *   oidc_flows       a sign-in in progress: the hash of its one-time `state`, the nonce and PKCE verifier it sent, the hash of the cookie
 *                    that ties it to the browser that began it. Gone after ten minutes or on first use.
 *   users.break_glass  the administrator(s) who can still sign in with a password when "SSO only" is on (set from the server's CLI).
 */
exports.up = async (knex) => {
  await knex.schema.createTable('oidc_config', (t) => {
    t.string('id', 20).primary();                                   // 'singleton'
    t.boolean('enabled').notNullable().defaultTo(false);
    t.string('issuer', 255).notNullable();
    t.string('client_id', 255).notNullable();
    t.text('client_secret_ciphertext').nullable();                  // vault envelope; none for a public client (PKCE only)
    t.string('auth_method', 30).notNullable().defaultTo('client_secret_basic'); // client_secret_basic | client_secret_post | none
    t.string('scopes', 200).notNullable().defaultTo('openid email profile');
    t.text('allowed_domains').notNullable().defaultTo('[]');        // JSON array of lowercase domains
    t.boolean('auto_provision').notNullable().defaultTo(false);
    t.boolean('link_existing').notNullable().defaultTo(false);
    t.boolean('trust_unverified_email').notNullable().defaultTo(false);
    t.string('default_role_id', 40).nullable();
    t.boolean('oidc_only').notNullable().defaultTo(false);
    t.string('button_label', 60).notNullable().defaultTo('Single sign-on');
    t.string('updated_by', 20).nullable();
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable('user_identities', (t) => {
    t.string('id', 20).primary();
    t.string('user_id', 20).notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('issuer', 255).notNullable();
    t.string('subject', 255).notNullable();
    t.string('email', 320).nullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_login_at').nullable();
    t.unique(['issuer', 'subject']);
    t.index(['user_id']);
  });
  await knex.schema.createTable('oidc_flows', (t) => {
    t.string('state_hash', 64).primary();
    t.string('nonce', 80).notNullable();
    t.string('verifier', 128).notNullable();
    t.string('browser_hash', 64).notNullable();
    t.string('return_to', 200).nullable();
    t.timestamp('expires_at').notNullable();
  });
  await knex.schema.alterTable('users', (t) => { t.boolean('break_glass').notNullable().defaultTo(false); });
  await knex('permissions').insert({ key: 'platform.manage_sso', scope: 'platform', label: 'Set up single sign-on (OpenID Connect)' });
  await knex('role_permissions').insert({ role_id: 'sys-platform-admin', permission_key: 'platform.manage_sso' });
};

exports.down = async (knex) => {
  await knex('role_permissions').where({ permission_key: 'platform.manage_sso' }).delete();
  await knex('permissions').where({ key: 'platform.manage_sso' }).delete();
  await knex.schema.alterTable('users', (t) => { t.dropColumn('break_glass'); });
  await knex.schema.dropTableIfExists('oidc_flows');
  await knex.schema.dropTableIfExists('user_identities');
  await knex.schema.dropTableIfExists('oidc_config');
};
