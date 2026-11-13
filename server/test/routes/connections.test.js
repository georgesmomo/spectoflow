'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { boot, member, project, post, put, del, addKey, audit, SECRET, OTHER_SECRET } = require('../helpers/accounts');
const { renderPage } = require('../helpers/render-page');
const { CONNECTIONS_PAGE_HTML } = require('../../src/routes/connections');

const R = (db) => db.SYSTEM_ROLE_IDS;
async function finish(ctx) { await ctx.app.close(); await ctx.db.destroy(); }

test('adding an API key stores it encrypted and returns only a masked hint and a fingerprint', async () => {
  const ctx = await boot();
  try {
    const { status, body } = await addKey(ctx);
    assert.strictEqual(status, 200);
    const a = body.account;
    assert.deepStrictEqual([a.agent, a.kind, a.label], ['claude', 'api_key', 'Work key']);
    assert.strictEqual(a.keyHint, '…' + SECRET.slice(-4));
    assert.match(a.fingerprint, /^[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(body).includes(SECRET));
    // What is in the database is an envelope, not the key.
    const row = await ctx.db.knex('agent_accounts').where({ id: a.id }).first();
    assert.match(row.secret_ciphertext, /^v1\./);
    assert.ok(!row.secret_ciphertext.includes(SECRET));
    assert.strictEqual(ctx.vault.decrypt(row.secret_ciphertext, 'agent-account', a.id), SECRET);
    // And no read of the account ever carries it.
    const list = await (await ctx.authedFetch('/api/connections')).text();
    assert.ok(!list.includes(SECRET) && !list.includes('secret_ciphertext') && !list.includes('v1.'));
  } finally { await finish(ctx); }
});

test('an API key is refused without a vault key, for an agent with no documented variable, and when malformed; nothing is stored', async () => {
  const ctx = await boot({ vault: null });
  try {
    const noVault = await addKey(ctx);
    assert.strictEqual(noVault.status, 503);
    assert.match(noVault.body.error, /SPECTOFLOW_VAULT_KEY/);
    assert.strictEqual((await ctx.db.knex('agent_accounts')).length, 0);
    const state = await (await ctx.authedFetch('/api/connections')).json();
    assert.deepStrictEqual(state.vault, { available: false, ephemeral: false });
  } finally { await finish(ctx); }
  const ctx2 = await boot();
  try {
    assert.strictEqual((await addKey(ctx2, { agent: 'goose' })).status, 400, 'goose has no verified API-key variable');
    assert.strictEqual((await addKey(ctx2, { agent: 'nonsense' })).status, 400);
    for (const apiKey of ['short', 'has a space in it 0123456789', 'x'.repeat(600), 'tab\tseparated-0123456789', 12345, undefined]) {
      assert.strictEqual((await addKey(ctx2, { apiKey })).status, 400, JSON.stringify(apiKey));
    }
    assert.strictEqual((await addKey(ctx2, { label: '   ' })).status, 400);
    assert.strictEqual((await ctx2.db.knex('agent_accounts')).length, 0);
  } finally { await finish(ctx2); }
});

test('a subscription login holds no secret, lives on one of your own machines, and takes no key', async () => {
  const ctx = await boot();
  try {
    const me = { fetch: ctx.authedFetch, id: ctx.ownerUserId };
    const ok = await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'My plan', machineId: ctx.machine.id });
    assert.strictEqual(ok.status, 200);
    const a = (await ok.json()).account;
    assert.deepStrictEqual([a.kind, a.machineId, a.keyHint, a.fingerprint], ['subscription', ctx.machine.id, null, null]);
    assert.strictEqual((await ctx.db.knex('agent_accounts').where({ id: a.id }).first()).secret_ciphertext, null);
    assert.strictEqual((await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'x', machineId: ctx.machine.id, apiKey: SECRET })).status, 400, 'a subscription takes no key');
    assert.strictEqual((await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'x' })).status, 400, 'a machine is required');
    // Someone else's machine, an unknown machine, a revoked machine.
    const other = await member(ctx, 'other-sub@example.com');
    const theirs = await db_machine(ctx, other.id);
    assert.strictEqual((await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'x', machineId: theirs.id })).status, 400);
    assert.strictEqual((await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'x', machineId: 'nope' })).status, 400);
    await ctx.db.revokeMachine(ctx.machine.id);
    assert.strictEqual((await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'x', machineId: ctx.machine.id })).status, 400);
  } finally { await finish(ctx); }
});
async function db_machine(ctx, ownerId) { const m = ctx.db.createMachine('their laptop', ownerId); await m.ready; return m; }

