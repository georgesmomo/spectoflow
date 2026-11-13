'use strict';
// The relay and agent accounts (D85): who may start an agent, which account the run uses, what the machine is handed and what the
// browser is not, and what is written down.
const { test } = require('node:test');
const assert = require('node:assert');
process.env.SPECTOFLOW_RELAY_REPLY_TIMEOUT_MS = '2000';
const { boot, member, online, post, put, addKey, audit, SECRET, OTHER_SECRET, json } = require('./helpers/accounts');
const { createVault, generateKey } = require('../src/vault');

const R = (db) => db.SYSTEM_ROLE_IDS;
async function finish(ctx) { await ctx.app.close(); await ctx.db.destroy(); }
const run = (who, serverId, prompt = 'build it') => who.fetch(`/api/run?p=${serverId}`, { method: 'POST', ...json({ prompt }) });
async function roleOf(ctx, name, permissionKeys) { return ctx.db.createRole({ scope: 'project', ownerUserId: ctx.ownerUserId, name, permissionKeys }); }

// ---- fine permissions ----

const RUN_ROUTES = [
  ['run.start', 'POST', '/api/run', { prompt: 'x' }],
  ['orchestrate.start', 'POST', '/api/orchestrate', { request: 'x' }],
  ['orchestrate.approve', 'POST', '/api/orchestrate/approve', { decision: 'approve' }],
  ['orchestrate.resume', 'POST', '/api/orchestrate/resume', {}],
  ['ask.answer', 'POST', '/api/ask/answer', { id: 'q1', selected: [] }],
  ['worktree.start', 'POST', '/api/task/T-001/isolate', {}],
  ['worktree.feedback', 'POST', '/api/task/T-001/isolate/feedback', { text: 'again' }],
  ['chat.summarize', 'POST', '/api/chat/summarize', {}],
];

test('every op that starts an agent needs project.run_agents, not project.write; and run_agents alone does not write', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const writer = await member(ctx, 'writer@example.com');
    const runner = await member(ctx, 'runner@example.com');
    const viewer = await member(ctx, 'viewer@example.com');
    await ctx.db.addProjectMember(m.serverId, writer.id, (await roleOf(ctx, 'Writer', ['project.read', 'project.write'])).id);
    await ctx.db.addProjectMember(m.serverId, runner.id, (await roleOf(ctx, 'Runner', ['project.read', 'project.run_agents'])).id);
    await ctx.db.addProjectMember(m.serverId, viewer.id, R(ctx.db).VIEWER);
    for (const [op, method, path, body] of RUN_ROUTES) {
      const go = (who) => who.fetch(`${path}?p=${m.serverId}`, { method, ...json(body) });
      assert.strictEqual((await go(writer)).status, 403, `${op}: write is not enough`);
      assert.strictEqual((await go(viewer)).status, 403, `${op}: a viewer cannot`);
      const before = m.ops().length;
      assert.strictEqual((await go(runner)).status, 200, `${op}: run_agents is enough`);
      assert.strictEqual(m.ops().length, before + 1, `${op}: the op reached the machine`);
      assert.strictEqual(m.ops().at(-1).op, op);
    }
    // run_agents alone does not let someone edit.
    for (const [path, body] of [['/api/task', { title: 'x' }], ['/api/files/write', { path: 'a.md', content: 'x' }]]) {
      assert.strictEqual((await runner.fetch(`${path}?p=${m.serverId}`, { method: 'POST', ...json(body) })).status, 403, path);
      assert.strictEqual((await writer.fetch(`${path}?p=${m.serverId}`, { method: 'POST', ...json(body) })).status, 200, path);
    }
    assert.strictEqual((await ctx.fetch(`/api/run/stop?p=${m.serverId}`, { method: 'POST', ...json({}) })).status, 200, 'stopping stays a write');
    assert.strictEqual((await runner.fetch(`/api/run/stop?p=${m.serverId}`, { method: 'POST', ...json({}) })).status, 403);
  } finally { await finish(ctx); }
});

// ---- what the machine gets ----

