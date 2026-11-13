'use strict';
/*
 * Repositories (D86): GitHub and GitLab connections, the repository a project is linked to, the runner, and the git flow that turns
 * a task into a pull request. Every route here is behind the session (src/auth.js); a state-changing one is also same-origin
 * checked (src/security.js). The page that drives them is the "Repositories" section of /connections (repos-page.js).
 *
 *   instance (platform.manage_integrations)
 *     POST   /api/integrations/github/manifest      {org?, public?} → what the browser posts to GitHub to create the App
 *     GET    /connect/github/manifest               GitHub's redirect back (code, state) → the App is converted and sealed in the vault
 *     PUT    /api/integrations/gitlab               {host, clientId, clientSecret}
 *     DELETE /api/integrations/:provider            {confirm:true} → also drops the connections and links that depended on it
 *   member
 *     GET    /connect/github/install · /connect/github/connect · /connect/github/installed · /connect/github/oauth
 *     GET    /connect/gitlab/start · /connect/gitlab/callback
 *     POST   /api/repos/connections/token           the pasted-token fallback
 *     GET    /api/repos/connections/:id/repos       the repository picker
 *     DELETE /api/repos/connections/:id
 *   project
 *     PUT / DELETE /api/projects/:id/repo           link / unlink            (project.manage_settings)
 *     POST   /api/projects/:id/repo/pull-request    push the task's branch and open the PR / MR   (project.write)
 *     POST   /api/repo/pull-request?p=<id>          the same, for the shared dashboard
 *     POST   /api/projects/:id/repo/sync            bring the runner's clone up to date           (project.write)
 *   runner
 *     POST   /api/runner/projects                   {machineId, connectionId, fullName} → clone it on the runner, publish it as a project
 *
 * Nothing secret is ever returned: a connection shows its label, account and (for a pasted token) the last four characters. A
 * credential is minted when a call needs it, handed to one machine for one git operation, and not kept (repos.js). Every connect,
 * disconnect, link, push and pull request is audited, with the actor — never a token.
 */
const repoAuth = require('../../../lib/repo-auth');
const { VaultError } = require('../vault');
const { ProviderError } = require('../providers/http');

const limit = (max) => ({ config: { rateLimit: { max, timeWindow: '15 minutes' } } });
const FLASH = { 'github-created': 1, 'github-connected': 1, 'github-requested': 1, 'gitlab-connected': 1, error: 1 };

function failure(reply, e) {
  if (e instanceof ProviderError) return reply.code([400, 409, 503].includes(e.status) ? e.status : 502).send({ error: e.message });
  if (e instanceof VaultError) return reply.code(e.code === 'unavailable' ? 503 : 409).send({ error: 'A stored credential could not be opened by the server (the vault key may have changed): connect again.' });
  throw e;
}
// The why-code a failed redirect flow carries back to the page (the page owns the wording; no free text travels in a URL).
const whyOf = (e) => (e instanceof ProviderError ? ({ 400: 'state', 403: 'denied', 404: 'none', 409: 'setup', 503: 'vault' }[e.status] || 'provider') : e instanceof VaultError ? 'vault' : 'provider');

// What the Repositories section of the Connections page shows. `projects` = the projects the member sees (with their permissions).
async function buildOverview({ db, registry, userId, baseUrl, github, projectIds }) {
  const [gh, gl, connections, canManage] = await Promise.all([db.getIntegration('github'), db.getIntegration('gitlab'), db.listConnectionsForOwner(userId), db.hasPlatformPermission(userId, 'platform.manage_integrations')]);
  const machines = (await db.listMachinesForOwner(userId)).filter((m) => !m.revoked_at);
  const links = await db.listProjectReposFor(projectIds);
  return {
    canManageIntegrations: canManage,
    github: gh ? { configured: true, slug: gh.slug, htmlUrl: gh.htmlUrl, publicApp: gh.publicApp, host: gh.host } : { configured: false, host: github.host },
    gitlab: gl ? { configured: true, host: gl.host } : { configured: false },
    redirectUris: baseUrl ? { gitlab: `${baseUrl}/connect/gitlab/callback`, github: `${baseUrl}/connect/github/oauth` } : null,
    connections: await Promise.all(connections.map(async (c) => ({
      id: c.id, provider: c.provider, kind: c.kind, host: c.host, label: c.label, accountLogin: c.accountLogin, keyHint: c.keyHint, createdAt: c.createdAt,
      linkedProjects: (await db.listLinkedProjectIds(c.id)),
    }))),
    runners: machines.filter((m) => registry.entry(m.id).runner).map((m) => ({ id: m.id, name: m.name, online: registry.status(m.id).connected })),
    links: Object.fromEntries(links.map((l) => [l.projectId, { provider: l.provider, fullName: l.fullName, webUrl: l.webUrl, defaultBranch: l.defaultBranch, connectionId: l.connectionId }])),
  };
}

