'use strict';
/*
 * The "Repositories" section of /connections (D86): the HTML and the script that the connections page embeds. It shares the page's
 * script scope (`esc`, `j`, `send`, `state`, `say`, `load`), so it is written the way that script is: string concatenation, no
 * template literals, and EVERY string that came from a user or from a provider (labels, account names, repository names, project
 * names, URLs) goes through esc() before it reaches innerHTML. A link's href is only ever an https URL. This codebase has had five
 * XSS bugs of exactly that class; server/test/routes/repos.test.js renders this script against hostile names to keep it at zero.
 */
const REPOS_SECTION_HTML = String.raw`<style>
a.btn{display:inline-block;padding:6px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2;text-decoration:none;font-size:13px}
.repo-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.repo-grid .box{margin:0}
.repo-list .row{padding:7px 0}
.pill{display:inline-block;border:1px solid #2a2e3d;border-radius:10px;padding:0 7px;font-size:11.5px;color:#8b93a6;margin-left:6px}
form.stack{display:flex;flex-direction:column;gap:8px;align-items:stretch}
form.stack input{width:100%;box-sizing:border-box}
form.stack input[type=checkbox]{width:auto;margin-right:6px;vertical-align:middle}
ol.steps{margin:6px 0 8px 18px;padding:0;color:#9aa0b4;font-size:12.5px}
ol.steps code,.repo-grid code{overflow-wrap:anywhere;word-break:break-all}
</style>
<h2 id="repositories">Repositories</h2>
<p class="muted">Connect GitHub or GitLab so a project can be hosted on a runner and its finished tasks can become pull requests. Commits are made by the app; whoever asked is named as co-author. A token is never shown again after it is entered.</p>
<div id="repoProviders" class="repo-grid"></div>
<h3>Your connections</h3>
<div id="repoConnections" class="repo-list"></div>
<div id="repoPicker"></div>
<h3>Or paste an access token</h3>
<p class="muted">A fine-grained personal access token (GitHub) or a personal or project access token (GitLab) works without the App or the OAuth application. It is tried against the provider, then sealed in the vault.</p>
<form class="add" id="tokenForm">
  <select id="tokenProvider" aria-label="Provider"><option value="github">GitHub</option><option value="gitlab">GitLab</option></select>
  <input type="text" id="tokenHost" placeholder="GitLab address (https://gitlab.com)" aria-label="GitLab address" />
  <input type="password" id="tokenValue" placeholder="Access token" autocomplete="off" aria-label="Access token" />
  <input type="text" id="tokenLabel" placeholder="Name (optional)" maxlength="100" aria-label="Name" />
  <button type="submit">Add token</button>
</form>
<p class="err" id="tokenErr"></p>`;