test('each member sees only their own accounts; deleting is the owner\'s alone and takes the shares with it', async () => {
  const ctx = await boot();
  try {
    const me = { fetch: ctx.authedFetch, id: ctx.ownerUserId };
    const bob = await member(ctx, 'bob-del@example.com');
    const p = await project(ctx);
    const { body } = await addKey(me);
    const id = body.account.id;
    assert.strictEqual((await post(me, `/api/accounts/${id}/share`, { projectId: p.id })).status, 200);
    await ctx.db.setPreferredAccount(p.id, ctx.ownerUserId, id);

    assert.deepStrictEqual((await (await bob.fetch('/api/connections')).json()).accounts, []);
    assert.strictEqual((await del(bob, `/api/accounts/${id}`)).status, 404, 'not found for someone else, not forbidden');
    assert.ok(await ctx.db.findAccount(id));

    assert.strictEqual((await del(me, `/api/accounts/${id}`)).status, 200);
    assert.strictEqual(await ctx.db.findAccount(id), null);
    assert.deepStrictEqual(await ctx.db.listSharedAccounts(p.id), []);
    assert.strictEqual(await ctx.db.getPreferredAccount(p.id, ctx.ownerUserId), null);
    const log = await audit(ctx, { projectId: p.id });
    assert.ok(log.some((e) => e.action === 'account.unshare' && e.detail.reason === 'account deleted by its owner'));
  } finally { await finish(ctx); }
});

test('sharing needs project.use_shared_accounts: a Viewer gets 403, a stranger 404; an Editor may share their own', async () => {
  const ctx = await boot();
  try {
    const p = await project(ctx);
    const viewer = await member(ctx, 'viewer-share@example.com');
    const editor = await member(ctx, 'editor-share@example.com');
    const stranger = await member(ctx, 'stranger-share@example.com');
    await ctx.db.addProjectMember(p.id, viewer.id, R(ctx.db).VIEWER);
    await ctx.db.addProjectMember(p.id, editor.id, R(ctx.db).EDITOR);
    const v = (await addKey(viewer)).body.account.id;
    const e = (await addKey(editor)).body.account.id;
    const s = (await addKey(stranger)).body.account.id;
    assert.strictEqual((await post(viewer, `/api/accounts/${v}/share`, { projectId: p.id })).status, 403);
    assert.strictEqual((await post(stranger, `/api/accounts/${s}/share`, { projectId: p.id })).status, 404);
    assert.strictEqual((await post(editor, `/api/accounts/${e}/share`, { projectId: p.id })).status, 200);
    // Someone else's account cannot be shared by you either.
    assert.strictEqual((await post(editor, `/api/accounts/${v}/share`, { projectId: p.id })).status, 404);
    assert.deepStrictEqual((await ctx.db.listSharedAccounts(p.id)).map((a) => a.id), [e]);
    // Sharing twice is harmless and not logged twice.
    const again = await (await post(editor, `/api/accounts/${e}/share`, { projectId: p.id })).json();
    assert.strictEqual(again.shared, false);
    assert.strictEqual((await audit(ctx, { projectId: p.id })).filter((x) => x.action === 'account.share').length, 1);
    // An unpublished project cannot receive a share.
    const q = await project(ctx, { name: 'Beta', localId: 'bbbbbb' });
    await ctx.db.setPublished(q.id, false);
    assert.strictEqual((await post({ fetch: ctx.authedFetch }, `/api/accounts/${(await addKey({ fetch: ctx.authedFetch })).body.account.id}/share`, { projectId: q.id })).status, 404);
  } finally { await finish(ctx); }
});