test('the machine gets the actor on every op, and for a run the account: a key travels to the machine only, never to the browser', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const key = (await addKey(ctx)).body.account;
    // A non-run op: the actor, no account.
    const task = await post(ctx, `/api/task?p=${m.serverId}`, { title: 'hello' });
    assert.strictEqual(task.status, 200);
    assert.deepStrictEqual(m.ops().at(-1).actor, { userId: ctx.ownerUserId });
    assert.strictEqual(m.ops().at(-1).account, undefined);
    // A run: the account, with its key.
    const res = await run(ctx, m.serverId);
    const text = await res.text();
    assert.strictEqual(res.status, 200);
    assert.ok(!text.includes(SECRET), 'the browser never sees the key');
    const frame = m.ops().at(-1);
    assert.deepStrictEqual(frame.account, { id: key.id, kind: 'api_key', agent: 'claude', secret: SECRET });
    assert.deepStrictEqual(frame.actor, { userId: ctx.ownerUserId });
    assert.ok((await ctx.db.findAccount(key.id)).lastUsedAt, 'last use recorded');
  } finally { await finish(ctx); }
});

test('which account a run uses: the saved choice, else your own, else a shared one, else the machine\'s own login', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const editor = await member(ctx, 'editor-pick@example.com');
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);
    const last = () => m.ops().at(-1).account;

    // Nothing at all: no account (the CLI on the machine is what it is).
    assert.strictEqual((await run(editor, m.serverId)).status, 200);
    assert.strictEqual(last(), undefined);

    // A shared account (the owner's).
    const shared = (await addKey(ctx, { label: 'Team key' })).body.account;
    assert.strictEqual((await post(ctx, `/api/accounts/${shared.id}/share`, { projectId: m.serverId })).status, 200);
    await run(editor, m.serverId);
    assert.strictEqual(last().id, shared.id);
    assert.strictEqual(last().secret, SECRET);

    // The editor's own account wins by default...
    const mine = (await addKey(editor, { apiKey: OTHER_SECRET, label: 'Mine' })).body.account;
    await run(editor, m.serverId);
    assert.deepStrictEqual([last().id, last().secret], [mine.id, OTHER_SECRET]);
    // ...unless they chose the shared one.
    assert.strictEqual((await put(editor, `/api/projects/${m.serverId}/account-preference`, { accountId: shared.id })).status, 200);
    await run(editor, m.serverId);
    assert.strictEqual(last().id, shared.id);
    // Stopping the share ends it; the preference is forgotten with it.
    await ctx.fetch(`/api/accounts/${shared.id}/share/${m.serverId}`, { method: 'DELETE' });
    await run(editor, m.serverId);
    assert.strictEqual(last().id, mine.id);
    // Another member's account is never picked for you: the owner runs on their own key, not the editor's.
    await run(ctx, m.serverId);
    assert.strictEqual(last().id, shared.id);
    assert.notStrictEqual(last().id, mine.id);
    // The audit says which account and where it came from, never the key.
    const runs = (await audit(ctx, { projectId: m.serverId, action: 'op.run.start' })).reverse();
    assert.strictEqual(runs[0].detail.account, 'machine login');
    assert.deepStrictEqual(runs[2].detail.account, { id: mine.id, kind: 'api_key', source: 'personal' });
    assert.strictEqual(runs[1].detail.account.source, 'shared');
  } finally { await finish(ctx); }
});

test('an account only counts for the agent the project runs: a Claude key is not used for a Codex project', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx, { agent: 'codex' });
    await addKey(ctx); // claude
    await run(ctx, m.serverId);
    assert.strictEqual(m.ops().at(-1).account, undefined);
    const codex = (await addKey(ctx, { agent: 'codex', apiKey: OTHER_SECRET, label: 'Codex key' })).body.account;
    await run(ctx, m.serverId);
    assert.deepStrictEqual(m.ops().at(-1).account, { id: codex.id, kind: 'api_key', agent: 'codex', secret: OTHER_SECRET });
  } finally { await finish(ctx); }
});

