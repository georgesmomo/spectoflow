'use strict';
/*
 * Storage for repositories (D86): the instance's integrations, members' connections, the repository a project is linked to, and
 * the one-time state of an OAuth flow. Like agent accounts, every ciphertext is kept out of every read here but the ones named
 * `get…Secret(s)` — no list, no public view and no route can carry a secret by accident.
 */
const crypto = require('crypto');
const randomId = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_CONNECTIONS_PER_USER = 20;

const INTEGRATION_PUBLIC = ['provider', 'host', 'app_id', 'slug', 'client_id', 'bot_user_id', 'html_url', 'public_app', 'created_by', 'created_at'];
const integrationOf = (r) => (r ? { provider: r.provider, host: r.host, appId: r.app_id || null, slug: r.slug || null, clientId: r.client_id, botUserId: r.bot_user_id || null, htmlUrl: r.html_url || null, publicApp: !!r.public_app, createdBy: r.created_by || null, createdAt: r.created_at } : null);

const CONNECTION_PUBLIC = ['id', 'owner_user_id', 'provider', 'kind', 'host', 'label', 'account_login', 'account_type', 'external_id', 'key_hint', 'token_expires_at', 'created_at', 'last_used_at'];
const connectionOf = (r) => (r ? {
  id: r.id, ownerUserId: r.owner_user_id, provider: r.provider, kind: r.kind, host: r.host, label: r.label, accountLogin: r.account_login || null, accountType: r.account_type || null,
  externalId: r.external_id || null, keyHint: r.key_hint || null, tokenExpiresAt: r.token_expires_at || null, createdAt: r.created_at, lastUsedAt: r.last_used_at || null,
} : null);

const linkOf = (r) => (r ? {
  projectId: r.project_id, connectionId: r.connection_id, provider: r.provider, host: r.host, repoId: r.repo_id || null, fullName: r.full_name, cloneUrl: r.clone_url,
  webUrl: r.web_url || null, defaultBranch: r.default_branch || null, linkedByUserId: r.linked_by_user_id || null, createdAt: r.created_at,
} : null);

