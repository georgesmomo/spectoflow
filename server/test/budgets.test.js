'use strict';
// Budgets on the team server (D87): the ledger fed by what machines report, the ceilings project admins set, the relay refusing a run
// over budget (402, audited) and telling the machine how much room is left, and the page.
const { test } = require('node:test');
const assert = require('node:assert');
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { boot, member, online, post, put, del, addKey, audit, json } = require('./helpers/accounts');
const { feed } = require('./helpers/feed');
const { renderPage } = require('./helpers/render-page');
const { createDb } = require('../src/db');
const { dayOf, monthOf, validateLimits } = require('../src/models/budgets');
const { BUDGETS_PAGE_HTML } = require('../src/routes/budgets');

const R = (db) => db.SYSTEM_ROLE_IDS;
async function finish(ctx) { await ctx.app.close(); await ctx.db.destroy(); }
const run = (who, serverId, prompt = 'build it') => who.fetch(`/api/run?p=${serverId}`, { method: 'POST', ...json({ prompt }) });
const base = (id) => `/api/projects/${id}/budgets`;
// What a machine says when an agent run ends (lib/dashboard/runner.js `run-end`), as the connector forwards it.
const runEnd = (runId, over = {}) => ({ type: 'event', p: 'aaaaaa', event: { type: 'run-end', runId, code: 0, agent: 'claude', usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.5 }, ...over } });
const report = (ctx, ...events) => feed(ctx.app, ctx.machine, events);

// ---- migration ---------------------------------------------------------------------------------------------------------------

test('migration 0013: Owner and Admin get project.manage_budgets, an admin-like custom role too, nobody else — nothing that worked stops working', async () => {
  const db = await createDb('sqlite::memory:');
  try {
    for (let i = 0; i < 12; i++) await db.knex.migrate.up();
    assert.strictEqual(await db.knex.migrate.currentVersion(), '0012');
    await db.knex('users').insert({ id: 'u1', email: 'a@example.com', password_hash: 'x' });
    const role = async (id, perms) => {
      await db.knex('roles').insert({ id, scope: 'project', owner_user_id: 'u1', name: id, is_system: false });
      await db.knex('role_permissions').insert(perms.map((permission_key) => ({ role_id: id, permission_key })));
    };
    await role('adminish', ['project.read', 'project.write', 'project.manage_settings', 'project.manage_members']);
    await role('writer', ['project.read', 'project.write']);
    await db.migrate();
    const has = async (id) => (await db.knex('role_permissions').where({ role_id: id, permission_key: 'project.manage_budgets' })).length === 1;
    assert.deepStrictEqual([await has('sys-owner'), await has('sys-admin'), await has('adminish'), await has('writer'), await has('sys-editor'), await has('sys-viewer')], [true, true, true, false, false, false]);
    const perm = await db.knex('permissions').where({ key: 'project.manage_budgets' }).first();
    assert.strictEqual(perm.scope, 'project');
    assert.ok(await db.knex.schema.hasTable('usage_ledger') && await db.knex.schema.hasTable('project_budgets'));
    await db.knex.migrate.down(); // 0014 (single sign-on)
    await db.knex.migrate.down(); // 0013 (this one)
    assert.strictEqual((await db.knex('permissions').where({ key: 'project.manage_budgets' })).length, 0);
    assert.ok(!(await db.knex.schema.hasTable('usage_ledger')));
  } finally { await db.destroy(); }
});

// ---- the model ----------------------------------------------------------------------------------------------------------------

test('validateLimits: positive numbers, whole tokens, known keys; null removes a ceiling', () => {
  assert.strictEqual(validateLimits({ perDayUsd: 5, perRunUsd: null, perDayTokens: 100000, scope: 'project' }), null);
  for (const bad of [null, [], { perDayUsd: 0 }, { perDayUsd: -1 }, { perDayUsd: '5' }, { perDayUsd: 1e9 }, { perDayTokens: 1.5 }, { perWeekUsd: 1 }]) assert.ok(validateLimits(bad), JSON.stringify(bad));
});