async function registerRepos(app, { db, repos, relay, registry, audit, baseUrl, insecureDev }) {
  const guard = (fn) => async (req, reply) => { try { return await fn(req, reply); } catch (e) { return failure(reply, e); } };
  // The public origin: the configured BASE_URL, or — only under --insecure-dev — the one this request came to.
  const baseOf = (req) => baseUrl || (insecureDev ? `http://${req.headers.host}` : null);
  const needProject = async (req, reply, projectId, permission) => {
    const perms = await db.resolveProjectPermissions(req.user.id, projectId);
    if (!perms.size) { reply.code(404).send({ error: 'Unknown project.' }); return null; }
    if (!perms.has(permission)) { reply.code(403).send({ error: 'You do not have permission to do that on this project.' }); return null; }
    return perms;
  };
  const needPlatform = async (req, reply) => {
    if (await db.hasPlatformPermission(req.user.id, 'platform.manage_integrations')) return true;
    reply.code(403).send({ error: 'Only whoever runs this server can set up GitHub or GitLab.' });
    return false;
  };
  const flash = (reply, code, why) => reply.redirect(`/connections?repo=${FLASH[code] ? code : 'error'}${why ? `&why=${encodeURIComponent(why)}` : ''}#repositories`);
  const ownConnection = async (req, reply) => {
    const c = await db.findConnection(req.params.id);
    if (!c || c.ownerUserId !== req.user.id) { reply.code(404).send({ error: 'Connection not found.' }); return null; }
    return c;
  };
  const unlinkAudit = (req, projects, reason) => Promise.all(projects.map((projectId) => audit.record(req, { action: 'repo.unlink', projectId, detail: { reason } })));

  // ---- GitHub: the App (instance level) ----
  app.post('/api/integrations/github/manifest', limit(20), guard(async (req, reply) => {
    if (!(await needPlatform(req, reply))) return;
    const base = baseOf(req);
    if (!base) return reply.code(500).send({ error: 'This server has no BASE_URL.' });
    const out = await repos.startManifest({ userId: req.user.id, baseUrl: base, org: (req.body || {}).org, isPublic: (req.body || {}).public === true });
    await audit.record(req, { action: 'integration.github.start', detail: { org: (req.body || {}).org || null, public: (req.body || {}).public === true } });
    return out;
  }));
  app.get('/connect/github/manifest', limit(20), async (req, reply) => {
    try {
      if (!(await db.hasPlatformPermission(req.user.id, 'platform.manage_integrations'))) return flash(reply, 'error', 'denied');
      const q = req.query || {};
      const integ = await repos.finishManifest({ userId: req.user.id, code: q.code, state: q.state });
      await audit.record(req, { action: 'integration.github.create', target: integ.slug, detail: { appId: integ.appId, slug: integ.slug, public: integ.publicApp } });
      return flash(reply, 'github-created');
    } catch (e) { req.log.warn({ code: e.status }, 'github manifest conversion failed'); return flash(reply, 'error', whyOf(e)); }
  });
  app.put('/api/integrations/gitlab', limit(20), guard(async (req, reply) => {
    if (!(await needPlatform(req, reply))) return;
    const b = req.body || {};
    const integ = await repos.saveGitlab({ userId: req.user.id, host: b.host, clientId: b.clientId, clientSecret: b.clientSecret });
    await audit.record(req, { action: 'integration.gitlab.set', target: integ.host, detail: { host: integ.host, clientId: integ.clientId } });
    return { ok: true, gitlab: { configured: true, host: integ.host } };
  }));
  app.delete('/api/integrations/:provider', guard(async (req, reply) => {
    if (!(await needPlatform(req, reply))) return;
    const { provider } = req.params;
    if (provider !== 'github' && provider !== 'gitlab') return reply.code(404).send({ error: 'Unknown provider.' });
    if (!req.body || req.body.confirm !== true) return reply.code(400).send({ error: 'Confirm: removing it disconnects everyone who connected and unlinks their projects.' });
    if (!(await db.getIntegration(provider))) return reply.code(404).send({ error: 'It is not set up.' });
    const out = await db.deleteIntegration(provider);
    await audit.record(req, { action: `integration.${provider}.delete`, detail: { connections: out.connections, projects: out.projects.length } });
    await unlinkAudit(req, out.projects, `${provider} integration removed`);
    return { ok: true, ...out, projects: out.projects.length };
  }));

  // ---- GitHub: members connect (OAuth proves which installations they may use) ----
  app.get('/connect/github/install', async (req, reply) => {
    const integ = await db.getIntegration('github');
    if (!integ || !integ.slug) return flash(reply, 'error', 'setup');
    return reply.redirect(`${repos.github.web}/apps/${encodeURIComponent(integ.slug)}/installations/new`);
  });
  app.get('/connect/github/connect', limit(30), async (req, reply) => {
    try { return reply.redirect(await repos.startOAuth({ provider: 'github', userId: req.user.id, baseUrl: baseOf(req) })); }
    catch (e) { return flash(reply, 'error', whyOf(e)); }
  });
  // GitHub sends the member here after installing. `installation_id` is only a claim anyone can type: it is checked against what
  // GitHub says the member's own sign-in can use, in /connect/github/oauth.
  app.get('/connect/github/installed', limit(30), async (req, reply) => {
    const q = req.query || {};
    if (q.setup_action === 'request') return flash(reply, 'github-requested');
    const id = typeof q.installation_id === 'string' && /^\d{1,20}$/.test(q.installation_id) ? q.installation_id : null;
    try { return reply.redirect(await repos.startOAuth({ provider: 'github', userId: req.user.id, baseUrl: baseOf(req), installationId: id })); }
    catch (e) { return flash(reply, 'error', whyOf(e)); }
  });
  app.get('/connect/github/oauth', limit(30), async (req, reply) => {
    const q = req.query || {};
    if (q.error) return flash(reply, 'error', 'denied');
    try {
      const conns = await repos.finishGithubOAuth({ userId: req.user.id, baseUrl: baseOf(req), code: q.code, state: q.state });
      for (const c of conns) await audit.record(req, { action: 'repo.connect', target: c.id, detail: { provider: 'github', kind: 'app_installation', account: c.accountLogin } });
      return flash(reply, 'github-connected');
    } catch (e) { req.log.warn({ code: e.status }, 'github oauth failed'); return flash(reply, 'error', whyOf(e)); }
  });

  // ---- GitLab ----
  app.get('/connect/gitlab/start', limit(30), async (req, reply) => {
    try { return reply.redirect(await repos.startOAuth({ provider: 'gitlab', userId: req.user.id, baseUrl: baseOf(req) })); }
    catch (e) { return flash(reply, 'error', whyOf(e)); }
  });
  app.get('/connect/gitlab/callback', limit(30), async (req, reply) => {
    const q = req.query || {};
    if (q.error) return flash(reply, 'error', 'denied');
    try {
      const c = await repos.finishGitlabOAuth({ userId: req.user.id, baseUrl: baseOf(req), code: q.code, state: q.state });
      await audit.record(req, { action: 'repo.connect', target: c.id, detail: { provider: 'gitlab', kind: 'oauth', account: c.accountLogin, host: c.host } });
      return flash(reply, 'gitlab-connected');
    } catch (e) { req.log.warn({ code: e.status }, 'gitlab oauth failed'); return flash(reply, 'error', whyOf(e)); }
  });

  // ---- the pasted-token fallback, the picker, disconnecting ----
  app.post('/api/repos/connections/token', limit(20), guard(async (req) => {
    const b = req.body || {};
    const c = await repos.addToken({ userId: req.user.id, provider: b.provider, token: b.token, label: b.label, host: b.host });
    await audit.record(req, { action: 'repo.connect', target: c.id, detail: { provider: c.provider, kind: 'token', account: c.accountLogin, host: c.host } });
    return { connection: { id: c.id, provider: c.provider, kind: c.kind, label: c.label, accountLogin: c.accountLogin, keyHint: c.keyHint } };
  }));
  app.get('/api/repos/connections/:id/repos', limit(120), guard(async (req, reply) => {
    const c = await ownConnection(req, reply); if (!c) return;
    const page = Math.max(1, Math.min(50, Number((req.query || {}).page) || 1));
    return repos.listRepos(c, { q: typeof (req.query || {}).q === 'string' ? req.query.q.slice(0, 100) : undefined, page });
  }));
  app.delete('/api/repos/connections/:id', guard(async (req, reply) => {
    const c = await ownConnection(req, reply); if (!c) return;
    const { projects } = await db.deleteConnection(c.id);
    await audit.record(req, { action: 'repo.disconnect', target: c.id, detail: { provider: c.provider, kind: c.kind, account: c.accountLogin } });
    await unlinkAudit(req, projects, 'connection removed by its owner');
    return { ok: true, unlinked: projects.length };
  }));

  // ---- link a repository to a project ----
  app.put('/api/projects/:id/repo', limit(60), guard(async (req, reply) => {
    if (!(await needProject(req, reply, req.params.id, 'project.manage_settings'))) return;
    const { connectionId, fullName } = req.body || {};
    const conn = typeof connectionId === 'string' ? await db.findConnection(connectionId) : null;
    if (!conn || conn.ownerUserId !== req.user.id) return reply.code(400).send({ error: 'Choose one of your connections.' });
    const project = await db.findProject(req.params.id);
    if (!project || !project.published) return reply.code(404).send({ error: 'Unknown project.' });
    const repo = await repos.resolveRepo(conn, fullName);
    const link = await db.setProjectRepo(project.id, { connectionId: conn.id, provider: conn.provider, host: repo.host || conn.host, repoId: repo.id, fullName: repo.fullName, cloneUrl: repo.cloneUrl, webUrl: repo.webUrl, defaultBranch: repo.defaultBranch, linkedByUserId: req.user.id });
    await audit.record(req, { action: 'repo.link', projectId: project.id, target: link.fullName, detail: { provider: link.provider, connection: conn.id, branch: link.defaultBranch } });
    return { ok: true, repo: { provider: link.provider, fullName: link.fullName, webUrl: link.webUrl, defaultBranch: link.defaultBranch } };
  }));
  app.delete('/api/projects/:id/repo', guard(async (req, reply) => {
    if (!(await needProject(req, reply, req.params.id, 'project.manage_settings'))) return;
    const link = await db.getProjectRepo(req.params.id);
    if (!link) return reply.code(404).send({ error: 'No repository is linked to this project.' });
    await db.deleteProjectRepo(req.params.id);
    await audit.record(req, { action: 'repo.unlink', projectId: req.params.id, target: link.fullName, detail: { reason: 'unlinked by a member' } });
    return { ok: true };
  }));

  // Everything the git flow needs about a project: its row, link, connection, and that its machine is up.
  async function gitContext(req, reply, projectId) {
    const perms = await needProject(req, reply, projectId, 'project.write'); if (!perms) return null;
    const project = await db.findProject(projectId);
    const link = project && project.published ? await db.getProjectRepo(projectId) : null;
    if (!link) { reply.code(409).send({ error: 'No repository is linked to this project: link one on the Connections page first.' }); return null; }
    const conn = await db.findConnection(link.connectionId);
    if (!conn) { reply.code(409).send({ error: 'The connection this repository was linked through is gone: link it again.' }); return null; }
    if (!registry.status(project.machine_id).connected) { reply.code(503).send({ error: `${project.name} is offline.` }); return null; }
    return { project, link, conn };
  }
  const machineFailure = (reply, out) => {
    if (out.offline) return reply.code(503).send({ error: 'The machine is offline.' });
    if (out.timedOut) return reply.code(504).send({ error: 'The machine did not respond in time.' });
    return reply.code(out.error.status || 500).send({ error: out.error.message });
  };
  const forUser = async (req) => db.findUserById(req.user.id);

  async function pullRequest(req, reply, projectId, taskId) {
    if (typeof taskId !== 'string' || !repoAuth.TASK_ID_RE.test(taskId)) return reply.code(400).send({ error: 'Which task? (a task id like T-001)' });
    const ctx = await gitContext(req, reply, projectId); if (!ctx) return;
    const { project, link, conn } = ctx;
    const auth = await repos.authFor(conn, link, { user: await forUser(req), baseUrl: baseOf(req), write: true });
    const b = req.body || {};
    const pushed = await relay.callMachine(project.machine_id, { type: 'op', p: project.local_id, op: 'repo.push', args: { id: taskId, ...(typeof b.title === 'string' ? { title: b.title.slice(0, 200) } : {}), ...(typeof b.body === 'string' ? { body: b.body.slice(0, 4000) } : {}) }, actor: { userId: req.user.id }, repo: auth });
    if (!pushed.result) { await audit.record(req, { action: 'repo.push', projectId, target: taskId, detail: { status: (pushed.error && pushed.error.status) || (pushed.offline ? 503 : 504), repo: link.fullName } }); return machineFailure(reply, pushed); }
    const r = pushed.result;
    if (r.empty) return reply.code(409).send({ error: 'This task changed nothing yet: there is nothing to push.' });
    await audit.record(req, { action: 'repo.push', projectId, target: r.branch, detail: { status: 200, repo: link.fullName, sha: r.sha, files: r.files, replaced: !!r.replaced, provider: link.provider } });
    let pr;
    try { pr = await repos.openPullRequest(conn, link, { title: r.title, body: r.body, branch: r.branch, auth }); }
    catch (e) {
      await audit.record(req, { action: 'repo.pr', projectId, target: r.branch, detail: { status: 502, repo: link.fullName, error: e.message } });
      return reply.code(502).send({ error: `The branch ${r.branch} was pushed, but the ${link.provider === 'gitlab' ? 'merge' : 'pull'} request could not be opened: ${e.message}` });
    }
    await audit.record(req, { action: 'repo.pr', projectId, target: pr.url, detail: { status: 200, repo: link.fullName, number: pr.number, existing: !!pr.existing } });
    await relay.callMachine(project.machine_id, { type: 'op', p: project.local_id, op: 'repo.pr', args: { id: taskId, url: pr.url }, actor: { userId: req.user.id } }); // the task shows the link; best effort
    return { ok: true, url: pr.url, number: pr.number, branch: r.branch, existing: !!pr.existing };
  }
  app.post('/api/projects/:id/repo/pull-request', limit(60), guard((req, reply) => pullRequest(req, reply, req.params.id, (req.body || {}).id)));
  app.post('/api/repo/pull-request', limit(60), guard((req, reply) => pullRequest(req, reply, (req.query || {}).p, (req.body || {}).id)));

  app.post('/api/projects/:id/repo/sync', limit(60), guard(async (req, reply) => {
    const ctx = await gitContext(req, reply, req.params.id); if (!ctx) return;
    const { project, link, conn } = ctx;
    const auth = await repos.authFor(conn, link, { user: await forUser(req), baseUrl: baseOf(req), write: false });
    const out = await relay.callMachine(project.machine_id, { type: 'op', p: project.local_id, op: 'repo.sync', args: {}, actor: { userId: req.user.id }, repo: auth });
    await audit.record(req, { action: 'repo.sync', projectId: project.id, target: link.fullName, detail: { status: out.result ? 200 : (out.error && out.error.status) || 503 } });
    return out.result ? out.result : machineFailure(reply, out);
  }));

  // ---- a project hosted on a team runner ----
  app.post('/api/runner/projects', limit(30), guard(async (req, reply) => {
    const b = req.body || {};
    const machine = typeof b.machineId === 'string' ? await db.findMachine(b.machineId) : null;
    if (!machine || machine.owner_user_id !== req.user.id || machine.revoked_at) return reply.code(400).send({ error: 'Pick one of your own machines.' });
    if (!registry.entry(machine.id).runner) return reply.code(400).send({ error: 'That machine is not a team runner (it does not announce SPECTOFLOW_RUNNER=1).' });
    if (!registry.status(machine.id).connected) return reply.code(503).send({ error: 'The runner is offline.' });
    const conn = typeof b.connectionId === 'string' ? await db.findConnection(b.connectionId) : null;
    if (!conn || conn.ownerUserId !== req.user.id) return reply.code(400).send({ error: 'Choose one of your connections.' });
    const repo = await repos.resolveRepo(conn, b.fullName);
    const auth = await repos.authFor(conn, repo, { user: null, baseUrl: baseOf(req), write: false });
    const out = await relay.callMachine(machine.id, { type: 'provision', args: { repo: { provider: conn.provider, fullName: repo.fullName }, auth } });
    if (!out.result) { await audit.record(req, { action: 'runner.provision', target: repo.fullName, detail: { status: (out.error && out.error.status) || 503, machine: machine.id } }); return machineFailure(reply, out); }
    const project = await db.findByMachineLocal(machine.id, out.result.localId);
    if (!project) return reply.code(502).send({ error: 'The runner cloned the repository but the project did not appear on the server yet: refresh in a moment.' });
    const link = await db.setProjectRepo(project.id, { connectionId: conn.id, provider: conn.provider, host: repo.host || conn.host, repoId: repo.id, fullName: repo.fullName, cloneUrl: repo.cloneUrl, webUrl: repo.webUrl, defaultBranch: repo.defaultBranch, linkedByUserId: req.user.id });
    await audit.record(req, { action: 'runner.provision', projectId: project.id, target: repo.fullName, detail: { status: 200, machine: machine.id, cloned: out.result.cloned, initialized: out.result.initialized } });
    await audit.record(req, { action: 'repo.link', projectId: project.id, target: link.fullName, detail: { provider: link.provider, connection: conn.id, branch: link.defaultBranch, via: 'runner' } });
    return { ok: true, projectId: project.id, name: project.name, initialized: !!out.result.initialized, cloned: !!out.result.cloned };
  }));
}

module.exports = { registerRepos, buildOverview };