test('a subscription login is passed as a reference with no secret, and only for a project on its own machine', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const sub = (await post(ctx, '/api/accounts', { agent: 'claude', kind: 'subscription', label: 'My plan', machineId: ctx.machine.id }).then((r) => r.json())).account;
    await run(ctx, m.serverId);
    assert.deepStrictEqual(m.ops().at(-1).account, { id: sub.id, kind: 'subscription', agent: 'claude' });
    // Declared on another machine, it is not usable for this project.
    const m2 = ctx.db.createMachine('other', ctx.ownerUserId); await m2.ready;
    await ctx.db.knex('agent_accounts').where({ id: sub.id }).update({ machine_id: m2.id });
    await run(ctx, m.serverId);
    assert.strictEqual(m.ops().at(-1).account, undefined);
  } finally { await finish(ctx); }
});

// ---- governance ----

test('a project that forbids personal accounts: only shared accounts run agents, and with none the error says so; nothing reaches the machine', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const editor = await member(ctx, 'editor-forbid@example.com');
    await ctx.db.addProjectMember(m.serverId, editor.id, R(ctx.db).EDITOR);
    const mine = (await addKey(editor, { apiKey: OTHER_SECRET })).body.account;
    await ctx.db.setForbidPersonal(m.serverId, true);

    const before = m.ops().length;
    const refused = await run(editor, m.serverId);
    assert.strictEqual(refused.status, 403);
    const { error } = await refused.json();
    assert.match(error, /does not allow personal accounts/);
    assert.match(error, /Ask a project admin to share one/);
    assert.strictEqual(m.ops().length, before, 'no op, no key, left the server');
    const refusal = (await audit(ctx, { projectId: m.serverId })).find((e) => e.action === 'run.refused');
    assert.deepStrictEqual([refusal.actor.id, refusal.target], [editor.id, 'run.start']);

    // The owner's own (personal) account does not get around it either.
    await addKey(ctx);
    assert.strictEqual((await run(ctx, m.serverId)).status, 403);

    // A shared account does — and it is the one used, even for the member who has a personal one.
    const shared = (await addKey(ctx, { label: 'Team key' })).body.account;
    await post(ctx, `/api/accounts/${shared.id}/share`, { projectId: m.serverId });
    assert.strictEqual((await run(editor, m.serverId)).status, 200);
    assert.strictEqual(m.ops().at(-1).account.id, shared.id);
    assert.notStrictEqual(m.ops().at(-1).account.id, mine.id);
    // Lifting the rule gives the member their own account back.
    await ctx.db.setForbidPersonal(m.serverId, false);
    await run(editor, m.serverId);
    assert.strictEqual(m.ops().at(-1).account.id, mine.id);
  } finally { await finish(ctx); }
});

test('a member without project.use_shared_accounts does not get the shared accounts', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const runner = await member(ctx, 'runner-noshare@example.com');
    await ctx.db.addProjectMember(m.serverId, runner.id, (await roleOf(ctx, 'Runner', ['project.read', 'project.run_agents'])).id);
    const shared = (await addKey(ctx)).body.account;
    await post(ctx, `/api/accounts/${shared.id}/share`, { projectId: m.serverId });
    await run(runner, m.serverId);
    assert.strictEqual(m.ops().at(-1).account, undefined, 'falls back to the machine login');
    await ctx.db.setForbidPersonal(m.serverId, true);
    assert.strictEqual((await run(runner, m.serverId)).status, 403, 'and with personal accounts forbidden, nothing is left');
  } finally { await finish(ctx); }
});

// ---- failures ----