test('setBudget merges, removes a ceiling with null, deletes a scope left with none; account scopes are separate', async () => {
  const ctx = await boot();
  try {
    const { serverId } = await online(ctx);
    assert.deepStrictEqual(await ctx.db.getBudgets(serverId), { project: null, accounts: {} });
    await ctx.db.setBudget(serverId, null, { perDayUsd: 5, perRunUsd: 1 }, ctx.ownerUserId);
    await ctx.db.setBudget(serverId, null, { perMonthTokens: 1000000 }, ctx.ownerUserId);
    assert.deepStrictEqual((await ctx.db.getBudgets(serverId)).project, { perRunUsd: 1, perDayUsd: 5, perMonthUsd: null, perDayTokens: null, perMonthTokens: 1000000 });
    await ctx.db.setBudget(serverId, null, { perRunUsd: null }, ctx.ownerUserId);
    assert.strictEqual((await ctx.db.getBudgets(serverId)).project.perRunUsd, null);
    const key = (await addKey(ctx)).body.account;
    await ctx.db.setBudget(serverId, key.id, { perDayUsd: 2 }, ctx.ownerUserId);
    assert.strictEqual((await ctx.db.getBudgets(serverId)).accounts[key.id].perDayUsd, 2);
    assert.strictEqual(await ctx.db.setBudget(serverId, key.id, { perDayUsd: null }, ctx.ownerUserId), null, 'a scope left with no ceiling is gone');
    assert.deepStrictEqual((await ctx.db.getBudgets(serverId)).accounts, {});
    assert.strictEqual(await ctx.db.deleteBudget(serverId, null), true);
    assert.strictEqual(await ctx.db.deleteBudget(serverId, null), false);
  } finally { await finish(ctx); }
});

test('the ledger: one row per run, idempotent, summed by UTC day / month / account; a run that said nothing is not counted', async () => {
  const ctx = await boot();
  try {
    const { serverId } = await online(ctx);
    const at = Date.UTC(2026, 10, 12, 23, 30);
    const rec = (o) => ctx.db.recordUsage({ projectId: serverId, at: new Date(at).toISOString(), agent: 'claude', tokens: 100, costUsd: 0.5, ...o });
    assert.strictEqual(await rec({ runId: 'r1', accountId: 'acc1' }) !== false, true);
    await rec({ runId: 'r1', accountId: 'acc1' });                               // the same run again (event, then snapshot)
    await rec({ runId: 'r2', costUsd: null, tokens: 40 });                       // tokens only (Codex)
    await rec({ runId: 'r3', at: new Date(Date.UTC(2026, 10, 13, 0, 5)).toISOString(), costUsd: 1 }); // the next day, same month
    assert.strictEqual(await rec({ runId: 'r4', tokens: 0, costUsd: null }), false);
    assert.strictEqual(await rec({ runId: '', tokens: 5 }), false);
    assert.deepStrictEqual(await ctx.db.sumUsage(serverId, { day: '2026-11-12' }), { usd: 0.5, tokens: 140, runs: 2, unreported: 1 });
    assert.deepStrictEqual(await ctx.db.sumUsage(serverId, { day: '2026-11-13' }), { usd: 1, tokens: 100, runs: 1, unreported: 0 });
    assert.strictEqual((await ctx.db.sumUsage(serverId, { month: '2026-11' })).usd, 1.5);
    assert.strictEqual((await ctx.db.sumUsage(serverId, { month: '2026-11', accountId: 'acc1' })).runs, 1);
    assert.strictEqual((await ctx.db.sumUsage(serverId, { month: '2026-10' })).runs, 0);
    assert.strictEqual(dayOf(at), '2026-11-12');
    assert.strictEqual(monthOf(at), '2026-11');
  } finally { await finish(ctx); }
});

// ---- the machine reports ----------------------------------------------------------------------------------------------------

