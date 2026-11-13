'use strict';
/*
 * A project's audit log (D85): `GET /api/projects/:id/audit` (permission `project.view_audit`, Owner and Admin by default),
 * paginated by id (`limit`, `before`, optional `action` prefix filter), and the page `/projects/:id/audit` that reads it.
 *
 * The page follows the codebase's page pattern (inline HTML + script, every string that came from a user or the database —
 * actor emails, targets, label and project names inside `detail` — goes through esc() before it reaches innerHTML; this
 * codebase has had five XSS bugs of exactly that class). The page shell itself carries no data and no check: the API it
 * calls is what enforces the permission.
 */
async function registerAudit(app, { db }) {
  app.get('/api/projects/:id/audit', async (req, reply) => {
    const perms = await db.resolveProjectPermissions(req.user.id, req.params.id);
    if (!perms.has('project.view_audit')) return reply.code(403).send({ error: 'You do not have permission to do that on this project.' });
    const q = req.query || {};
    return db.listAudit({ projectId: req.params.id, action: q.action, before: q.before, limit: q.limit });
  });
  app.get('/projects/:id/audit', async (_req, reply) => reply.type('text/html').send(AUDIT_PAGE_HTML));
}

const AUDIT_PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>spectoflow — audit</title>
<style>body{font:14px system-ui;background:#0f1116;color:#e7e9f2;max-width:960px;margin:32px auto;padding:0 16px}
h1{font-size:17px} a{color:#7c5cff}
.bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0}
select,button{padding:5px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2;cursor:pointer}
.entry{display:grid;grid-template-columns:150px 1fr;gap:2px 12px;padding:9px 0;border-bottom:1px solid #1e2130}
.when{color:#8b93a6;font-size:12.5px}
.act{font-weight:600;overflow-wrap:anywhere}
.who,.detail{color:#9aa0b4;font-size:12.5px;overflow-wrap:anywhere}
.detail code{background:#1e2130;border-radius:4px;padding:1px 5px}
.err{color:#e0607a}
@media (max-width:560px){.entry{grid-template-columns:1fr}}</style></head><body>
<h1>Audit log</h1>
<p><a href="/connections">Connections</a> · <a id="members" href="#">Members</a> · <a href="/projects">Projects</a></p>
<div class="bar"><label>Show <select id="filter">
  <option value="">everything</option><option value="op.">operations (writes and runs)</option><option value="run.">refused runs</option>
  <option value="account.">agent accounts</option><option value="member.">members and invitations</option><option value="project.">project settings</option>
  <option value="budget.">budgets</option><option value="repo.">repositories (connect, link, push, pull request)</option><option value="integration.">GitHub / GitLab setup</option><option value="runner.">runner</option>
</select></label></div>
<p class="err" id="err"></p>
<div id="entries"></div>
<p><button id="more" style="display:none">Load more</button></p>
<script>
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
const projectId = location.pathname.split('/')[2];
document.getElementById('members').href = '/projects/' + encodeURIComponent(projectId) + '/members';
let nextBefore = null;
function detailText(d) {
  const keys = Object.keys(d || {});
  if (!keys.length) return '';
  return keys.map(k => '<code>' + esc(k) + '</code> ' + esc(typeof d[k] === 'object' ? JSON.stringify(d[k]) : d[k])).join(' · ');
}
function row(e) {
  const who = e.actor ? (e.actor.email || e.actor.id) : 'system';
  return '<div class="entry"><div class="when">' + esc(e.at) + '</div><div><div class="act">' + esc(e.action) + (e.target ? ' — ' + esc(e.target) : '') + '</div>'
    + '<div class="who">' + esc(who) + (e.ipHash ? ' · origin ' + esc(e.ipHash.slice(0, 8)) : '') + '</div>'
    + (Object.keys(e.detail || {}).length ? '<div class="detail">' + detailText(e.detail) + '</div>' : '') + '</div></div>';
}
async function load(append) {
  const f = document.getElementById('filter').value;
  const url = '/api/projects/' + encodeURIComponent(projectId) + '/audit?limit=50' + (f ? '&action=' + encodeURIComponent(f) : '') + (append && nextBefore ? '&before=' + nextBefore : '');
  const r = await fetch(url);
  const body = await r.json();
  document.getElementById('err').textContent = r.ok ? '' : (body.error || 'Could not load the audit log.');
  if (!r.ok) return;
  const html = body.entries.map(row).join('');
  const box = document.getElementById('entries');
  box.innerHTML = append ? box.innerHTML + html : (html || '<p style="color:#8b93a6">Nothing recorded yet.</p>');
  nextBefore = body.nextBefore;
  document.getElementById('more').style.display = nextBefore ? '' : 'none';
}
document.getElementById('filter').addEventListener('change', () => { nextBefore = null; load(false); });
document.getElementById('more').addEventListener('click', () => load(true));
load(false);
</script></body></html>`;

module.exports = { registerAudit, AUDIT_PAGE_HTML };
