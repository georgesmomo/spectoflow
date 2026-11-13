'use strict';
/*
 * The audit log's storage (D85). Entries are appended, never edited; what is written has already been redacted by
 * server/src/audit.js. Pagination is by id (monotonic): `before` is the last id of the previous page.
 */
function createAuditModel(knex) {
  async function addAudit({ actorUserId, projectId, action, target, ipHash, detail }) {
    await knex('audit_log').insert({
      actor_user_id: actorUserId || null, project_id: projectId || null, action, target: target ? String(target).slice(0, 200) : null,
      ip_hash: ipHash || null, detail: detail && Object.keys(detail).length ? JSON.stringify(detail) : null,
    });
  }
  // → { entries: [{ id, at, actor: {id,email}|null, projectId, action, target, ipHash, detail }], nextBefore }
  async function listAudit({ projectId, actorUserId, action, before, limit = 50 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 50));
    const q = knex('audit_log').leftJoin('users', 'users.id', 'audit_log.actor_user_id')
      .select('audit_log.*', 'users.email as actor_email').orderBy('audit_log.id', 'desc').limit(n + 1);
    if (projectId) q.where('audit_log.project_id', projectId);
    if (actorUserId) q.where('audit_log.actor_user_id', actorUserId);
    if (action) q.where('audit_log.action', 'like', String(action).replace(/[%_\\]/g, '') + '%');
    if (before) q.where('audit_log.id', '<', Number(before));
    const rows = await q;
    const page = rows.slice(0, n);
    return {
      entries: page.map((r) => ({
        id: r.id, at: r.at, actor: r.actor_user_id ? { id: r.actor_user_id, email: r.actor_email || null } : null,
        projectId: r.project_id, action: r.action, target: r.target, ipHash: r.ip_hash, detail: r.detail ? JSON.parse(r.detail) : {},
      })),
      nextBefore: rows.length > n ? page[page.length - 1].id : null,
    };
  }
  async function getAuditSalt() {
    const row = await knex('platform_settings').where({ id: 'singleton' }).first('audit_salt');
    return (row && row.audit_salt) || '';
  }
  return { addAudit, listAudit, getAuditSalt };
}
module.exports = { createAuditModel };
