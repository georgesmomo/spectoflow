'use strict';
/*
 * Agent accounts (D85): a member's API key or subscription login, and where it is shared. The ciphertext of an API key is
 * kept out of every read here but one (`getSecretEnvelope`, used by the relay at the moment a run starts): no list, no
 * public view and no route can carry it by accident.
 */
const crypto = require('crypto');
function randomId(bytes) { return crypto.randomBytes(bytes).toString('base64url'); }

const toPublic = (r) => ({
  id: r.id, ownerUserId: r.owner_user_id, agent: r.agent, kind: r.kind, label: r.label, machineId: r.machine_id || null,
  keyHint: r.key_hint || null, fingerprint: r.key_fingerprint || null, createdAt: r.created_at, lastUsedAt: r.last_used_at || null,
});
const PUBLIC_COLUMNS = ['id', 'owner_user_id', 'agent', 'kind', 'label', 'machine_id', 'key_hint', 'key_fingerprint', 'created_at', 'last_used_at'];
const MAX_ACCOUNTS_PER_USER = 20;

function createAccountsModel(knex) {
  const newAccountId = () => randomId(8);
  async function createAccount({ id, ownerUserId, agent, kind, label, machineId, secretEnvelope, keyHint, fingerprint }) {
    await knex('agent_accounts').insert({
      id, owner_user_id: ownerUserId, agent, kind, label, machine_id: machineId || null,
      secret_ciphertext: secretEnvelope || null, key_hint: keyHint || null, key_fingerprint: fingerprint || null,
    });
    return findAccount(id);
  }
  async function findAccount(id) {
    const row = await knex('agent_accounts').where({ id }).first(...PUBLIC_COLUMNS);
    return row ? toPublic(row) : null;
  }
  async function getSecretEnvelope(id) {
    const row = await knex('agent_accounts').where({ id }).first('secret_ciphertext');
    return (row && row.secret_ciphertext) || null;
  }
  async function listAccountsForOwner(ownerUserId) {
    return (await knex('agent_accounts').where({ owner_user_id: ownerUserId }).select(PUBLIC_COLUMNS).orderBy('created_at', 'asc')).map(toPublic);
  }
  async function countAccountsForOwner(ownerUserId) {
    const r = await knex('agent_accounts').where({ owner_user_id: ownerUserId }).count({ n: 'id' }).first();
    return Number(r.n);
  }
  async function touchAccountUsed(id) { await knex('agent_accounts').where({ id }).update({ last_used_at: knex.fn.now() }); }
  // Deleting an account takes its shares and every member's preference for it with it (SQLite does not enforce cascades).
  async function deleteAccount(id) {
    const projects = (await knex('project_accounts').where({ account_id: id }).select('project_id')).map((r) => r.project_id);
    await knex('project_members').where({ preferred_account_id: id }).update({ preferred_account_id: null });
    await knex('project_accounts').where({ account_id: id }).delete();
    const n = await knex('agent_accounts').where({ id }).delete();
    return { deleted: n > 0, projects };
  }

  async function shareAccount(projectId, accountId, sharedByUserId) {
    if (await isShared(projectId, accountId)) return false;
    await knex('project_accounts').insert({ project_id: projectId, account_id: accountId, shared_by_user_id: sharedByUserId });
    return true;
  }
  async function unshareAccount(projectId, accountId) {
    await knex('project_members').where({ project_id: projectId, preferred_account_id: accountId }).update({ preferred_account_id: null });
    return (await knex('project_accounts').where({ project_id: projectId, account_id: accountId }).delete()) > 0;
  }
  // Every account `ownerUserId` shared on the project stops being shared (they left it). → the account ids.
  async function unshareAccountsOwnedBy(projectId, ownerUserId) {
    const ids = (await knex('project_accounts').join('agent_accounts', 'agent_accounts.id', 'project_accounts.account_id')
      .where({ 'project_accounts.project_id': projectId, 'agent_accounts.owner_user_id': ownerUserId }).select('agent_accounts.id as id')).map((r) => r.id);
    for (const id of ids) await unshareAccount(projectId, id);
    return ids;
  }
  async function isShared(projectId, accountId) {
    return !!(await knex('project_accounts').where({ project_id: projectId, account_id: accountId }).first());
  }
  async function listSharedProjectIds(accountId) {
    return (await knex('project_accounts').where({ account_id: accountId }).select('project_id')).map((r) => r.project_id);
  }
  // The accounts shared on a project, with their owner's email (what a member needs to know whose it is).
  async function listSharedAccounts(projectId) {
    const rows = await knex('project_accounts')
      .join('agent_accounts', 'agent_accounts.id', 'project_accounts.account_id')
      .join('users', 'users.id', 'agent_accounts.owner_user_id')
      .where({ 'project_accounts.project_id': projectId })
      .select(...PUBLIC_COLUMNS.map((c) => `agent_accounts.${c}`), 'users.email as owner_email', 'project_accounts.shared_by_user_id as shared_by', 'project_accounts.created_at as shared_at')
      .orderBy('project_accounts.created_at', 'asc');
    return rows.map((r) => ({ ...toPublic(r), ownerEmail: r.owner_email, sharedByUserId: r.shared_by, sharedAt: r.shared_at }));
  }

  async function getForbidPersonal(projectId) {
    const row = await knex('projects').where({ id: projectId }).first('forbid_personal_accounts');
    return !!(row && row.forbid_personal_accounts);
  }
  async function setForbidPersonal(projectId, forbid) {
    await knex('projects').where({ id: projectId }).update({ forbid_personal_accounts: !!forbid });
  }
  async function getPreferredAccount(projectId, userId) {
    const row = await knex('project_members').where({ project_id: projectId, user_id: userId }).first('preferred_account_id');
    return (row && row.preferred_account_id) || null;
  }
  async function setPreferredAccount(projectId, userId, accountId) {
    await knex('project_members').where({ project_id: projectId, user_id: userId }).update({ preferred_account_id: accountId || null });
  }

  return {
    MAX_ACCOUNTS_PER_USER, newAccountId, createAccount, findAccount, getSecretEnvelope, listAccountsForOwner, countAccountsForOwner,
    touchAccountUsed, deleteAccount, shareAccount, unshareAccount, unshareAccountsOwnedBy, isShared, listSharedProjectIds, listSharedAccounts,
    getForbidPersonal, setForbidPersonal, getPreferredAccount, setPreferredAccount,
  };
}

module.exports = { createAccountsModel, MAX_ACCOUNTS_PER_USER };
