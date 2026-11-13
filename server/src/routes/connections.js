'use strict';
/*
 * The Connections screen (D85): a member's agent accounts (an API key, or a subscription login declared on one of their
 * machines), where each is shared, and per project the shared accounts, the member's own choice of account, and — for those
 * who manage accounts — the switch that forbids personal accounts on the project.
 *
 *   GET  /connections                          the page
 *   GET  /api/connections                      everything the page shows (never a secret: a masked hint and a fingerprint)
 *   POST /api/accounts                         add one ({agent, kind, label, apiKey | machineId})
 *   DELETE /api/accounts/:id                   remove one (owner only; it stops being shared everywhere)
 *   POST /api/accounts/:id/share               share on a project ({projectId, acknowledged})
 *   DELETE /api/accounts/:id/share/:projectId  stop sharing (the owner, or someone with project.manage_accounts)
 *   PUT  /api/projects/:id/account-settings    {forbidPersonalAccounts}   (project.manage_accounts)
 *   PUT  /api/projects/:id/account-preference  {accountId|null}           (project.run_agents)
 *
 * An API key goes through the vault (vault.js) and is never returned again; a subscription login holds no secret at all —
 * spectoflow never collects or relays a subscription token (see lib/agent-accounts.js). Every change is audited.
 * The page escapes every string that came from a user (labels, project names, emails) before it reaches innerHTML.
 */
const agentAccounts = require('../../../lib/agent-accounts');
const { VaultError } = require('../vault');
const { buildOverview } = require('./repos');
const { REPOS_SECTION_HTML, REPOS_SCRIPT } = require('./repos-page');

const cleanLabel = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '');
const limit = (max) => ({ config: { rateLimit: { max, timeWindow: '15 minutes' } } });

function agentOfSnapshot(row) {
  try { const c = row && row.last_snapshot ? JSON.parse(row.last_snapshot).config : null; return (c && typeof c.agent === 'string' && c.agent) || 'claude'; } catch (_) { return 'claude'; }
}

