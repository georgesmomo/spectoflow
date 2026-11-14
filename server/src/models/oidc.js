'use strict';
/*
 * Storage for single sign-on (D88): the provider configuration, who an account is at the provider, and the one-time state of a
 * sign-in in progress. The client secret is a vault envelope kept out of every read here but `getOidcSecret`.
 */
const crypto = require('crypto');
const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const FLOW_TTL_MS = 10 * 60 * 1000;
const COLUMNS = ['id', 'enabled', 'issuer', 'client_id', 'client_secret_ciphertext', 'auth_method', 'scopes', 'allowed_domains', 'auto_provision', 'link_existing', 'trust_unverified_email', 'default_role_id', 'oidc_only', 'button_label', 'updated_by', 'updated_at'];

const parseDomains = (text) => { try { const v = JSON.parse(text); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } };
// The configuration as every reader sees it: no ciphertext, only whether a secret is stored.
const configOf = (r) => (r ? {
  enabled: !!r.enabled, issuer: r.issuer, clientId: r.client_id, hasSecret: !!r.client_secret_ciphertext, authMethod: r.auth_method, scopes: r.scopes,
  allowedDomains: parseDomains(r.allowed_domains), autoProvision: !!r.auto_provision, linkExisting: !!r.link_existing, trustUnverifiedEmail: !!r.trust_unverified_email,
  defaultRoleId: r.default_role_id || null, oidcOnly: !!r.oidc_only, buttonLabel: r.button_label, updatedBy: r.updated_by || null, updatedAt: r.updated_at,
} : null);

function createOidcModel(knex) {
  async function getOidcConfig() { return configOf(await knex('oidc_config').where({ id: 'singleton' }).first(...COLUMNS)); }
  async function getOidcSecret() {
    const r = await knex('oidc_config').where({ id: 'singleton' }).first('client_secret_ciphertext');
    return (r && r.client_secret_ciphertext) || null;
  }
  // c: the configuration (camelCase). `secretEnvelope`: undefined keeps the stored secret, null removes it, a string replaces it.
  async function saveOidcConfig(c, { secretEnvelope, updatedBy } = {}) {
    const existing = await knex('oidc_config').where({ id: 'singleton' }).first('client_secret_ciphertext');
    const secret = secretEnvelope === undefined ? (existing ? existing.client_secret_ciphertext : null) : secretEnvelope;
    const row = {
      id: 'singleton', enabled: !!c.enabled, issuer: c.issuer, client_id: c.clientId, client_secret_ciphertext: secret, auth_method: c.authMethod, scopes: c.scopes,
      allowed_domains: JSON.stringify(c.allowedDomains || []), auto_provision: !!c.autoProvision, link_existing: !!c.linkExisting, trust_unverified_email: !!c.trustUnverifiedEmail,
      default_role_id: c.defaultRoleId || null, oidc_only: !!c.oidcOnly, button_label: c.buttonLabel, updated_by: updatedBy || null, updated_at: knex.fn.now(),
    };
    if (existing) await knex('oidc_config').where({ id: 'singleton' }).update(row); else await knex('oidc_config').insert(row);
    return getOidcConfig();
  }
  async function deleteOidcConfig() { return (await knex('oidc_config').where({ id: 'singleton' }).delete()) > 0; }

  // ---- identities ----
  const identityOf = (r) => (r ? { id: r.id, userId: r.user_id, issuer: r.issuer, subject: r.subject, email: r.email || null, createdAt: r.created_at, lastLoginAt: r.last_login_at || null } : null);
  async function findIdentity(issuer, subject) { return identityOf(await knex('user_identities').where({ issuer, subject }).first()); }
  async function createIdentity({ userId, issuer, subject, email }) {
    const id = randomId(8);
    await knex('user_identities').insert({ id, user_id: userId, issuer, subject, email: email || null });
    return findIdentity(issuer, subject);
  }
  async function touchIdentity(id, email) { await knex('user_identities').where({ id }).update({ last_login_at: knex.fn.now(), ...(email ? { email } : {}) }); }
  async function listIdentitiesForUser(userId) { return (await knex('user_identities').where({ user_id: userId }).orderBy('created_at', 'asc')).map(identityOf); }
  async function countIdentities() { const r = await knex('user_identities').count({ n: 'id' }).first(); return Number(r.n); }

  // ---- a sign-in in progress ----
  // → the state to put in the authorization URL. Only its hash is stored, next to the hash of the cookie that ties it to this browser.
  async function createOidcFlow({ nonce, verifier, browserToken, returnTo }) {
    await knex('oidc_flows').where('expires_at', '<', new Date(Date.now())).delete();
    const state = randomId(24);
    await knex('oidc_flows').insert({ state_hash: sha256(state), nonce, verifier, browser_hash: sha256(browserToken), return_to: returnTo || null, expires_at: new Date(Date.now() + FLOW_TTL_MS) });
    return state;
  }
  // Consumes it (a state works once, whatever follows). → { nonce, verifier, returnTo } | null when unknown, expired or begun in another browser.
  async function takeOidcFlow(state, browserToken) {
    if (typeof state !== 'string' || state.length < 16 || state.length > 100) return null;
    const hash = sha256(state);
    const row = await knex('oidc_flows').where({ state_hash: hash }).first();
    if (!row) return null;
    const gone = await knex('oidc_flows').where({ state_hash: hash }).delete();
    if (!gone) return null; // someone else took it first
    if (new Date(row.expires_at).getTime() < Date.now()) return null;
    const a = Buffer.from(row.browser_hash), b = Buffer.from(sha256(typeof browserToken === 'string' ? browserToken : ''));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return { nonce: row.nonce, verifier: row.verifier, returnTo: row.return_to || null };
  }

  // ---- break-glass ----
  async function setBreakGlass(userId, on) { await knex('users').where({ id: userId }).update({ break_glass: !!on }); }
  async function isBreakGlass(userId) { const r = await knex('users').where({ id: userId }).first('break_glass'); return !!(r && r.break_glass); }
  // How many Platform Admins can still sign in with a password when SSO only is on.
  async function countBreakGlassAdmins() {
    const r = await knex('users').join('user_platform_roles', 'user_platform_roles.user_id', 'users.id')
      .where({ 'users.break_glass': true, 'user_platform_roles.role_id': 'sys-platform-admin' }).countDistinct({ n: 'users.id' }).first();
    return Number(r.n);
  }

  return {
    getOidcConfig, getOidcSecret, saveOidcConfig, deleteOidcConfig, findIdentity, createIdentity, touchIdentity, listIdentitiesForUser, countIdentities,
    createOidcFlow, takeOidcFlow, setBreakGlass, isBreakGlass, countBreakGlassAdmins,
  };
}

module.exports = { createOidcModel };