test('a run-end event feeds the ledger (with who started it and on which account); the copy browsers get has neither — and a snapshot adds only what the events missed', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const sse = await ctx.fetch(`/api/events?p=${m.serverId}`);
    const reader = sse.body.getReader();
    const readChunk = async () => { const { value } = await Promise.race([reader.read(), new Promise((_, rej) => setTimeout(() => rej(new Error('no SSE chunk')), 2000))]); return Buffer.from(value).toString(); };
    assert.match(await readChunk(), /"type":"hello"/);
    await report(ctx, runEnd('r1', { startedBy: { userId: ctx.ownerUserId, via: 'online' }, account: { id: 'acct_1', kind: 'api_key', agent: 'claude' } }));
    const chunk = await readChunk();
    assert.match(chunk, /"type":"run-end"/);
    assert.doesNotMatch(chunk, new RegExp(ctx.ownerUserId), 'who started it stays on the server');
    assert.doesNotMatch(chunk, /acct_1/);
    await reader.cancel();
    const rows = await ctx.db.knex('usage_ledger').where({ project_id: m.serverId });
    assert.strictEqual(rows.length, 1);
    assert.deepStrictEqual([rows[0].run_id, rows[0].actor_user_id, rows[0].account_id, rows[0].agent, rows[0].tokens, rows[0].cost_usd], ['r1', ctx.ownerUserId, 'acct_1', 'claude', 150, 0.5]);
    // a snapshot listing the same run and one more (it ended while the machine was offline)
    const usage = { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.25 };
    await report(ctx, { type: 'snapshot', p: 'aaaaaa', project: { config: { agent: 'claude' }, runtime: { agents: [
      { id: 'r1', tool: 'claude', status: 'done', endedAt: new Date().toISOString(), usage: { ...usage, costUsd: 0.5, inputTokens: 100, outputTokens: 50 } },
      { id: 'r2', tool: 'claude', status: 'failed', endedAt: new Date().toISOString(), usage, startedBy: { userId: ctx.ownerUserId } },
      { id: 'r3', tool: 'claude', status: 'running', usage },
      { id: 'r4', tool: 'claude', status: 'done', endedAt: new Date().toISOString() },
    ] } } });
    const all = await ctx.db.knex('usage_ledger').where({ project_id: m.serverId }).orderBy('run_id');
    assert.deepStrictEqual(all.map((r) => r.run_id), ['r1', 'r2'], 'r1 counted once, r2 added, a running run and one with no usage left out');
    assert.strictEqual((await ctx.db.sumUsage(m.serverId, { day: dayOf() })).usd, 0.75);
    // garbage never gets in
    await report(ctx, runEnd('r9', { usage: 'lots', startedBy: { userId: '../../etc' }, account: { id: 'x y' } }), runEnd('r10', { usage: { inputTokens: -5, costUsd: -1 } }), runEnd(undefined, {}));
    assert.strictEqual((await ctx.db.knex('usage_ledger').where({ project_id: m.serverId })).length, 2);
  } finally { await finish(ctx); }
});

// ---- the relay refuses, and says how much room is left ---------------------------------------------------------------------

test('a run over the project\'s daily budget is refused (402) — audited, nothing sent to the machine; reads, writes and cancelling are untouched', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    await ctx.db.setBudget(m.serverId, null, { perDayUsd: 1 }, ctx.ownerUserId);
    assert.strictEqual((await run(ctx, m.serverId)).status, 200, 'room left: it goes through');
    await report(ctx, runEnd('r1', { usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 1.25 } }));
    const before = m.ops().length;
    const res = await run(ctx, m.serverId);
    const body = await res.json();
    assert.strictEqual(res.status, 402);
    assert.match(body.error, /^budget-exceeded: project daily budget reached \(\$1\.25 of \$1\.00\)\. A project admin can raise it\./);
    assert.deepStrictEqual(body.budget, { scope: 'project', metric: 'usd' });
    assert.strictEqual(m.ops().length, before, 'the machine was not asked');
    for (const [path, b] of [['/api/orchestrate', { request: 'x' }], ['/api/chat/summarize', {}], ['/api/orchestrate/resume', {}], ['/api/task/T-1/isolate', {}]]) assert.strictEqual((await post(ctx, `${path}?p=${m.serverId}`, b)).status, 402, path);
    assert.strictEqual((await post(ctx, `/api/orchestrate/approve?p=${m.serverId}`, { decision: 'approve' })).status, 402, 'approving a gate lets the next step run an agent');
    assert.strictEqual((await post(ctx, `/api/orchestrate/approve?p=${m.serverId}`, { decision: 'cancel' })).status, 200, 'cancelling costs nothing');
    assert.strictEqual((await post(ctx, `/api/task?p=${m.serverId}`, { title: 'hello' })).status, 200);
    assert.strictEqual((await ctx.fetch(`/api/project?p=${m.serverId}`)).status, 200);
    const refused = (await audit(ctx, { action: 'run.refused' })).filter((e) => e.detail.reason === 'budget-exceeded');
    assert.ok(refused.length >= 6);
    assert.deepStrictEqual([refused[0].actor.id, refused[0].projectId, refused[0].detail.scope, refused[0].detail.metric, refused[0].detail.window, refused[0].detail.limit], [ctx.ownerUserId, m.serverId, 'project', 'usd', 'daily', 1]);
    // raise it: runs again
    await ctx.db.setBudget(m.serverId, null, { perDayUsd: 5 }, ctx.ownerUserId);
    assert.strictEqual((await run(ctx, m.serverId)).status, 200);
  } finally { await finish(ctx); }
});

