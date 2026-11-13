'use strict';
/*
 * Project membership and invitation HTTP routes. Each route checks the caller's own permission on
 * the TARGET project directly (via db.resolveProjectPermissions), independent of relay.js's /api/*
 * op-relay enforcement (a separate route surface, wired up in a later task) — these routes exist and
 * are fully enforced on their own from the moment this task lands.
 */
const { escapeHtml } = require('../escape');

const TOKEN_RE = /^spf_[A-Za-z0-9_-]+$/;

// See server/src/auth.js's resolveBaseUrl for why: an emailed link must never be built from a
// request's attacker-controlled Host header. Duplicated here (rather than imported from auth.js)
// because this route file has no other dependency on auth.js and the function is tiny.
function resolveBaseUrl(req, insecureDev, baseUrl) {
  if (baseUrl) return baseUrl;
  if (insecureDev) return `${req.protocol}://${req.hostname}`;
  throw new Error('baseUrl is required when insecureDev is false');
}

async function requirePermission(req, reply, db, projectId, permissionKey) {
  const perms = await db.resolveProjectPermissions(req.user.id, projectId);
  if (!perms.has(permissionKey)) { reply.code(403).send({ error: 'You do not have permission to do that on this project.' }); return false; }
  return true;
}

// sys-owner is never an assignable role through this API — it is only ever created by relay.js's
// own auto-insert on first publish. Assigning it here would mint a second, permanently un-removable
// "Owner" (removeProjectMember/changeMemberRole both refuse to touch any sys-owner membership),
// defeating the whole Owner-protection invariant this task is built around.
async function isAssignableProjectRole(db, ownerUserId, roleId) {
  if (roleId === db.SYSTEM_ROLE_IDS.OWNER) return false;
  const assignable = await db.listRolesByScope('project', ownerUserId);
  return assignable.some((r) => r.id === roleId);
}

// Privilege-escalation guard: a member with `project.manage_members` may only hand out roles whose
// permissions they hold themselves, and may only touch members whose current role they could also
// hand out — otherwise a Viewer-plus-manage_members role is a one-step ladder to Admin.
async function callerHoldsRole(db, req, projectId, roleId) {
  return db.roleWithin(roleId, await db.resolveProjectPermissions(req.user.id, projectId));
}
const ESCALATION_ERROR = "You can't grant or change a role with more permissions than your own.";