async function registerConnections(app, { db, vault, audit, repos, registry, baseUrl, insecureDev }) {
  // 404 for someone who is not a member at all (as everywhere here), 403 for a member without the permission.
  async function need(req, reply, projectId, permission) {
    const perms = await db.resolveProjectPermissions(req.user.id, projectId);
    if (!perms.size) { reply.code(404).send({ error: 'Unknown project.' }); return null; }
    if (!perms.has(permission)) { reply.code(403).send({ error: 'You do not have permission to do that on this project.' }); return null; }
    return perms;
  }
  async function ownAccount(req, reply) {
    const a = await db.findAccount(req.params.id);
    if (!a || a.ownerUserId !== req.user.id) { reply.code(404).send({ error: 'Account not found.' }); return null; }
    return a;
  }

  app.get('/connections', async (_req, reply) => reply.type('text/html').send(CONNECTIONS_PAGE_HTML));

  app.get('/api/connections', async (req) => {
    const uid = req.user.id;
    const machines = (await db.listMachinesForOwner(uid)).filter((m) => !m.revoked_at).map((m) => ({ id: m.id, name: m.name }));
    const machineName = new Map(machines.map((m) => [m.id, m.name]));
    const accounts = await Promise.all((await db.listAccountsForOwner(uid)).map(async (a) => ({
      ...a, machineName: a.machineId ? machineName.get(a.machineId) || '(machine no longer available)' : null, sharedOn: await db.listSharedProjectIds(a.id),
    })));
    const projects = await Promise.all((await db.listPublishedProjectsForUser(uid)).map(async (p) => {
      const perms = await db.resolveProjectPermissions(uid, p.id);
      const canUse = perms.has('project.use_shared_accounts'), canManage = perms.has('project.manage_accounts');
      const shared = (canUse || canManage) ? (await db.listSharedAccounts(p.id)).map((a) => {
        const mine = a.ownerUserId === uid;
        return { id: a.id, agent: a.agent, kind: a.kind, label: a.label, ownerEmail: a.ownerEmail, mine, ...(mine ? { keyHint: a.keyHint, fingerprint: a.fingerprint } : {}) };
      }) : [];
      return {
        id: p.id, name: p.name, agent: agentOfSnapshot(p), machineId: p.machine_id,
        canLinkRepo: perms.has('project.manage_settings'), canShare: canUse, canManage, canRun: perms.has('project.run_agents'), canViewAudit: perms.has('project.view_audit'), canManageMembers: perms.has('project.manage_members'),
        forbidPersonal: await db.getForbidPersonal(p.id), preferredAccountId: await db.getPreferredAccount(p.id, uid), shared,
      };
    }));
    const baseOf = baseUrl || (insecureDev ? `http://${req.headers.host}` : null);
    const repositories = repos ? await buildOverview({ db, registry, userId: uid, baseUrl: baseOf, github: repos.github, projectIds: projects.map((p) => p.id) }) : undefined;
    if (repositories) for (const p of projects) { p.repo = repositories.links[p.id] || null; }
    return {
      repositories,
      vault: { available: vault.available, ephemeral: vault.ephemeral },
      agents: agentAccounts.AGENTS.map((a) => ({ id: a.id, label: a.label, apiKey: !!a.apiKeyEnv, note: agentAccounts.vendorNote(a.id) })),
      machines, accounts, projects, maxAccounts: db.MAX_ACCOUNTS_PER_USER,
    };
  });

  app.post('/api/accounts', limit(30), async (req, reply) => {
    const { agent, kind, apiKey, machineId } = req.body || {};
    const label = cleanLabel((req.body || {}).label);
    if (!agentAccounts.isAgent(agent)) return reply.code(400).send({ error: 'Choose one of the supported agents.' });
    if (!agentAccounts.KINDS.includes(kind)) return reply.code(400).send({ error: 'An account is an API key or a subscription login.' });
    if (!label) return reply.code(400).send({ error: 'Give the account a name.' });
    if ((await db.countAccountsForOwner(req.user.id)) >= db.MAX_ACCOUNTS_PER_USER) return reply.code(400).send({ error: `You can keep up to ${db.MAX_ACCOUNTS_PER_USER} accounts.` });
    const id = db.newAccountId();
    let row;
    if (kind === 'api_key') {
      if (!agentAccounts.apiKeyEnvFor(agent)) return reply.code(400).send({ error: `${agentAccounts.agentById(agent).label} has no documented API-key variable here: declare a subscription login instead.` });
      if (!vault.available) return reply.code(503).send({ error: 'This server has no vault key (SPECTOFLOW_VAULT_KEY), so it cannot store an API key. Ask its operator, or declare a subscription login.' });
      const bad = agentAccounts.validateApiKey(apiKey);
      if (bad) return reply.code(400).send({ error: bad });
      let envelope;
      try { envelope = vault.encrypt(apiKey, 'agent-account', id); }
      catch (e) { if (e instanceof VaultError) return reply.code(503).send({ error: e.message }); throw e; }
      row = await db.createAccount({ id, ownerUserId: req.user.id, agent, kind, label, secretEnvelope: envelope, keyHint: agentAccounts.keyHint(apiKey), fingerprint: agentAccounts.fingerprint(apiKey) });
    } else {
      if (apiKey !== undefined && apiKey !== null && apiKey !== '') return reply.code(400).send({ error: 'A subscription login holds no key: you sign in to the official CLI yourself, on the machine.' });
      const machine = typeof machineId === 'string' ? await db.findMachine(machineId) : null;
      if (!machine || machine.owner_user_id !== req.user.id || machine.revoked_at) return reply.code(400).send({ error: 'Pick one of your machines: a subscription login lives on the machine where you signed in.' });
      row = await db.createAccount({ id, ownerUserId: req.user.id, agent, kind, label, machineId });
    }
    await audit.record(req, { action: 'account.create', target: row.id, detail: { agent, kind, label, ...(kind === 'api_key' ? { fingerprint: row.fingerprint } : { machineId }) } });
    return { account: row };
  });

  app.delete('/api/accounts/:id', async (req, reply) => {
    const account = await ownAccount(req, reply); if (!account) return;
    const { projects } = await db.deleteAccount(account.id);
    await audit.record(req, { action: 'account.delete', target: account.id, detail: { agent: account.agent, kind: account.kind, label: account.label } });
    for (const projectId of projects) await audit.record(req, { action: 'account.unshare', projectId, target: account.id, detail: { reason: 'account deleted by its owner' } });
    return { ok: true };
  });

  app.post('/api/accounts/:id/share', limit(60), async (req, reply) => {
    const account = await ownAccount(req, reply); if (!account) return;
    const { projectId, acknowledged } = req.body || {};
    if (typeof projectId !== 'string' || !projectId) return reply.code(400).send({ error: 'Choose a project.' });
    if (!(await need(req, reply, projectId, 'project.use_shared_accounts'))) return;
    const project = await db.findProject(projectId);
    if (!project || !project.published) return reply.code(404).send({ error: 'Unknown project.' });
    if (account.kind === 'subscription') {
      if (account.machineId !== project.machine_id) return reply.code(400).send({ error: 'A subscription login lives on one machine: it can only be shared on a project that runs on that machine.' });
      if (acknowledged !== true) return reply.code(400).send({ error: 'Read the vendor rules and confirm before sharing a personal subscription.', reminder: agentAccounts.vendorNote(account.agent) });
    }
    const added = await db.shareAccount(projectId, account.id, req.user.id);
    if (added) await audit.record(req, { action: 'account.share', projectId, target: account.id, detail: { agent: account.agent, kind: account.kind, label: account.label, ...(account.kind === 'subscription' ? { vendorRulesAcknowledged: true } : {}) } });
    return { ok: true, shared: added };
  });

  app.delete('/api/accounts/:id/share/:projectId', async (req, reply) => {
    const { id, projectId } = req.params;
    const account = await db.findAccount(id);
    if (!account || !(await db.isShared(projectId, id))) return reply.code(404).send({ error: 'That account is not shared on this project.' });
    const byOwner = account.ownerUserId === req.user.id;
    if (!byOwner && !(await need(req, reply, projectId, 'project.manage_accounts'))) return;
    await db.unshareAccount(projectId, id);
    await audit.record(req, { action: 'account.unshare', projectId, target: id, detail: { by: byOwner ? 'owner' : 'project admin' } });
    return { ok: true };
  });

  app.put('/api/projects/:id/account-settings', async (req, reply) => {
    if (!(await need(req, reply, req.params.id, 'project.manage_accounts'))) return;
    const v = req.body && req.body.forbidPersonalAccounts;
    if (typeof v !== 'boolean') return reply.code(400).send({ error: 'forbidPersonalAccounts must be true or false.' });
    await db.setForbidPersonal(req.params.id, v);
    await audit.record(req, { action: 'project.accounts_policy', projectId: req.params.id, detail: { forbidPersonalAccounts: v } });
    return { ok: true, forbidPersonalAccounts: v };
  });

  app.put('/api/projects/:id/account-preference', async (req, reply) => {
    const perms = await need(req, reply, req.params.id, 'project.run_agents'); if (!perms) return;
    const accountId = req.body && req.body.accountId;
    if (accountId !== null && accountId !== undefined) {
      if (typeof accountId !== 'string') return reply.code(400).send({ error: 'accountId must be an account id, or null for automatic.' });
      const account = await db.findAccount(accountId);
      const personal = account && account.ownerUserId === req.user.id && !(await db.getForbidPersonal(req.params.id));
      const shared = account && perms.has('project.use_shared_accounts') && (await db.isShared(req.params.id, accountId));
      if (!personal && !shared) return reply.code(400).send({ error: 'That account is not one you can use on this project.' });
    }
    await db.setPreferredAccount(req.params.id, req.user.id, accountId || null);
    await audit.record(req, { action: 'account.preference', projectId: req.params.id, target: accountId || null });
    return { ok: true };
  });
}

