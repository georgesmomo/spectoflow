'use strict';
/*
 * Which agent account a run started online uses (D85). The relay asks this for every op that starts an agent.
 *
 *   A member's own account (an API key, or a subscription login that lives on the machine running the project) or an
 *   account shared on the project; the member's saved preference first, otherwise their own, otherwise a shared one.
 *   When the project forbids personal accounts only shared ones count. When nothing applies:
 *     - the project forbids personal accounts → a clear error (nobody may run on a login the project did not sanction);
 *     - otherwise the run uses whatever the agent's CLI on that machine is already signed into (no account is recorded).
 *
 * → { ok: true, account: <public account>|null, source: 'personal'|'shared'|'machine' }
 *   or { ok: false, status, error }.
 */
async function resolveRunAccount(db, { userId, project, agent }) {
  const perms = await db.resolveProjectPermissions(userId, project.id);
  const forbid = await db.getForbidPersonal(project.id);
  // A subscription login is a CLI session on ONE machine: it only means something for a project that runs there.
  const usable = (a) => a.agent === agent && (a.kind === 'api_key' || a.machineId === project.machine_id);
  const mine = forbid ? [] : (await db.listAccountsForOwner(userId)).filter(usable);
  const shared = perms.has('project.use_shared_accounts') ? (await db.listSharedAccounts(project.id)).filter(usable) : [];
  const pick = (a, source) => ({ ok: true, account: a, source });

  const pref = await db.getPreferredAccount(project.id, userId);
  if (pref) {
    const own = mine.find((a) => a.id === pref); if (own) return pick(own, 'personal');
    const sh = shared.find((a) => a.id === pref); if (sh) return pick(sh, 'shared');
  }
  if (mine.length) return pick(mine[0], 'personal');
  if (shared.length) return pick(shared[0], 'shared');
  if (forbid) {
    return { ok: false, status: 403, error: `This project does not allow personal accounts, and no shared ${agent} account is available to you. Ask a project admin to share one.` };
  }
  return { ok: true, account: null, source: 'machine' };
}

module.exports = { resolveRunAccount };