test('monthly and token ceilings refuse too; yesterday\'s spending does not count against today', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const yesterday = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
    await report(ctx, runEnd('old', { endedAt: yesterday, usage: { inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 9 } }));
    await ctx.db.setBudget(m.serverId, null, { perDayUsd: 2 }, ctx.ownerUserId);
    assert.strictEqual((await run(ctx, m.serverId)).status, 200, 'the day is fresh');
    await ctx.db.setBudget(m.serverId, null, { perDayUsd: null, perMonthUsd: 2 }, ctx.ownerUserId);
    const sameMonth = dayOf(Date.now() - 36 * 3600 * 1000).slice(0, 7) === monthOf(Date.now());
    assert.strictEqual((await run(ctx, m.serverId)).status, sameMonth ? 402 : 200, 'the month counts what the month spent');
    await ctx.db.setBudget(m.serverId, null, { perMonthUsd: null, perDayTokens: 100 }, ctx.ownerUserId);
    await report(ctx, runEnd('t1', { usage: { inputTokens: 80, outputTokens: 40, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: null } }));
    const res = await run(ctx, m.serverId);
    assert.strictEqual(res.status, 402);
    assert.match((await res.json()).error, /project daily token budget reached \(120 of 100 tokens\)/);
  } finally { await finish(ctx); }
});

test('an account budget binds only the runs on that account; the machine\'s own login falls under the project\'s ceilings alone', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const key = (await addKey(ctx)).body.account;
    await post(ctx, `/api/accounts/${key.id}/share`, { projectId: m.serverId });
    await ctx.db.setBudget(m.serverId, key.id, { perDayUsd: 1 }, ctx.ownerUserId);
    await report(ctx, runEnd('a1', { account: { id: key.id, kind: 'api_key', agent: 'claude' }, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 3 } }));
    const res = await run(ctx, m.serverId);
    assert.strictEqual(res.status, 402);
    const body = await res.json();
    assert.match(body.error, /^budget-exceeded: account "Work key" daily budget reached \(\$3\.00 of \$1\.00\)/);
    assert.deepStrictEqual(body.budget, { scope: 'account', metric: 'usd' });
    assert.strictEqual((await audit(ctx, { action: 'run.refused' }))[0].detail.account, key.id);
    // the same member on no account (the machine's login): the project has no ceiling, so it runs
    await ctx.db.deleteAccount(key.id);
    assert.strictEqual((await run(ctx, m.serverId)).status, 200);
  } finally { await finish(ctx); }
});

test('the op frame carries the room that is left, so the machine can stop the agent mid-run', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    assert.strictEqual((await run(ctx, m.serverId)).status, 200);
    assert.strictEqual(m.ops().at(-1).budget, undefined, 'no budget, no frame field');
    await ctx.db.setBudget(m.serverId, null, { perRunUsd: 0.5, perDayUsd: 5, perMonthUsd: 3, perDayTokens: 10000 }, ctx.ownerUserId);
    await report(ctx, runEnd('r1', { usage: { inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 1.5 } }));
    assert.strictEqual((await run(ctx, m.serverId)).status, 200);
    assert.deepStrictEqual(m.ops().at(-1).budget, { perRunUsd: 0.5, remainingUsd: 1.5, remainingTokens: 9000 }, 'the tightest of day (3.5) and month (1.5) wins');
    // a task edit is not a run: no budget on it
    await post(ctx, `/api/task?p=${m.serverId}`, { title: 'x' });
    assert.strictEqual(m.ops().at(-1).budget, undefined);
  } finally { await finish(ctx); }
});