const CONNECTIONS_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>spectoflow — connections</title>
<style>body{font:14px system-ui;background:#0f1116;color:#e7e9f2;max-width:820px;margin:32px auto;padding:0 16px}
h1{font-size:17px} h2{font-size:15px;border-bottom:1px solid #2a2e3d;padding-bottom:6px;margin-top:28px} h3{font-size:14px;margin:18px 0 6px}
a{color:#7c5cff}
.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid #1e2130;flex-wrap:wrap}
.row .main{flex:1;min-width:220px;overflow-wrap:anywhere}
.muted{color:#8b93a6;font-size:12.5px}
.chip{display:inline-block;background:#1e2130;border:1px solid #2a2e3d;border-radius:12px;padding:1px 9px;margin:2px 4px 2px 0;font-size:12px}
.chip button{border:none;background:none;color:#e0607a;padding:0 0 0 4px;cursor:pointer}
.box{background:#171922;border:1px solid #2a2e3d;border-radius:8px;padding:12px 14px;margin:10px 0}
.warn{border-color:#8a6d2a;color:#e8d29a}
select,button,input{padding:6px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2;cursor:pointer;max-width:100%}
input[type=text],input[type=password]{cursor:text}
form.add{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.err{color:#e0607a;min-height:18px}
.ctl{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
@media (max-width:560px){body{margin:16px auto}}</style></head><body>
<h1>Connections</h1>
<p class="muted"><a href="/projects">Projects</a> · <a href="/account">Account</a> · <a href="/roles">Roles</a></p>
<p class="err" id="msg"></p>
<div id="vault"></div>

<h2>Your agent accounts</h2>
<p class="muted">An API key is stored encrypted on this server and is never shown again. A subscription login holds nothing here: you sign in to the agent’s official CLI yourself, on your machine, and spectoflow only records that it exists and who may use it.</p>
<div id="accounts"></div>

<h2>Add an account</h2>
<form class="add" id="addForm">
  <select id="agent" aria-label="Agent"></select>
  <select id="kind" aria-label="Kind"><option value="api_key">API key</option><option value="subscription">Subscription login</option></select>
  <input type="text" id="label" placeholder="Name (e.g. Work key)" maxlength="100" aria-label="Name" />
  <input type="password" id="apiKey" placeholder="API key" autocomplete="off" aria-label="API key" />
  <select id="machine" aria-label="Machine"></select>
  <button type="submit">Add</button>
</form>
<div id="vendor"></div>
<p class="err" id="addErr"></p>

<h2>Projects</h2>
<div id="projects"></div>

${REPOS_SECTION_HTML}

<script>
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
async function j(url, opts) { const r = await fetch(url, opts); let body = {}; try { body = await r.json(); } catch (e) {} return { ok: r.ok, status: r.status, body }; }
const send = (method, url, data) => j(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) });
let state = null;
const say = (m) => { document.getElementById('msg').textContent = m || ''; };
const agentLabel = (id) => { const a = state.agents.find(x => x.id === id); return a ? a.label : id; };
const kindLabel = (k) => k === 'api_key' ? 'API key' : 'subscription login';
const link = (note) => (note && /^https:\\/\\//.test(note.url || '')) ? ' <a href="' + esc(note.url) + '" target="_blank" rel="noopener noreferrer">Official terms</a>' : '';
function vendorBox(agent) {
  const a = state.agents.find(x => x.id === agent);
  return a ? '<div class="box warn"><strong>Before you use a personal subscription</strong><br>' + esc(a.note.text) + link(a.note) + '</div>' : '';
}

function accountRow(a) {
  const detail = a.kind === 'api_key' ? 'key ' + esc(a.keyHint || '') + ' · fingerprint ' + esc(a.fingerprint || '') : 'signed in on ' + esc(a.machineName || 'a machine');
  const shared = state.projects.filter(p => a.sharedOn.includes(p.id));
  const chips = shared.map(p => '<span class="chip">' + esc(p.name) + ' <button title="Stop sharing" data-unshare="' + esc(a.id) + '" data-project="' + esc(p.id) + '">×</button></span>').join('');
  const targets = state.projects.filter(p => p.canShare && !a.sharedOn.includes(p.id) && (a.kind === 'api_key' || p.machineId === a.machineId));
  const options = targets.map(p => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  const ack = a.kind === 'subscription' ? '<div class="box warn" style="margin:6px 0">' + esc(state.agents.find(x => x.id === a.agent).note.text) + link(state.agents.find(x => x.id === a.agent).note)
    + '<br><label><input type="checkbox" data-ack="' + esc(a.id) + '" /> I have read this and want to share my login</label></div>' : '';
  const share = targets.length ? ack + '<div class="ctl"><select data-share-target="' + esc(a.id) + '">' + options + '</select><button data-share="' + esc(a.id) + '">Share on project</button></div>' : '';
  return '<div class="row"><div class="main"><strong>' + esc(a.label) + '</strong> <span class="muted">' + esc(agentLabel(a.agent)) + ' · ' + kindLabel(a.kind) + ' · ' + detail + '</span>'
    + '<div>' + (chips ? 'Shared on ' + chips : '<span class="muted">Not shared</span>') + '</div>' + share + '</div>'
    + '<button data-delete="' + esc(a.id) + '">Delete</button></div>';
}

function projectBlock(p) {
  const own = state.accounts.filter(a => a.agent === p.agent && (a.kind === 'api_key' || a.machineId === p.machineId));
  const usable = [];
  if (!p.forbidPersonal) own.forEach(a => usable.push({ id: a.id, text: a.label + ' (yours)' }));
  p.shared.filter(s => s.agent === p.agent && !usable.some(u => u.id === s.id)).forEach(s => usable.push({ id: s.id, text: s.label + ' (' + (s.mine ? 'yours, shared' : 'shared by ' + s.ownerEmail) + ')' }));
  const pref = p.canRun ? '<div class="ctl" style="margin:8px 0">Run agents with <select data-pref="' + esc(p.id) + '"><option value="">Automatic</option>'
    + usable.map(u => '<option value="' + esc(u.id) + '"' + (u.id === p.preferredAccountId ? ' selected' : '') + '>' + esc(u.text) + '</option>').join('')
    + '</select><span class="muted">The project’s agent is ' + esc(agentLabel(p.agent)) + '. Automatic: your own account, else a shared one, else the machine’s own login.</span></div>' : '';
  const sharedRows = p.shared.map(s => '<div class="row"><div class="main">' + esc(s.label) + ' <span class="muted">' + esc(agentLabel(s.agent)) + ' · ' + kindLabel(s.kind) + ' · ' + (s.mine ? 'yours' : esc(s.ownerEmail))
    + (s.keyHint ? ' · key ' + esc(s.keyHint) : '') + '</span></div>' + ((s.mine || p.canManage) ? '<button data-unshare="' + esc(s.id) + '" data-project="' + esc(p.id) + '">Stop sharing</button>' : '') + '</div>').join('');
  const forbid = p.canManage ? '<label class="ctl" style="margin:8px 0"><input type="checkbox" data-forbid="' + esc(p.id) + '"' + (p.forbidPersonal ? ' checked' : '') + ' /> Forbid personal accounts on this project: only shared accounts may run agents</label>' : (p.forbidPersonal ? '<p class="muted">Personal accounts are forbidden on this project: only shared accounts run agents.</p>' : '');
  const links = '<span class="muted">' + (p.canManageMembers ? '<a href="/projects/' + encodeURIComponent(p.id) + '/members">Members</a>' : '') + (p.canViewAudit ? ' · <a href="/projects/' + encodeURIComponent(p.id) + '/audit">Audit log</a>' : '') + '</span>';
  return '<div class="box"><h3 style="margin-top:0">' + esc(p.name) + ' ' + links + '</h3>' + forbid + pref + (typeof repoProjectLine === 'function' ? repoProjectLine(p) : '')
    + (p.canShare || p.canManage ? '<div class="muted">Shared accounts</div>' + (sharedRows || '<p class="muted">None yet.</p>') : '<p class="muted">You cannot use or share accounts on this project.</p>') + '</div>';
}

function fillForm() {
  const agent = document.getElementById('agent'), kind = document.getElementById('kind'), machine = document.getElementById('machine');
  const keep = agent.value;
  agent.innerHTML = state.agents.map(a => '<option value="' + esc(a.id) + '">' + esc(a.label) + '</option>').join('');
  if (keep) agent.value = keep;
  machine.innerHTML = state.machines.length ? state.machines.map(m => '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>').join('') : '<option value="">(no machine yet)</option>';
  const a = state.agents.find(x => x.id === agent.value);
  const apiKeyOk = a && a.apiKey && state.vault.available;
  kind.querySelector('option[value=api_key]').disabled = !apiKeyOk;
  if (!apiKeyOk && kind.value === 'api_key') kind.value = 'subscription';
  document.getElementById('apiKey').style.display = kind.value === 'api_key' ? '' : 'none';
  machine.style.display = kind.value === 'subscription' ? '' : 'none';
  document.getElementById('vendor').innerHTML = kind.value === 'subscription' ? vendorBox(agent.value) : '';
}

async function load() {
  const r = await j('/api/connections');
  if (!r.ok) { say(r.body.error || 'Could not load your connections.'); return; }
  state = r.body;
  document.getElementById('vault').innerHTML = !state.vault.available
    ? '<div class="box warn">This server has no vault key, so it cannot store API keys. Subscription logins still work. The operator sets <code>SPECTOFLOW_VAULT_KEY</code> to enable keys.</div>'
    : (state.vault.ephemeral ? '<div class="box warn">Development vault: keys stored now cannot be read after this server restarts.</div>' : '');
  document.getElementById('accounts').innerHTML = state.accounts.length ? state.accounts.map(accountRow).join('') : '<p class="muted">You have not added an account yet.</p>';
  document.getElementById('projects').innerHTML = state.projects.length ? state.projects.map(projectBlock).join('') : '<p class="muted">No project is shared with you yet.</p>';
  fillForm();
  if (typeof renderRepos === 'function') renderRepos();
}

document.getElementById('agent').addEventListener('change', fillForm);
document.getElementById('kind').addEventListener('change', fillForm);
document.getElementById('addForm').addEventListener('submit', async (e) => {
  e.preventDefault(); document.getElementById('addErr').textContent = '';
  const kind = document.getElementById('kind').value;
  const data = { agent: document.getElementById('agent').value, kind, label: document.getElementById('label').value };
  if (kind === 'api_key') data.apiKey = document.getElementById('apiKey').value; else data.machineId = document.getElementById('machine').value;
  const r = await send('POST', '/api/accounts', data);
  if (!r.ok) { document.getElementById('addErr').textContent = r.body.error || 'Could not add the account.'; return; }
  document.getElementById('apiKey').value = ''; document.getElementById('label').value = '';
  load();
});
document.addEventListener('click', async (e) => {
  const d = e.target.dataset || {};
  say('');
  if (d.delete) { if (!window.confirm('Delete this account? It stops being shared everywhere.')) return; const r = await j('/api/accounts/' + encodeURIComponent(d.delete), { method: 'DELETE' }); if (!r.ok) say(r.body.error); load(); }
  if (d.unshare) { const r = await j('/api/accounts/' + encodeURIComponent(d.unshare) + '/share/' + encodeURIComponent(d.project), { method: 'DELETE' }); if (!r.ok) say(r.body.error); load(); }
  if (d.share) {
    const sel = document.querySelector('[data-share-target="' + CSS.escape(d.share) + '"]');
    const ack = document.querySelector('[data-ack="' + CSS.escape(d.share) + '"]');
    const r = await send('POST', '/api/accounts/' + encodeURIComponent(d.share) + '/share', { projectId: sel && sel.value, acknowledged: !!(ack && ack.checked) });
    if (!r.ok) say(r.body.error); load();
  }
});
document.addEventListener('change', async (e) => {
  const d = e.target.dataset || {};
  if (d.pref !== undefined && d.pref) { const r = await send('PUT', '/api/projects/' + encodeURIComponent(d.pref) + '/account-preference', { accountId: e.target.value || null }); say(r.ok ? '' : r.body.error); load(); }
  if (d.forbid) { const r = await send('PUT', '/api/projects/' + encodeURIComponent(d.forbid) + '/account-settings', { forbidPersonalAccounts: e.target.checked }); say(r.ok ? '' : r.body.error); load(); }
});
load();
${REPOS_SCRIPT}
</script></body></html>`;

module.exports = { registerConnections, CONNECTIONS_PAGE_HTML };
