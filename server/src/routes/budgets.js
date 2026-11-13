'use strict';
/*
 * A project's budgets (D87): what the team lets agent runs on a project spend, per run, per UTC day and month, in USD and tokens — for
 * the project as a whole and, inside it, for each shared agent account. Set by whoever holds `project.manage_budgets` (Owner and Admin),
 * visible to every member of the project; every change is written to the audit log with who made it.
 *
 *   GET    /api/projects/:id/budgets           { budgets:{project, accounts:{id:limits}}, accounts:[shared], spent:{day, month, accounts}, canManage }
 *   PUT    /api/projects/:id/budgets           { scope?: 'project'|'account', accountId?, perRunUsd?, perDayUsd?, perMonthUsd?, perDayTokens?, perMonthTokens? }
 *                                              a null value removes that ceiling; a scope left with none is removed
 *   DELETE /api/projects/:id/budgets/:scope    scope = 'project' or 'account:<id>'
 *   GET    /projects/:id/budgets               the page
 *
 * The relay (relay.js) is what enforces them: it refuses to start a run over budget (402, audited) and tells the machine how much room is left.
 * The page follows the codebase's page pattern: every string that came from a user or the database (account labels, owners' emails) goes
 * through esc() before it reaches innerHTML.
 */
const { validateLimits, LIMITS, dayOf, monthOf } = require('../models/budgets');

async function registerBudgets(app, { db, audit }) {
  const denied = (reply) => reply.code(403).send({ error: 'You do not have permission to do that on this project.' });

  app.get('/api/projects/:id/budgets', async (req, reply) => {
    const perms = await db.resolveProjectPermissions(req.user.id, req.params.id);
    if (!perms.has('project.read')) return denied(reply);
    const now = Date.now();
    const budgets = await db.getBudgets(req.params.id);
    const accounts = (await db.listSharedAccounts(req.params.id)).map((a) => ({ id: a.id, label: a.label, agent: a.agent, kind: a.kind, ownerEmail: a.ownerEmail }));
    const spent = { day: await db.sumUsage(req.params.id, { day: dayOf(now) }), month: await db.sumUsage(req.params.id, { month: monthOf(now) }), accounts: {} };
    for (const id of Object.keys(budgets.accounts)) spent.accounts[id] = { day: await db.sumUsage(req.params.id, { day: dayOf(now), accountId: id }), month: await db.sumUsage(req.params.id, { month: monthOf(now), accountId: id }) };
    return { budgets, accounts, spent, canManage: perms.has('project.manage_budgets'), limits: LIMITS };
  });

  app.put('/api/projects/:id/budgets', async (req, reply) => {
    const perms = await db.resolveProjectPermissions(req.user.id, req.params.id);
    if (!perms.has('project.manage_budgets')) return denied(reply);
    const body = req.body || {};
    const err = validateLimits(body);
    if (err) return reply.code(400).send({ error: err });
    let accountId = null;
    if (body.scope === 'account' || body.accountId) {
      if (typeof body.accountId !== 'string' || !(await db.isShared(req.params.id, body.accountId))) return reply.code(400).send({ error: 'That account is not shared on this project.' });
      accountId = body.accountId;
    } else if (body.scope !== undefined && body.scope !== 'project') return reply.code(400).send({ error: 'scope is "project" or "account".' });
    const limits = {};
    for (const k of LIMITS) if (body[k] !== undefined) limits[k] = body[k];
    if (!Object.keys(limits).length) return reply.code(400).send({ error: 'Nothing to change: send at least one ceiling (or null to remove it).' });
    const now = await db.setBudget(req.params.id, accountId, limits, req.user.id);
    // (written as text: the audit log masks any key that has "token" in its name, and perDayTokens is a budget, not a secret)
    const text = now ? LIMITS.filter((k) => now[k] !== null).map((k) => `${k} ${now[k]}`).join(' · ') : 'none';
    await audit.record(req, { action: now ? 'budget.set' : 'budget.remove', projectId: req.params.id, target: accountId ? `account:${accountId}` : 'project', detail: { limits: text, changed: Object.keys(limits) } });
    return { ok: true, scope: accountId ? `account:${accountId}` : 'project', limits: now };
  });

  app.delete('/api/projects/:id/budgets/:scope', async (req, reply) => {
    const perms = await db.resolveProjectPermissions(req.user.id, req.params.id);
    if (!perms.has('project.manage_budgets')) return denied(reply);
    const m = /^(project|account:([A-Za-z0-9_-]{1,40}))$/.exec(req.params.scope);
    if (!m) return reply.code(400).send({ error: 'scope is "project" or "account:<id>".' });
    const removed = await db.deleteBudget(req.params.id, m[2] || null);
    if (removed) await audit.record(req, { action: 'budget.remove', projectId: req.params.id, target: req.params.scope, detail: {} });
    return { ok: true, removed };
  });

  app.get('/projects/:id/budgets', async (_req, reply) => reply.type('text/html').send(BUDGETS_PAGE_HTML));
}