async function registerSharing(app, { db, emailer, insecureDev, baseUrl, audit }) {
  app.get('/api/projects/:id/members', async (req, reply) => {
    if (!(await requirePermission(req, reply, db, req.params.id, 'project.read'))) return;
    return { members: await db.listProjectMembers(req.params.id) };
  });

  app.post('/api/projects/:id/invite', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req, reply) => {
    const projectId = req.params.id;
    if (!(await requirePermission(req, reply, db, projectId, 'project.manage_members'))) return;
    const { email, roleId } = req.body || {};
    if (typeof email !== 'string' || !email.includes('@')) return reply.code(400).send({ error: 'A valid email is required.' });
    const ownerUserId = await db.getProjectOwnerUserId(projectId);
    if (!(await isAssignableProjectRole(db, ownerUserId, roleId))) return reply.code(400).send({ error: 'Not a valid role for this project.' });
    if (!(await callerHoldsRole(db, req, projectId, roleId))) return reply.code(403).send({ error: ESCALATION_ERROR });
    const token = await db.createInvitation({ projectId, email, roleId, invitedByUserId: req.user.id });
    await audit.record(req, { action: 'member.invite', projectId, target: String(email).toLowerCase(), detail: { roleId } });
    const project = await db.findProject(projectId);
    const url = `${resolveBaseUrl(req, insecureDev, baseUrl)}/invitations/${token}`;
    try {
      await emailer.sendInvitationEmail(email, project ? project.name : 'a spectoflow project', url);
    } catch (err) {
      app.log.error(err, 'failed to send invitation email');
    }
    return { ok: true };
  });

  app.delete('/api/projects/:id/members/:userId', async (req, reply) => {
    if (!(await requirePermission(req, reply, db, req.params.id, 'project.manage_members'))) return;
    if (req.params.userId !== req.user.id) {
      const target = await db.findMembership(req.params.id, req.params.userId);
      if (target && !(await callerHoldsRole(db, req, req.params.id, target.roleId))) return reply.code(403).send({ error: ESCALATION_ERROR });
    }
    const result = await db.removeProjectMember(req.params.id, req.params.userId);
    if (result === 'not-found') return reply.code(404).send({ error: 'Not a member of this project.' });
    if (result === 'protected') return reply.code(403).send({ error: "The project owner's membership can't be removed here — unpublish the project locally instead." });
    await audit.record(req, { action: 'member.remove', projectId: req.params.id, target: req.params.userId });
    // Someone who leaves the project takes their shared accounts with them.
    for (const accountId of await db.unshareAccountsOwnedBy(req.params.id, req.params.userId)) {
      await audit.record(req, { action: 'account.unshare', projectId: req.params.id, target: accountId, detail: { reason: 'owner removed from the project' } });
    }
    return { ok: true };
  });

  app.patch('/api/projects/:id/members/:userId', async (req, reply) => {
    const projectId = req.params.id;
    if (!(await requirePermission(req, reply, db, projectId, 'project.manage_members'))) return;
    const { roleId } = req.body || {};
    const ownerUserId = await db.getProjectOwnerUserId(projectId);
    if (!(await isAssignableProjectRole(db, ownerUserId, roleId))) return reply.code(400).send({ error: 'Not a valid role for this project.' });
    if (req.params.userId === req.user.id) return reply.code(403).send({ error: "You can't change your own role." });
    const target = await db.findMembership(projectId, req.params.userId);
    if (target && target.roleId !== db.SYSTEM_ROLE_IDS.OWNER && !(await callerHoldsRole(db, req, projectId, target.roleId))) return reply.code(403).send({ error: ESCALATION_ERROR });
    if (!(await callerHoldsRole(db, req, projectId, roleId))) return reply.code(403).send({ error: ESCALATION_ERROR });
    const result = await db.changeMemberRole(projectId, req.params.userId, roleId);
    if (result === 'not-found') return reply.code(404).send({ error: 'Not a member of this project.' });
    if (result === 'protected') return reply.code(403).send({ error: "The project owner's role can't be changed here." });
    await audit.record(req, { action: 'member.role_change', projectId, target: req.params.userId, detail: { from: target ? target.roleId : null, to: roleId } });
    return { ok: true };
  });

  // Public: a person may not have an account yet. Shows a plain page; accepting requires being
  // signed in (the page itself prompts sign-in/sign-up first, preserving the token in the URL, since
  // /signup and /login are also public routes that don't consume anything here).
  app.get('/invitations/:token', async (req, reply) => {
    const token = req.params.token;
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
      return reply.code(400).type('text/html').send(INVITE_INVALID_HTML);
    }
    const inv = await db.findInvitationByToken(token);
    if (!inv) return reply.code(404).type('text/html').send(INVITE_INVALID_HTML);
    const project = await db.findProject(inv.projectId);
    return reply.type('text/html').send(INVITE_HTML(escapeHtml(project ? project.name : 'a project'), token));
  });
  app.post('/invitations/:token/accept', async (req, reply) => {
    const projectId = await db.acceptInvitation(req.params.token, req.user.id);
    if (!projectId) return reply.code(400).send({ error: 'This invitation is invalid or has already been used.' });
    await audit.record(req, { action: 'invitation.accept', projectId, target: req.user.id });
    return { ok: true, projectId };
  });
}

const INVITE_INVALID_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title></head><body><p>This invitation link is invalid or has expired.</p></body></html>`;
const INVITE_HTML = (projectName, token) => `<!doctype html><html><head><meta charset="utf-8"><title>spectoflow</title></head><body>
<p>You've been invited to <strong>${projectName}</strong>.</p>
<p><a href="/login">Sign in</a> or <a href="/signup">create an account</a> with this invitation's email, then come back to this page to accept.</p>
<button id="accept">Accept invitation</button><p id="err" style="color:#e0607a"></p>
<script>document.getElementById('accept').addEventListener('click',async()=>{
const r=await fetch('/invitations/${token}/accept',{method:'POST'});
if(r.ok) location.href='/'; else document.getElementById('err').textContent=(await r.json()).error||'Could not accept.';});</script></body></html>`;

module.exports = { registerSharing };