test('an account whose key cannot be opened refuses the run with a clear error and sends nothing', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    const key = (await addKey(ctx)).body.account;
    const before = m.ops().length;

    // Sealed under another vault key (the operator changed it without rotating).
    await ctx.db.knex('agent_accounts').where({ id: key.id }).update({ secret_ciphertext: createVault({ key: generateKey() }).encrypt(SECRET, 'agent-account', key.id) });
    let res = await run(ctx, m.serverId);
    assert.strictEqual(res.status, 409);
    assert.match((await res.json()).error, /cannot be read by the server/);
    // Damaged in the database.
    const good = ctx.vault.encrypt(SECRET, 'agent-account', key.id);
    const bad = good.slice(0, -3) + (good.endsWith('AAA') ? 'BBB' : 'AAA');
    await ctx.db.knex('agent_accounts').where({ id: key.id }).update({ secret_ciphertext: bad });
    res = await run(ctx, m.serverId);
    assert.strictEqual(res.status, 409);
    assert.strictEqual(m.ops().length, before);
    const refusals = (await audit(ctx, { projectId: m.serverId })).filter((e) => e.action === 'run.refused');
    assert.deepStrictEqual(refusals.map((e) => e.detail.code).sort(), ['tampered', 'wrong-key']);
    // Put it right and the run goes through.
    await ctx.db.knex('agent_accounts').where({ id: key.id }).update({ secret_ciphertext: good });
    assert.strictEqual((await run(ctx, m.serverId)).status, 200);
  } finally { await finish(ctx); }
});

test('an offline machine: the run is refused before any key is decrypted', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    await addKey(ctx);
    ctx.app.connectorRegistry.markWsDisconnected(ctx.machine.id, m.sock);
    let opened = 0;
    const decrypt = ctx.vault.decrypt;
    ctx.vault.decrypt = (...a) => { opened++; return decrypt(...a); };
    assert.strictEqual((await run(ctx, m.serverId)).status, 503);
    assert.strictEqual(opened, 0);
  } finally { await finish(ctx); }
});

test('the machine\'s own error is passed on, and recorded with its status', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx, { reply: () => ({ error: { status: 403, message: 'Running agents from the online dashboard is turned off for this project.' } }) });
    const res = await run(ctx, m.serverId);
    assert.strictEqual(res.status, 403);
    assert.match((await res.json()).error, /turned off/);
    const entry = (await audit(ctx, { projectId: m.serverId, action: 'op.run.start' }))[0];
    assert.strictEqual(entry.detail.status, 403);
  } finally { await finish(ctx); }
});

// ---- what is written down ----

test('the audit log records writes and runs with a target and harmless facts: never a prompt, never file content, never a key', async () => {
  const ctx = await boot();
  try {
    const m = await online(ctx);
    await addKey(ctx);
    await post(ctx, `/api/files/write?p=${m.serverId}`, { path: 'docs/a.md', content: 'TOP-SECRET-CONTENT' });
    await run(ctx, m.serverId, 'PRIVATE-PROMPT-TEXT');
    await post(ctx, `/api/task?p=${m.serverId}`, { title: 'Ship it' });
    await ctx.authedFetch(`/api/files/read?p=${m.serverId}&path=a.md`); // a read: not logged
    await ctx.authedFetch(`/api/project?p=${m.serverId}`);              // a read: not logged
    const entries = (await audit(ctx, { projectId: m.serverId })).reverse().filter((e) => e.action.startsWith('op.'));
    assert.deepStrictEqual(entries.map((e) => e.action), ['op.files.write', 'op.run.start', 'op.task.add']);
    assert.deepStrictEqual([entries[0].target, entries[0].detail.bytes, entries[0].detail.status], ['docs/a.md', 18, 200]);
    assert.strictEqual(entries[1].detail.promptChars, 19);
    assert.strictEqual(entries[1].detail.agent, 'claude');
    assert.strictEqual(entries[2].target, 'Ship it');
    assert.strictEqual(entries.every((e) => e.actor.id === ctx.ownerUserId), true);
    const dump = JSON.stringify(await audit(ctx));
    for (const s of ['TOP-SECRET-CONTENT', 'PRIVATE-PROMPT-TEXT', SECRET]) assert.ok(!dump.includes(s), s);
    assert.ok(entries.every((e) => /^[0-9a-f]{16}$/.test(e.ipHash)), 'a salted hash of the address, never the address');
    assert.ok(!dump.includes('127.0.0.1'));
  } finally { await finish(ctx); }
});