const BUDGETS_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>spectoflow — budgets</title>
<style>body{font:14px system-ui;background:#0f1116;color:#e7e9f2;max-width:760px;margin:32px auto;padding:0 16px}
h1{font-size:17px} h2{font-size:15px;border-bottom:1px solid #2a2e3d;padding-bottom:6px;margin-top:26px} a{color:#7c5cff}
.muted{color:#8b93a6;font-size:12.5px}
form{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end;margin:10px 0 4px}
label{display:flex;flex-direction:column;gap:3px;font-size:12.5px;color:#9aa0b4}
input,button{padding:6px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2}
button{cursor:pointer}
.bar{height:6px;border-radius:3px;background:#1e2130;margin-top:4px;overflow:hidden} .bar i{display:block;height:100%;background:#7c5cff} .bar.over i{background:#e0607a}
.err{color:#e0607a} .ok{color:#5cc98a}
.row{padding:8px 0;border-bottom:1px solid #1e2130}</style></head><body>
<h1>Budgets</h1>
<p><a id="back" href="#">Members</a> · <a id="audit" href="#">Audit log</a> · <a href="/projects">Projects</a></p>
<p class="muted">What agent runs on this project may spend. A run over a ceiling does not start; a run that crosses one while it works is stopped. Days and months are UTC. Costs are what the agent reported (a run stopped before it could report counts with an estimate); tokens are everything that went through the model.</p>
<p id="msg"></p>
<div id="root"></div>
<script>
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
const projectId = location.pathname.split('/')[2];
const base = '/api/projects/' + encodeURIComponent(projectId) + '/budgets';
document.getElementById('back').href = '/projects/' + encodeURIComponent(projectId) + '/members';
document.getElementById('audit').href = '/projects/' + encodeURIComponent(projectId) + '/audit';
const FIELDS = [['perRunUsd','Per run (USD)'],['perDayUsd','Per day (USD)'],['perMonthUsd','Per month (USD)'],['perDayTokens','Per day (tokens)'],['perMonthTokens','Per month (tokens)']];
const money = v => '$' + Number(v).toFixed(2);
function bar(spent, limit, fmt) {
  if (limit === null || limit === undefined) return '';
  const pct = Math.min(100, Math.round(spent / limit * 100));
  return '<div class="bar' + (spent >= limit ? ' over' : '') + '"><i style="width:' + pct + '%"></i></div><div class="muted">' + esc(fmt(spent)) + ' of ' + esc(fmt(limit)) + '</div>';
}
function form(scope, accountId, limits, spent, canManage) {
  const l = limits || {};
  const s = spent || {};
  const inputs = FIELDS.map(([k, label]) => '<label>' + esc(label) + '<input name="' + k + '" inputmode="decimal" value="' + (l[k] === null || l[k] === undefined ? '' : esc(l[k])) + '"' + (canManage ? '' : ' disabled') + ' placeholder="no limit"></label>').join('');
  const bars = bar((s.day || {}).usd || 0, l.perDayUsd, money) + bar((s.month || {}).usd || 0, l.perMonthUsd, money)
    + bar((s.day || {}).tokens || 0, l.perDayTokens, n => Math.round(n) + ' tokens') + bar((s.month || {}).tokens || 0, l.perMonthTokens, n => Math.round(n) + ' tokens');
  return '<form data-scope="' + esc(scope) + '" data-account="' + esc(accountId || '') + '">' + inputs + (canManage ? '<button type="submit">Save</button>' : '') + '</form>' + bars;
}
async function load() {
  const r = await fetch(base);
  const body = await r.json();
  if (!r.ok) { document.getElementById('root').innerHTML = '<p class="err">' + esc(body.error || 'Could not load the budgets.') + '</p>'; return; }
  const can = body.canManage;
  let html = '<h2>Whole project</h2>' + form('project', '', body.budgets.project, body.spent, can);
  html += '<h2>Per shared agent account</h2>';
  if (!body.accounts.length) html += '<p class="muted">No agent account is shared on this project.</p>';
  for (const a of body.accounts) {
    html += '<div class="row"><b>' + esc(a.label) + '</b> <span class="muted">' + esc(a.agent) + ' · ' + esc(a.kind) + ' · ' + esc(a.ownerEmail || '') + '</span>' + form('account', a.id, body.budgets.accounts[a.id], body.spent.accounts[a.id], can) + '</div>';
  }
  if (!can) html += '<p class="muted">You can see the budgets; changing them needs the "Set the project’s agent budgets" permission (Owner and Admin).</p>';
  document.getElementById('root').innerHTML = html;
}
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('form[data-scope]');
  if (!f) return;
  e.preventDefault();
  const body = { scope: f.dataset.scope };
  if (f.dataset.account) body.accountId = f.dataset.account;
  const m = document.getElementById('msg');
  for (const [k, label] of FIELDS) {
    const v = f.elements[k].value.trim();
    if (v !== '' && !isFinite(Number(v))) { m.className = 'err'; m.textContent = label + ' must be a number (or empty for no limit).'; return; }
    body[k] = v === '' ? null : Number(v);
  }
  const r = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  m.className = r.ok ? 'ok' : 'err';
  m.textContent = r.ok ? 'Saved.' : (out.error || 'Could not save.');
  if (r.ok) load();
});
load();
</script></body></html>`;

module.exports = { registerBudgets, BUDGETS_PAGE_HTML };