test('sharing a personal subscription: only on the project\'s own machine, and only after the vendor rules are acknowledged', async () => {
  const ctx = await boot();
  try {
    const me = { fetch: ctx.authedFetch, id: ctx.ownerUserId };
    const p = await project(ctx);
    const sub = (await post(me, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'My plan', machineId: ctx.machine.id }).then((r) => r.json())).account;
    const refused = await post(me, `/api/accounts/${sub.id}/share`, { projectId: p.id });
    assert.strictEqual(refused.status, 400);
    const body = await refused.json();
    assert.match(body.reminder.text, /does not allow routing requests/);
    assert.strictEqual(body.reminder.url, 'https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use');
    assert.strictEqual((await post(me, `/api/accounts/${sub.id}/share`, { projectId: p.id, acknowledged: 'yes' })).status, 400, 'must be literally true');
    assert.strictEqual((await post(me, `/api/accounts/${sub.id}/share`, { projectId: p.id, acknowledged: true })).status, 200);
    const entry = (await audit(ctx, { projectId: p.id })).find((x) => x.action === 'account.share');
    assert.strictEqual(entry.detail.vendorRulesAcknowledged, true);
    // A project that runs on another machine cannot use this login.
    const m2 = ctx.db.createMachine('server box', ctx.ownerUserId); await m2.ready;
    const elsewhere = await ctx.db.upsertProject({ machineId: m2.id, localId: 'cccccc', name: 'Elsewhere', kind: 'spectoflow' });
    await ctx.db.setPublished(elsewhere.id, true); await ctx.db.addProjectMember(elsewhere.id, ctx.ownerUserId, R(ctx.db).OWNER);
    const wrong = await post(me, `/api/accounts/${sub.id}/share`, { projectId: elsewhere.id, acknowledged: true });
    assert.strictEqual(wrong.status, 400);
    assert.match((await wrong.json()).error, /one machine/);
    // An API key has no such limit and needs no acknowledgement.
    const key = (await addKey(me)).body.account.id;
    assert.strictEqual((await post(me, `/api/accounts/${key}/share`, { projectId: elsewhere.id })).status, 200);
  } finally { await finish(ctx); }
});

test('unsharing: the account\'s owner, or someone with project.manage_accounts; not an ordinary member', async () => {
  const ctx = await boot();
  try {
    const p = await project(ctx);
    const editor = await member(ctx, 'editor-un@example.com');
    const other = await member(ctx, 'other-un@example.com');
    const admin = await member(ctx, 'admin-un@example.com');
    for (const [u, r] of [[editor, R(ctx.db).EDITOR], [other, R(ctx.db).EDITOR], [admin, R(ctx.db).ADMIN]]) await ctx.db.addProjectMember(p.id, u.id, r);
    const e = (await addKey(editor)).body.account.id;
    assert.strictEqual((await post(editor, `/api/accounts/${e}/share`, { projectId: p.id })).status, 200);
    assert.strictEqual((await del(other, `/api/accounts/${e}/share/${p.id}`)).status, 403, 'an Editor cannot remove someone else\'s share');
    assert.strictEqual((await del(admin, `/api/accounts/${e}/share/${p.id}`)).status, 200, 'an Admin can');
    assert.strictEqual((await del(admin, `/api/accounts/${e}/share/${p.id}`)).status, 404, 'already gone');
    await post(editor, `/api/accounts/${e}/share`, { projectId: p.id });
    assert.strictEqual((await del(editor, `/api/accounts/${e}/share/${p.id}`)).status, 200, 'the owner can');
    const log = (await audit(ctx, { projectId: p.id })).filter((x) => x.action === 'account.unshare').map((x) => x.detail.by).sort();
    assert.deepStrictEqual(log, ['owner', 'project admin']);
  } finally { await finish(ctx); }
});