const REPOS_SCRIPT = String.raw`
var repoUi = { open: null, picker: {} };
var REPO_FLASH = {
  'github-created': 'The GitHub App was created. Now install it on your account or organization.',
  'github-connected': 'GitHub is connected.',
  'github-requested': 'The installation was requested. Once an owner of the organization approves it, use "Connect an existing installation".',
  'gitlab-connected': 'GitLab is connected.'
};
var REPO_WHY = {
  state: 'That link expired or was already used: start again.',
  denied: 'GitHub or GitLab refused, or the sign-in was cancelled, or you may not do that here.',
  none: 'GitHub shows no installation of the App for you yet: install it on your account or organization first.',
  setup: 'That provider is not set up on this server yet.',
  vault: 'This server cannot keep credentials (no vault key).',
  provider: 'The provider refused the request or could not be reached.'
};
function repoFlash() {
  var m = /[?&]repo=([a-z-]+)/.exec(location.search || ''); if (!m) return;
  var why = /[?&]why=([a-z]+)/.exec(location.search || '');
  say(m[1] === 'error' ? (REPO_WHY[why && why[1]] || REPO_WHY.provider) : (REPO_FLASH[m[1]] || ''));
  if (typeof history !== 'undefined' && history.replaceState) history.replaceState(null, '', '/connections#repositories');
}
function httpsLink(url, text) {
  return /^https:\/\//.test(url || '') ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + '</a>' : esc(text);
}
function repoKindLabel(c) { return c.kind === 'app_installation' ? 'GitHub App installation' : c.kind === 'oauth' ? 'GitLab sign-in' : 'access token'; }
function repoProviderLabel(p) { return p === 'github' ? 'GitHub' : 'GitLab'; }

function githubCard(r) {
  var g = r.github;
  if (!g.configured) {
    if (!r.canManageIntegrations) return '<div class="box"><strong>GitHub</strong><p class="muted">Not set up. Whoever runs this server creates the GitHub App from this page; until then you can paste a token below.</p></div>';
    return '<div class="box"><strong>GitHub</strong><p class="muted">One click: this server writes the App&rsquo;s manifest with its own address, GitHub asks you to confirm, and the App&rsquo;s keys are sealed in the vault.</p>'
      + '<form class="stack" id="ghCreateForm"><input type="text" id="ghOrg" placeholder="Organization (empty = your own account)" maxlength="39" aria-label="Organization" />'
      + '<label class="muted"><input type="checkbox" id="ghPublic" /> Allow installing it on other accounts and organizations (public App)</label>'
      + '<button type="submit">Create the GitHub App</button></form></div>';
  }
  var buttons = '<a class="btn" href="/connect/github/install">Install on an account or organization</a> <a class="btn" href="/connect/github/connect">Connect an existing installation</a>';
  var admin = r.canManageIntegrations ? ' <button data-integ-delete="github">Remove the App</button>' : '';
  return '<div class="box"><strong>GitHub</strong> <span class="pill">App ' + httpsLink(g.htmlUrl, g.slug || 'app') + '</span>'
    + '<p class="muted">Install the App on an account or organization, then connect it here: you sign in with GitHub once so the server knows the installation is yours to use.' + (g.publicApp ? '' : ' This App is private: it can only be installed where it was created.') + '</p>'
    + '<div class="ctl">' + buttons + admin + '</div></div>';
}
function gitlabCard(r) {
  var g = r.gitlab;
  if (!g.configured) {
    if (!r.canManageIntegrations) return '<div class="box"><strong>GitLab</strong><p class="muted">Not set up. Whoever runs this server adds a GitLab application here; until then you can paste a token below.</p></div>';
    var uri = r.redirectUris ? r.redirectUris.gitlab : '(this server&rsquo;s address)/connect/gitlab/callback';
    return '<div class="box"><strong>GitLab</strong>'
      + '<ol class="steps"><li>In GitLab: Admin &gt; Applications &gt; New application (or your group&rsquo;s or your own Applications page).</li>'
      + '<li>Redirect URI: <code>' + esc(uri) + '</code></li><li>Scope: <code>api</code> only.</li><li>Paste the application ID and the secret here.</li></ol>'
      + '<form class="stack" id="glSaveForm"><input type="text" id="glHost" placeholder="https://gitlab.com (or your own address)" aria-label="GitLab address" />'
      + '<input type="text" id="glClientId" placeholder="Application ID" autocomplete="off" aria-label="Application ID" />'
      + '<input type="password" id="glClientSecret" placeholder="Secret" autocomplete="off" aria-label="Secret" />'
      + '<button type="submit">Save the GitLab application</button></form></div>';
  }
  var admin = r.canManageIntegrations ? ' <button data-integ-delete="gitlab">Remove it</button>' : '';
  return '<div class="box"><strong>GitLab</strong> <span class="pill">' + esc(g.host) + '</span>'
    + '<p class="muted">Sign in with GitLab to connect your account (scope api: the server needs it to open merge requests).</p>'
    + '<div class="ctl"><a class="btn" href="/connect/gitlab/start">Connect with GitLab</a>' + admin + '</div></div>';
}

function connectionRow(c) {
  var names = state.projects.filter(function (p) { return c.linkedProjects.indexOf(p.id) >= 0; }).map(function (p) { return esc(p.name); });
  return '<div class="row"><div class="main"><strong>' + esc(c.label) + '</strong> <span class="muted">' + esc(repoProviderLabel(c.provider)) + ' · ' + repoKindLabel(c)
    + (c.accountLogin ? ' · ' + esc(c.accountLogin) : '') + (c.keyHint ? ' · token ' + esc(c.keyHint) : '') + '</span>'
    + '<div class="muted">' + (names.length ? 'Linked to ' + names.join(', ') : 'Not linked to a project') + '</div></div>'
    + '<div class="ctl"><button data-browse="' + esc(c.id) + '">' + (repoUi.open === c.id ? 'Close' : 'Browse repositories') + '</button> <button data-disconnect="' + esc(c.id) + '">Disconnect</button></div></div>';
}

function pickerBlock() {
  var r = state.repositories, c = r.connections.filter(function (x) { return x.id === repoUi.open; })[0];
  if (!c) return '';
  var p = repoUi.picker[c.id] || { loading: true };
  var linkable = state.projects.filter(function (x) { return x.canLinkRepo; });
  var online = (r.runners || []).filter(function (x) { return x.online; });
  var head = '<div class="box"><strong>Repositories of ' + esc(c.label) + '</strong>'
    + '<div class="ctl" style="margin:8px 0"><input type="text" id="repoQuery" placeholder="Filter by name" value="' + esc(p.q || '') + '" aria-label="Filter" /><button data-repo-search="' + esc(c.id) + '">Search</button></div>'
    + '<div class="ctl" style="margin:8px 0">Link to project <select id="repoTargetProject">' + (linkable.length ? linkable.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>'; }).join('') : '<option value="">(no project you can change)</option>') + '</select>'
    + ' Host on runner <select id="repoTargetRunner">' + (online.length ? online.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>'; }).join('') : '<option value="">(no runner online)</option>') + '</select></div>';
  if (p.loading) return head + '<p class="muted">Loading…</p></div>';
  if (p.error) return head + '<p class="err">' + esc(p.error) + '</p></div>';
  var rows = (p.repos || []).map(function (x) {
    return '<div class="row"><div class="main">' + esc(x.fullName) + (x.private ? '<span class="pill">private</span>' : '') + ' <span class="muted">default branch ' + esc(x.defaultBranch) + '</span></div>'
      + '<div class="ctl"><button data-link="' + esc(x.fullName) + '" data-conn="' + esc(c.id) + '">Link to project</button> <button data-host="' + esc(x.fullName) + '" data-conn="' + esc(c.id) + '">Host on runner</button></div></div>';
  }).join('');
  return head + (rows || '<p class="muted">No repository found.</p>') + (p.nextPage ? '<button data-more="' + esc(c.id) + '">Show more</button>' : '') + '</div>';
}

function repoProjectLine(p) {
  var r = p.repo;
  var line = r
    ? 'Repository: ' + httpsLink(r.webUrl, r.fullName) + ' <span class="pill">' + esc(repoProviderLabel(r.provider)) + '</span>' + (p.canLinkRepo ? ' <button data-unlink-repo="' + esc(p.id) + '">Unlink</button>' : '')
    : '<span class="muted">No repository linked' + (p.canLinkRepo ? ': browse one of your connections above and link it.' : '.') + '</span>';
  return '<div class="ctl" style="margin:8px 0">' + line + '</div>';
}

function renderRepos() {
  var r = state && state.repositories; if (!r) return;
  document.getElementById('repoProviders').innerHTML = githubCard(r) + gitlabCard(r);
  document.getElementById('repoConnections').innerHTML = r.connections.length ? r.connections.map(connectionRow).join('') : '<p class="muted">You have not connected a repository host yet.</p>';
  document.getElementById('repoPicker').innerHTML = pickerBlock();
  var tp = document.getElementById('tokenProvider'), th = document.getElementById('tokenHost');
  if (tp && th) th.style.display = tp.value === 'gitlab' && !r.gitlab.configured ? '' : 'none';
}

async function loadPicker(id, page, q) {
  var cur = repoUi.picker[id] || {};
  repoUi.picker[id] = { loading: true, q: q, repos: page > 1 ? cur.repos : [] };
  renderRepos();
  var res = await j('/api/repos/connections/' + encodeURIComponent(id) + '/repos?page=' + page + (q ? '&q=' + encodeURIComponent(q) : ''));
  if (!res.ok) { repoUi.picker[id] = { error: res.body.error || 'Could not list the repositories.', q: q, repos: [] }; renderRepos(); return; }
  repoUi.picker[id] = { repos: (page > 1 ? cur.repos || [] : []).concat(res.body.repositories || []), nextPage: res.body.nextPage, page: page, q: q };
  renderRepos();
}

document.addEventListener('submit', async function (e) {
  var id = e.target && e.target.id;
  if (id === 'ghCreateForm') {
    e.preventDefault(); say('');
    var org = document.getElementById('ghOrg').value.trim();
    var res = await send('POST', '/api/integrations/github/manifest', { org: org || undefined, public: document.getElementById('ghPublic').checked });
    if (!res.ok) { say(res.body.error || 'Could not start.'); return; }
    if (!/^https:\/\//.test(res.body.postUrl || '')) { say('The server gave an unexpected address.'); return; }
    var f = document.createElement('form'); f.method = 'post'; f.action = res.body.postUrl;
    var i = document.createElement('input'); i.type = 'hidden'; i.name = 'manifest'; i.value = JSON.stringify(res.body.manifest); f.appendChild(i);
    document.body.appendChild(f); f.submit();
  }
  if (id === 'glSaveForm') {
    e.preventDefault(); say('');
    var out = await send('PUT', '/api/integrations/gitlab', { host: document.getElementById('glHost').value, clientId: document.getElementById('glClientId').value, clientSecret: document.getElementById('glClientSecret').value });
    if (!out.ok) { say(out.body.error || 'Could not save.'); return; }
    load();
  }
});
document.getElementById('tokenForm').addEventListener('submit', async function (e) {
  e.preventDefault(); document.getElementById('tokenErr').textContent = '';
  var res = await send('POST', '/api/repos/connections/token', { provider: document.getElementById('tokenProvider').value, host: document.getElementById('tokenHost').value, token: document.getElementById('tokenValue').value, label: document.getElementById('tokenLabel').value });
  if (!res.ok) { document.getElementById('tokenErr').textContent = res.body.error || 'Could not add the token.'; return; }
  document.getElementById('tokenValue').value = ''; document.getElementById('tokenLabel').value = '';
  load();
});
document.getElementById('tokenProvider').addEventListener('change', renderRepos);
document.addEventListener('click', async function (e) {
  var d = (e.target && e.target.dataset) || {};
  if (d.integDelete) {
    if (!window.confirm('Remove it? Everyone who connected is disconnected and their projects are unlinked.')) return;
    var res = await send('DELETE', '/api/integrations/' + encodeURIComponent(d.integDelete), { confirm: true });
    if (!res.ok) say(res.body.error); load();
  }
  if (d.disconnect) {
    if (!window.confirm('Disconnect? Projects linked through it are unlinked.')) return;
    var r2 = await j('/api/repos/connections/' + encodeURIComponent(d.disconnect), { method: 'DELETE' });
    if (!r2.ok) say(r2.body.error); repoUi.open = null; load();
  }
  if (d.browse) {
    if (repoUi.open === d.browse) { repoUi.open = null; renderRepos(); return; }
    repoUi.open = d.browse; loadPicker(d.browse, 1, '');
  }
  if (d.repoSearch) loadPicker(d.repoSearch, 1, document.getElementById('repoQuery').value.trim());
  if (d.more) { var cur = repoUi.picker[d.more] || {}; loadPicker(d.more, (cur.page || 1) + 1, cur.q || ''); }
  if (d.link) {
    var pid = document.getElementById('repoTargetProject').value;
    if (!pid) { say('Pick a project first.'); return; }
    var r3 = await send('PUT', '/api/projects/' + encodeURIComponent(pid) + '/repo', { connectionId: d.conn, fullName: d.link });
    say(r3.ok ? '' : (r3.body.error || 'Could not link it.')); if (r3.ok) load();
  }
  if (d.host) {
    var rid = document.getElementById('repoTargetRunner').value;
    if (!rid) { say('No runner is online.'); return; }
    say('Cloning on the runner…');
    var r4 = await send('POST', '/api/runner/projects', { machineId: rid, connectionId: d.conn, fullName: d.host });
    say(r4.ok ? 'Project "' + r4.body.name + '" is on the runner.' : (r4.body.error || 'The runner could not host it.')); if (r4.ok) load();
  }
  if (d.unlinkRepo) {
    var r5 = await j('/api/projects/' + encodeURIComponent(d.unlinkRepo) + '/repo', { method: 'DELETE' });
    if (!r5.ok) say(r5.body.error); load();
  }
});
repoFlash();
`;

module.exports = { REPOS_SECTION_HTML, REPOS_SCRIPT };