// ---- who may set them ---------------------------------------------------------------------------------------------------------

test('GET is for every member; PUT and DELETE need project.manage_budgets (Owner, Admin) — an Editor and a Viewer cannot, a stranger sees nothing', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const admin = await member(ctx, 'admin@example.com');
    const editor = await member(ctx, 'editor@example.com');
    const viewer = await member(ctx, 'viewer@example.com');
    const stranger = await member(ctx, 'stranger@example.com');
    await ctx.db.addProjectMember(m.serverId, admin.id, R(ctx.db).ADMIN);
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);
    await ctx.db.addProjectMember(m.serverId, viewer.id, R(ctx.db).VIEWER);
    const url = base(m.serverId);
    for (const who of [ctx, admin, editor, viewer]) assert.strictEqual((await who.fetch(url)).status, 200);
    assert.strictEqual((await stranger.fetch(url)).status, 403);
    assert.strictEqual((await (await viewer.fetch(url)).json()).canManage, false);
    assert.strictEqual((await (await admin.fetch(url)).json()).canManage, true);
    for (const who of [editor, viewer, stranger]) {
      assert.strictEqual((await put(who, url, { perDayUsd: 5 })).status, 403);
      assert.strictEqual((await del(who, `${url}/project`)).status, 403);
    }
    assert.deepStrictEqual((await ctx.db.getBudgets(m.serverId)).project, null, 'nothing was written');
    assert.strictEqual((await put(admin, url, { perDayUsd: 5, perRunUsd: 0.5 })).status, 200);
    assert.strictEqual((await put(ctx, url, { perMonthUsd: 50 })).status, 200);
    assert.deepStrictEqual((await (await viewer.fetch(url)).json()).budgets.project, { perRunUsd: 0.5, perDayUsd: 5, perMonthUsd: 50, perDayTokens: null, perMonthTokens: null });
    // the Admin cannot be cut off by an Editor-level role, and a custom role needs the permission itself
    const role = await ctx.db.createRole({ scope: 'project', ownerUserId: ctx.ownerUserId, name: 'Budget keeper', permissionKeys: ['project.read', 'project.manage_budgets'] });
    const keeper = await member(ctx, 'keeper@example.com');
    await ctx.db.addProjectMember(m.serverId, keeper.id, role.id);
    assert.strictEqual((await put(keeper, url, { perDayUsd: 7 })).status, 200);
    assert.strictEqual((await post(keeper, `/api/run?p=${m.serverId}`, { prompt: 'x' })).status, 403, 'and managing budgets is not running agents');
  } finally { await finish(ctx); }
});

test('PUT validates, needs a shared account for an account scope, audits every change with who made it', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const url = base(m.serverId);
    for (const bad of [{}, { perDayUsd: -1 }, { perDayUsd: 'x' }, { perDayTokens: 2.5 }, { wat: 1, perDayUsd: 1 }, { scope: 'team', perDayUsd: 1 }, { scope: 'account', perDayUsd: 1 }, { scope: 'account', accountId: 'nope', perDayUsd: 1 }]) {
      const r = await put(ctx, url, bad);
      assert.strictEqual(r.status, 400, JSON.stringify(bad));
    }
    const key = (await addKey(ctx)).body.account;
    assert.strictEqual((await put(ctx, url, { scope: 'account', accountId: key.id, perDayUsd: 2 })).status, 400, 'not shared on this project yet');
    await post(ctx, `/api/accounts/${key.id}/share`, { projectId: m.serverId });
    const ok = await put(ctx, url, { scope: 'account', accountId: key.id, perDayUsd: 2 });
    assert.deepStrictEqual([ok.status, (await ok.json()).scope], [200, `account:${key.id}`]);
    assert.strictEqual((await put(ctx, url, { perDayUsd: 5 })).status, 200);
    assert.strictEqual((await del(ctx, `${url}/project`)).status, 200);
    assert.strictEqual((await del(ctx, `${url}/account:${key.id}`)).status, 200);
    assert.strictEqual((await del(ctx, `${url}/bogus`)).status, 400);
    assert.deepStrictEqual(await ctx.db.getBudgets(m.serverId), { project: null, accounts: {} });
    const entries = (await audit(ctx, { action: 'budget.' })).reverse();
    assert.deepStrictEqual(entries.map((e) => [e.action, e.target, e.actor.id]), [['budget.set', `account:${key.id}`, ctx.ownerUserId], ['budget.set', 'project', ctx.ownerUserId], ['budget.remove', 'project', ctx.ownerUserId], ['budget.remove', `account:${key.id}`, ctx.ownerUserId]]);
    assert.deepStrictEqual([entries[1].detail.limits, entries[1].detail.changed], ['perDayUsd 5', ['perDayUsd']]);
    assert.ok(!JSON.stringify(entries).includes('sk-ant'), 'no secret anywhere in it');
  } finally { await finish(ctx); }
});