test('removing a member takes their shared accounts off the project', async () => {
  const ctx = await boot();
  try {
    const p = await project(ctx);
    const editor = await member(ctx, 'editor-rm@example.com');
    await ctx.db.addProjectMember(p.id, editor.id, R(ctx.db).EDITOR);
    const e = (await addKey(editor)).body.account.id;
    await post(editor, `/api/accounts/${e}/share`, { projectId: p.id });
    assert.strictEqual((await del({ fetch: ctx.authedFetch }, `/api/projects/${p.id}/members/${editor.id}`)).status, 200);
    assert.deepStrictEqual(await ctx.db.listSharedAccounts(p.id), []);
    assert.ok(await ctx.db.findAccount(e), 'the account itself is still theirs');
    assert.ok((await audit(ctx, { projectId: p.id })).some((x) => x.action === 'account.unshare' && /removed from the project/.test(x.detail.reason)));
  } finally { await finish(ctx); }
});

test('forbidding personal accounts is for project.manage_accounts only, and takes a real boolean', async () => {
  const ctx = await boot();
  try {
    const p = await project(ctx);
    const editor = await member(ctx, 'editor-forbid@example.com');
    const admin = await member(ctx, 'admin-forbid@example.com');
    const stranger = await member(ctx, 'stranger-forbid@example.com');
    await ctx.db.addProjectMember(p.id, editor.id, R(ctx.db).EDITOR);
    await ctx.db.addProjectMember(p.id, admin.id, R(ctx.db).ADMIN);
    const url = `/api/projects/${p.id}/account-settings`;
    assert.strictEqual((await put(editor, url, { forbidPersonalAccounts: true })).status, 403);
    assert.strictEqual((await put(stranger, url, { forbidPersonalAccounts: true })).status, 404);
    assert.strictEqual((await put(admin, url, { forbidPersonalAccounts: 'true' })).status, 400);
    assert.strictEqual(await ctx.db.getForbidPersonal(p.id), false);
    assert.strictEqual((await put(admin, url, { forbidPersonalAccounts: true })).status, 200);
    assert.strictEqual(await ctx.db.getForbidPersonal(p.id), true);
    const seen = (await (await editor.fetch('/api/connections')).json()).projects.find((x) => x.id === p.id);
    assert.deepStrictEqual([seen.forbidPersonal, seen.canManage], [true, false]);
    assert.strictEqual((await put(admin, url, { forbidPersonalAccounts: false })).status, 200);
    const log = (await audit(ctx, { projectId: p.id })).filter((x) => x.action === 'project.accounts_policy').map((x) => x.detail.forbidPersonalAccounts);
    assert.deepStrictEqual(log, [false, true]);
  } finally { await finish(ctx); }
});