function createReposModel(knex) {
  // ---- one-time state of an OAuth flow ----
  // → the state to put in the URL. Only its hash is stored.
  async function createOAuthState({ purpose, userId, verifier, data }) {
    await knex('oauth_states').where('expires_at', '<', new Date(Date.now())).delete();
    const state = randomId(24);
    await knex('oauth_states').insert({ state_hash: sha256(state), purpose, user_id: userId, verifier: verifier || null, data: data ? JSON.stringify(data) : null, expires_at: new Date(Date.now() + STATE_TTL_MS) });
    return state;
  }
  // Consumes it (a state works once): → { verifier, data } or null when unknown, expired, for another purpose or another member.
  async function takeOAuthState(state, purpose, userId) {
    if (typeof state !== 'string' || state.length < 16 || state.length > 100) return null;
    const hash = sha256(state);
    const row = await knex('oauth_states').where({ state_hash: hash }).first();
    if (!row) return null;
    const gone = await knex('oauth_states').where({ state_hash: hash }).delete();
    if (!gone) return null; // someone else took it first
    if (row.purpose !== purpose || row.user_id !== userId || new Date(row.expires_at).getTime() < Date.now()) return null;
    return { verifier: row.verifier || null, data: row.data ? JSON.parse(row.data) : {} };
  }

  // ---- the instance's integrations ----
  async function getIntegration(provider) { return integrationOf(await knex('integrations').where({ provider }).first(...INTEGRATION_PUBLIC)); }
  // Ciphertexts, for the code that opens them at the moment it needs one.
  async function getIntegrationSecrets(provider) {
    const r = await knex('integrations').where({ provider }).first('client_secret_ciphertext', 'private_key_ciphertext', 'webhook_secret_ciphertext');
    return r ? { clientSecret: r.client_secret_ciphertext, privateKey: r.private_key_ciphertext || null, webhookSecret: r.webhook_secret_ciphertext || null } : null;
  }
  async function saveIntegration(row) {
    await knex('integrations').where({ provider: row.provider }).delete();
    await knex('integrations').insert({
      provider: row.provider, host: row.host, app_id: row.appId || null, slug: row.slug || null, client_id: row.clientId,
      client_secret_ciphertext: row.clientSecretEnvelope, private_key_ciphertext: row.privateKeyEnvelope || null, webhook_secret_ciphertext: row.webhookSecretEnvelope || null,
      bot_user_id: row.botUserId || null, html_url: row.htmlUrl || null, public_app: !!row.publicApp, created_by: row.createdBy || null,
    });
    return getIntegration(row.provider);
  }
  async function setBotUserId(provider, id) { await knex('integrations').where({ provider }).update({ bot_user_id: String(id) }); }
  // Removing an integration removes what depends on it: its connections and the project links through them. → { connections, projects }
  async function deleteIntegration(provider) {
    const conns = await knex('repo_connections').where({ provider }).select('id');
    const ids = conns.map((c) => c.id);
    let projects = [];
    if (ids.length) {
      projects = (await knex('project_repos').whereIn('connection_id', ids).select('project_id')).map((r) => r.project_id);
      await knex('project_repos').whereIn('connection_id', ids).delete();
      await knex('repo_connections').whereIn('id', ids).delete();
    }
    await knex('integrations').where({ provider }).delete();
    return { connections: ids.length, projects };
  }

  // ---- connections ----
  const newConnectionId = () => randomId(8);
  async function createConnection({ id, ownerUserId, provider, kind, host, label, accountLogin, accountType, externalId, secretEnvelope, keyHint, tokenExpiresAt }) {
    await knex('repo_connections').insert({
      id, owner_user_id: ownerUserId, provider, kind, host, label, account_login: accountLogin || null, account_type: accountType || null, external_id: externalId ? String(externalId) : null,
      secret_ciphertext: secretEnvelope || null, key_hint: keyHint || null, token_expires_at: tokenExpiresAt ? new Date(tokenExpiresAt) : null,
    });
    return findConnection(id);
  }
  async function findConnection(id) { return connectionOf(await knex('repo_connections').where({ id }).first(...CONNECTION_PUBLIC)); }
  async function findConnectionByExternal(ownerUserId, provider, kind, externalId) {
    return connectionOf(await knex('repo_connections').where({ owner_user_id: ownerUserId, provider, kind, external_id: String(externalId) }).first(...CONNECTION_PUBLIC));
  }
  async function getConnectionSecret(id) {
    const r = await knex('repo_connections').where({ id }).first('secret_ciphertext');
    return (r && r.secret_ciphertext) || null;
  }
  async function updateConnection(id, { secretEnvelope, tokenExpiresAt, label, accountLogin }) {
    const patch = {};
    if (secretEnvelope !== undefined) patch.secret_ciphertext = secretEnvelope;
    if (tokenExpiresAt !== undefined) patch.token_expires_at = tokenExpiresAt ? new Date(tokenExpiresAt) : null;
    if (label !== undefined) patch.label = label;
    if (accountLogin !== undefined) patch.account_login = accountLogin;
    if (Object.keys(patch).length) await knex('repo_connections').where({ id }).update(patch);
  }
  async function listConnectionsForOwner(ownerUserId) {
    return (await knex('repo_connections').where({ owner_user_id: ownerUserId }).select(CONNECTION_PUBLIC).orderBy('created_at', 'asc')).map(connectionOf);
  }
  async function countConnectionsForOwner(ownerUserId) {
    const r = await knex('repo_connections').where({ owner_user_id: ownerUserId }).count({ n: 'id' }).first();
    return Number(r.n);
  }
  async function touchConnectionUsed(id) { await knex('repo_connections').where({ id }).update({ last_used_at: knex.fn.now() }); }
  // Deleting a connection unlinks the projects that used it. → the project ids.
  async function deleteConnection(id) {
    const projects = (await knex('project_repos').where({ connection_id: id }).select('project_id')).map((r) => r.project_id);
    await knex('project_repos').where({ connection_id: id }).delete();
    const n = await knex('repo_connections').where({ id }).delete();
    return { deleted: n > 0, projects };
  }

  // ---- project links ----
  async function setProjectRepo(projectId, link) {
    await knex('project_repos').where({ project_id: projectId }).delete();
    await knex('project_repos').insert({
      project_id: projectId, connection_id: link.connectionId, provider: link.provider, host: link.host, repo_id: link.repoId ? String(link.repoId) : null,
      full_name: link.fullName, clone_url: link.cloneUrl, web_url: link.webUrl || null, default_branch: link.defaultBranch || null, linked_by_user_id: link.linkedByUserId || null,
    });
    return getProjectRepo(projectId);
  }
  async function getProjectRepo(projectId) { return linkOf(await knex('project_repos').where({ project_id: projectId }).first()); }
  async function deleteProjectRepo(projectId) { return (await knex('project_repos').where({ project_id: projectId }).delete()) > 0; }
  async function listProjectReposFor(projectIds) {
    if (!projectIds.length) return [];
    return (await knex('project_repos').whereIn('project_id', projectIds)).map(linkOf);
  }
  async function listLinkedProjectIds(connectionId) {
    return (await knex('project_repos').where({ connection_id: connectionId }).select('project_id')).map((r) => r.project_id);
  }

  return {
    MAX_CONNECTIONS_PER_USER, createOAuthState, takeOAuthState, getIntegration, getIntegrationSecrets, saveIntegration, setBotUserId, deleteIntegration,
    newConnectionId, createConnection, findConnection, findConnectionByExternal, getConnectionSecret, updateConnection, listConnectionsForOwner, countConnectionsForOwner,
    touchConnectionUsed, deleteConnection, setProjectRepo, getProjectRepo, deleteProjectRepo, listProjectReposFor, listLinkedProjectIds,
  };
}

module.exports = { createReposModel, MAX_CONNECTIONS_PER_USER };