test('project.read carries the team\'s budget and what was spent, so the shared dashboard can show it', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const none = await (await ctx.fetch(`/api/project?p=${m.serverId}`)).json();
    assert.strictEqual(none.serverBudget.canManage, true, 'an admin is offered the page even before any ceiling exists');
    const viewer = await member(ctx, 'viewer@example.com');
    await ctx.db.addProjectMember(m.serverId, viewer.id, R(ctx.db).VIEWER);
    assert.strictEqual((await (await viewer.fetch(`/api/project?p=${m.serverId}`)).json()).serverBudget, undefined, 'a viewer sees nothing when there is nothing');
    await ctx.db.setBudget(m.serverId, null, { perDayUsd: 5 }, ctx.ownerUserId);
    await report(ctx, runEnd('r1'));
    const p = await (await viewer.fetch(`/api/project?p=${m.serverId}`)).json();
    assert.deepStrictEqual([p.serverBudget.limits.perDayUsd, p.serverBudget.spent.day.usd, p.serverBudget.canManage, p.serverBudget.url], [5, 0.5, false, `/projects/${m.serverId}/budgets`]);
  } finally { await finish(ctx); }
});

// ---- the page ----------------------------------------------------------------------------------------------------------------

test('the page escapes whatever the database holds — an account label and an owner email with live HTML render as text', async () => {
  const state = {
    budgets: { project: { perRunUsd: null, perDayUsd: 5, perMonthUsd: null, perDayTokens: null, perMonthTokens: null }, accounts: { a1: { perDayUsd: 1, perRunUsd: null, perMonthUsd: null, perDayTokens: null, perMonthTokens: null } } },
    accounts: [{ id: 'a1', label: '<img src=x onerror=alert(1)>', agent: 'claude', kind: 'api_key', ownerEmail: '"><script>alert(2)</script>@x.io' }],
    spent: { day: { usd: 2, tokens: 10, runs: 1 }, month: { usd: 2, tokens: 10, runs: 1 }, accounts: { a1: { day: { usd: 0.4, tokens: 1, runs: 1 }, month: { usd: 0.4, tokens: 1, runs: 1 } } } },
    canManage: true,
  };
  const page = await renderPage({ html: BUDGETS_PAGE_HTML, pathname: '/projects/p1/budgets', responses: () => state });
  assert.ok(!/<img src=x/.test(page.html) && !/<script>alert/.test(page.html), page.html);
  assert.match(page.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(page.html, /&quot;&gt;&lt;script&gt;alert\(2\)&lt;\/script&gt;@x\.io/);
  assert.match(page.html, /value="5"/);
  assert.match(page.html, /\$2\.00 of \$5\.00/);
  assert.strictEqual(page.requests[0].url, '/api/projects/p1/budgets');
});

test('the page for a member who cannot manage: the fields are disabled and say why', async () => {
  const page = await renderPage({ html: BUDGETS_PAGE_HTML, pathname: '/projects/p1/budgets', responses: () => ({ budgets: { project: null, accounts: {} }, accounts: [], spent: { day: { usd: 0, tokens: 0 }, month: { usd: 0, tokens: 0 }, accounts: {} }, canManage: false }) });
  assert.match(page.html, /disabled/);
  assert.doesNotMatch(page.html, /type="submit"/);
  assert.match(page.html, /needs the "Set the project’s agent budgets" permission/);
});