test('the preference names an account the member may actually use on the project', async () => {
  const ctx = await boot();
  try {
    const p = await project(ctx);
    const editor = await member(ctx, 'editor-pref@example.com');
    const viewer = await member(ctx, 'viewer-pref@example.com');
    const owner = { fetch: ctx.authedFetch, id: ctx.ownerUserId };
    await ctx.db.addProjectMember(p.id, editor.id, R(ctx.db).EDITOR);
    await ctx.db.addProjectMember(p.id, viewer.id, R(ctx.db).VIEWER);
    const url = `/api/projects/${p.id}/account-preference`;
    const mine = (await addKey(editor)).body.account.id;
    const shared = (await addKey(owner, { apiKey: OTHER_SECRET })).body.account.id;
    const hidden = (await addKey(owner, { apiKey: OTHER_SECRET + 'x' })).body.account.id; // not shared
    await post(owner, `/api/accounts/${shared}/share`, { projectId: p.id });

    assert.strictEqual((await put(editor, url, { accountId: mine })).status, 200);
    assert.strictEqual(await ctx.db.getPreferredAccount(p.id, editor.id), mine);
    assert.strictEqual((await put(editor, url, { accountId: shared })).status, 200, 'a shared one');
    assert.strictEqual((await put(editor, url, { accountId: hidden })).status, 400, 'someone else\'s, not shared');
    assert.strictEqual((await put(editor, url, { accountId: 'nope' })).status, 400);
    assert.strictEqual((await put(editor, url, { accountId: 42 })).status, 400);
    assert.strictEqual((await put(editor, url, { accountId: null })).status, 200);
    assert.strictEqual(await ctx.db.getPreferredAccount(p.id, editor.id), null);
    assert.strictEqual((await put(viewer, url, { accountId: null })).status, 403, 'a Viewer does not run agents');
    // Under "no personal accounts" a personal account is no longer one they can pick.
    await ctx.db.setForbidPersonal(p.id, true);
    assert.strictEqual((await put(editor, url, { accountId: mine })).status, 400);
    assert.strictEqual((await put(editor, url, { accountId: shared })).status, 200);
  } finally { await finish(ctx); }
});

test('the GET /api/connections view: a member sees the project\'s shared accounts (no key hint for other people\'s), a Viewer none', async () => {
  const ctx = await boot();
  try {
    const owner = { fetch: ctx.authedFetch, id: ctx.ownerUserId };
    const p = await project(ctx);
    const editor = await member(ctx, 'editor-view@example.com');
    const viewer = await member(ctx, 'viewer-view@example.com');
    await ctx.db.addProjectMember(p.id, editor.id, R(ctx.db).EDITOR);
    await ctx.db.addProjectMember(p.id, viewer.id, R(ctx.db).VIEWER);
    const k = (await addKey(owner)).body.account.id;
    await post(owner, `/api/accounts/${k}/share`, { projectId: p.id });

    const asEditor = (await (await editor.fetch('/api/connections')).json()).projects[0];
    assert.strictEqual(asEditor.shared.length, 1);
    assert.deepStrictEqual([asEditor.shared[0].ownerEmail, asEditor.shared[0].mine, asEditor.shared[0].keyHint], ['owner@example.com', false, undefined]);
    assert.deepStrictEqual([asEditor.canShare, asEditor.canManage, asEditor.canRun, asEditor.canViewAudit], [true, false, true, false]);
    const asViewer = (await (await viewer.fetch('/api/connections')).json()).projects[0];
    assert.deepStrictEqual([asViewer.shared, asViewer.canShare, asViewer.canRun], [[], false, false]);
    const asOwner = (await (await owner.fetch('/api/connections')).json()).projects[0];
    assert.strictEqual(asOwner.shared[0].keyHint, '…' + SECRET.slice(-4));
    assert.deepStrictEqual([asOwner.canManage, asOwner.canViewAudit], [true, true]);
  } finally { await finish(ctx); }
});

test('an account cannot be added beyond the per-member limit', async () => {
  const ctx = await boot();
  try {
    const me = { fetch: ctx.authedFetch };
    for (let i = 0; i < ctx.db.MAX_ACCOUNTS_PER_USER; i++) await ctx.db.createAccount({ id: ctx.db.newAccountId(), ownerUserId: ctx.ownerUserId, agent: 'claude', kind: 'subscription', label: 'n' + i, machineId: ctx.machine.id });
    assert.strictEqual((await addKey(me)).status, 400);
  } finally { await finish(ctx); }
});

test('every request that changes an account is same-origin and signed in', async () => {
  const ctx = await boot();
  try {
    const anon = await fetch(ctx.url + '/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.strictEqual(anon.status, 401);
    assert.strictEqual((await fetch(ctx.url + '/api/connections')).status, 401);
    assert.strictEqual((await fetch(ctx.url + '/connections')).status, 401);
    const cross = await ctx.authedFetch('/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ agent: 'claude', kind: 'api_key', label: 'x', apiKey: SECRET }) });
    assert.strictEqual(cross.status, 403);
    assert.strictEqual((await ctx.db.knex('agent_accounts')).length, 0);
  } finally { await finish(ctx); }
});

// ---- the page ----

const HOSTILE = {
  img: '<img src=x onerror=alert(1)>',
  script: '<script>alert(2)</script>',
  quote: '" onmouseover="alert(3)" x="',
  svg: '"><svg onload=alert(4)>',
};
function assertNoRawHtml(html, label) {
  for (const raw of ['<img src=x', '<script>alert', '<svg onload', 'onmouseover="alert(3)"']) assert.ok(!html.includes(raw), `${label}: raw ${raw} reached the page`);
  assert.ok(html.includes('&lt;img src=x'), `${label}: the hostile text is shown, escaped`);
}

test('the Connections page escapes labels, project names and emails (rendered through the page\'s own script)', async () => {
  const hostileState = {
    vault: { available: true, ephemeral: false },
    agents: [{ id: 'claude', label: 'Claude Code', apiKey: true, note: { text: 'Note ' + HOSTILE.img, url: 'https://example.com/terms' } }, { id: 'evil', label: HOSTILE.script, apiKey: false, note: { text: 'n', url: 'javascript:alert(5)' } }],
    machines: [{ id: 'm1', name: HOSTILE.svg }],
    accounts: [
      { id: 'a1', agent: 'claude', kind: 'api_key', label: HOSTILE.img, keyHint: HOSTILE.quote, fingerprint: HOSTILE.script, machineId: null, machineName: null, sharedOn: ['p1'] },
      { id: 'a2', agent: 'claude', kind: 'subscription', label: HOSTILE.quote, machineId: 'm1', machineName: HOSTILE.svg, sharedOn: [] },
    ],
    projects: [{
      id: 'p1', name: HOSTILE.img, agent: 'claude', machineId: 'm1', canShare: true, canManage: true, canRun: true, canViewAudit: true, canManageMembers: true,
      forbidPersonal: false, preferredAccountId: 'a1',
      shared: [{ id: 'a1', agent: 'claude', kind: 'api_key', label: HOSTILE.script, ownerEmail: HOSTILE.svg + '@example.com', mine: false }],
    }],
    maxAccounts: 20,
  };
  const page = await renderPage({ html: CONNECTIONS_PAGE_HTML, pathname: '/connections', responses: (url) => (url === '/api/connections' ? hostileState : {}) });
  assertNoRawHtml(page.html, 'connections');
  assert.ok(page.html.includes('&quot; onmouseover=&quot;alert(3)&quot;'), 'a quote cannot break out of an attribute');
  assert.ok(!page.html.includes('javascript:alert'), 'a non-https official link is not rendered');
  assert.ok(page.html.includes('href="https://example.com/terms"'), 'an https one is');
  assert.ok(page.html.includes('Repository connections') === false, 'the placeholder is static markup, not script output');
});

test('the Connections page shows the vendor reminder for a subscription, and no fake repository buttons', async () => {
  const ctx = await boot();
  try {
    const html = await (await ctx.authedFetch('/connections')).text();
    assert.match(html, /Repository connections/);
    assert.match(html, /arrive with the next release/);
    const repoSection = html.slice(html.indexOf('Repository connections'), html.indexOf('<script>'));
    assert.ok(!/<button|<form|<input/.test(repoSection), 'a placeholder, no buttons');
    const state = await (await ctx.authedFetch('/api/connections')).json();
    const claude = state.agents.find((a) => a.id === 'claude');
    assert.strictEqual(claude.apiKey, true);
    assert.match(claude.note.url, /^https:\/\/code\.claude\.com\//);
    assert.strictEqual(state.agents.find((a) => a.id === 'goose').apiKey, false);
    assert.match(state.agents.find((a) => a.id === 'goose').note.text, /never collects a subscription token/);
  } finally { await finish(ctx); }
});
