'use strict';
// Enforced budgets (D87): the arithmetic (room, meter, the cost per token learned from real runs), what the parsers report mid-run,
// and the pipeline — a run refused at the start, a run stopped half way, a workflow run blocked with the reason.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const budget = require('../lib/budget');
const usageLib = require('../lib/usage');
const costs = require('../lib/costs');
const agentOutput = require('../lib/agent-output');
const store = require('../lib/store');
const flow = require('../lib/flow');
const orch = require('../lib/dashboard/orchestrator');
const { ops } = require('../lib/dashboard/ops');
const { startRun } = require('../lib/dashboard/runner');
const { runSummarize } = require('../lib/dashboard/summarize');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const AGENT = path.resolve(__dirname, 'fixtures', 'write-agent.js').split(path.sep).join('/');
const FIXT = (f) => path.join(__dirname, 'fixtures', f);
const noEmit = () => {};
const env = (o) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = String(v); } };

// `stream`: the stub speaks Claude Code's stream-json (a custom runner command is plain text unless config.json says otherwise).
function project({ budgets, cfg = {}, runner = `node ${AGENT}`, agent = 'claude', stream = true } = {}) {
  const d = tmpDir('stf-budget-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'autopilot', agent, runners: { [agent]: runner }, ...(stream ? { runnerOutput: { [agent]: 'claude-stream-json' } } : {}), sandbox: 'off', ...(budgets ? { budgets } : {}), ...cfg }, null, 2));
  allowRunners(d);
  return d;
}
const setBudgets = (d, b) => { const cp = path.join(d, '.spectoflow', 'config.json'); const c = JSON.parse(fs.readFileSync(cp, 'utf8')); if (b) c.budgets = b; else delete c.budgets; fs.writeFileSync(cp, JSON.stringify(c)); };
const runToEnd = (root, o) => new Promise((resolve) => {
  const events = [];
  const r = startRun(root, o, (e) => { events.push(e); if (e.type === 'run-end') resolve({ r, events, end: e }); });
  if (r.error) resolve({ r, events, end: null });
});
const lastRun = (root) => store.readRuntime(root).agents.at(-1);
const texts = (root) => store.readRuntime(root).messages.map((m) => m.text);

// ---- the arithmetic ------------------------------------------------------------------------------------------------------------

test('validate / normalize / clean: positive amounts, whole tokens, known keys; null clears; nothing invalid is ever kept', () => {
  assert.strictEqual(budget.validate(null), null);
  assert.strictEqual(budget.validate({ perRun: 0.5, perDay: 5, perTask: null, tokens: { perRun: 4000 } }), null);
  for (const bad of [[], 'x', { perRun: 0 }, { perRun: -1 }, { perRun: '3' }, { perMonth: 1 }, { tokens: [] }, { tokens: { perRun: 1.5 } }, { tokens: { perWeek: 3 } }, { perDay: 1e9 }]) assert.ok(budget.validate(bad), JSON.stringify(bad));
  const n = budget.normalize({ perRun: 0.5, perDay: 'x', perTask: -3, tokens: { perDay: 1000.7, perRun: 'a' } });
  assert.deepStrictEqual(n.usd, { perRun: 0.5, perDay: null, perTask: null });
  assert.deepStrictEqual(n.tokens, { perRun: null, perDay: 1000, perTask: null });
  assert.strictEqual(n.any, true);
  assert.strictEqual(budget.normalize(undefined).any, false);
  assert.deepStrictEqual(budget.clean({ perRun: 0.5, perDay: null, tokens: { perRun: null } }), { perRun: 0.5 });
  assert.strictEqual(budget.clean({ perRun: null }), null);
  assert.deepStrictEqual(budget.fromOpFrame({ budget: { perRunUsd: 1, remainingUsd: 2.5, remainingTokens: 900, evil: 1, other: 'x' } }), { perRunUsd: 1, remainingUsd: 2.5, remainingTokens: 900 });
  assert.strictEqual(budget.fromOpFrame({ budget: { perRunUsd: 'x', remainingUsd: -1 } }), undefined);
  assert.strictEqual(budget.fromOpFrame({}), undefined);
});

// Two REAL Claude Code runs (test/fixtures/claude-real-*.jsonl): the second one's cost is predicted from the first one's.
test('the cost per token is learned from what earlier runs REPORTED — and predicts a real later run to the cent', () => {
  const read = (f) => agentOutput.parseAll('claude-stream-json', fs.readFileSync(FIXT(f), 'utf8'));
  const first = read('claude-real-first.jsonl'), second = read('claude-real-resumed.jsonl');
  assert.ok(first.usage.costUsd > 0 && first.usage.cacheCreation1hTokens > 0, 'Claude splits its cache writes by price');
  const rt = {};
  usageLib.addUsage(rt, 'claude', first.usage, Date.now());
  const model = first.usage.model;
  const rate = budget.rateFor(rt, model);
  assert.ok(rate > 0);
  // the second fixture is a resumed session: its `usage` is the invocation's, its cost cumulative — take the tokens of the session total
  // the way Claude reports them in modelUsage (4 / 131 / 28635 / 58035 tokens, all 1h cache writes) and the cumulative cost
  const est = budget.estimateUsd({ inputTokens: 4, outputTokens: 131, cacheReadTokens: 28635, cacheCreationTokens: 58035, cacheCreation1hTokens: 58035 }, rate);
  assert.ok(Math.abs(est - 0.01195925) < 1e-8, `estimated ${est} for a reported 0.01195925`);
  assert.strictEqual(budget.rateFor(rt, 'some-other-model'), null, 'no report for a model: no rate, never a guess');
  assert.strictEqual(budget.rateFor({}, model), null);
  // a total that mixes runs with and without a cost cannot give a unit price
  usageLib.addUsage(rt, 'claude', { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: null, model }, Date.now());
  assert.strictEqual(budget.rateFor(rt, model), null);
});

test('room: what is left today and on the task sets the run\'s cap, the tightest ceiling binds, a reached ceiling blocks', () => {
  const limits = budget.normalize({ perRun: 1, perDay: 5, perTask: 2, tokens: { perDay: 10000 } });
  const day = budget.dayKey();
  const rt = { usage: { byDay: { [day]: { runs: 3, costRuns: 3, costUsd: 4.5, inputTokens: 4000, outputTokens: 1000 }, '2000-01-01': { costUsd: 99 } }, byTask: { 'T-1': { runs: 1, costUsd: 1.8 } } } };
  const r = budget.room({ limits, runtime: rt, task: 'T-1' });
  assert.strictEqual(r.blocked, null);
  assert.ok(Math.abs(r.usd - 0.2) < 1e-9, 'the task has 0.2 left, tighter than the run (1) and the day (0.5)');
  assert.strictEqual(r.bindingUsd.scope, 'task');
  assert.strictEqual(r.tokens, 5000);
  assert.strictEqual(r.bindingTokens.scope, 'day');
  const other = budget.room({ limits, runtime: rt, task: 'T-9' });
  assert.ok(Math.abs(other.usd - 0.5) < 1e-9 && other.bindingUsd.scope === 'day');
  const over = budget.room({ limits: budget.normalize({ perDay: 4.5 }), runtime: rt });
  assert.strictEqual(over.blocked.scope, 'day');
  assert.match(over.blocked.message, /^daily budget reached \(\$4\.50 of \$4\.50\)/);
  assert.strictEqual(budget.room({ limits: budget.normalize({ perTask: 1 }), runtime: rt, task: 'T-1' }).blocked.scope, 'task');
  assert.strictEqual(budget.room({ limits: budget.normalize({}), runtime: rt }).active, false);
  // estimated cost of runs stopped early counts too
  assert.strictEqual(budget.room({ limits: budget.normalize({ perDay: 5 }), runtime: { usage: { byDay: { [day]: { costUsd: 4, estUsd: 1 } } } } }).blocked.scope, 'day');
  // the team server's ceilings
  const srv = budget.room({ limits, runtime: rt, task: 'T-9', remote: { remainingUsd: 0.1, remainingTokens: 800 } });
  assert.ok(Math.abs(srv.usd - 0.1) < 1e-9 && srv.bindingUsd.scope === 'server' && srv.tokens === 800);
  assert.strictEqual(budget.room({ limits, runtime: rt, task: 'T-9', remote: { remainingUsd: 0 } }).blocked.scope, 'server');
});

test('meter: tokens are exact, USD is an estimate flagged as one, a cost the agent reports is used as is', () => {
  const full = (o) => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cacheCreation1hTokens: 0, costUsd: null, model: 'm', ...o });
  const rt = { usage: { byModel: { m: { runs: 1, costRuns: 1, costUsd: 0.01, inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 } } } }; // 1e-5 per input token
  const meter = (limits, extra) => budget.createMeter(budget.room({ limits: budget.normalize(limits), runtime: rt, ...extra }), { runtime: rt });
  const t = meter({ tokens: { perRun: 500 } });
  assert.strictEqual(t.check(full({ inputTokens: 499 })), null);
  const hit = t.check(full({ inputTokens: 300, outputTokens: 250 }));
  assert.deepStrictEqual([hit.reason, hit.scope, hit.metric, hit.estimated, hit.tokens], ['budget-exceeded', 'run', 'tokens', false, 550]);
  const u = meter({ perRun: 0.05 });
  assert.strictEqual(u.check(full({ inputTokens: 4000 })), null, '0.04 estimated, under the cap');
  const e = u.check(full({ inputTokens: 5000 }));
  assert.strictEqual(e.estimated, true);
  assert.match(e.message, /^per-run budget reached \(≈ \$0\.050 of \$0\.050, estimated from the tokens so far\)/);
  const reported = u.check(full({ inputTokens: 1, costUsd: 0.06 }));
  assert.strictEqual(reported.estimated, false, 'a reported cost is not an estimate');
  assert.strictEqual(u.canWatchUsd('m'), true);
  assert.strictEqual(u.canWatchUsd('never-seen'), false);
  assert.strictEqual(u.check(full({ model: 'never-seen', inputTokens: 10 ** 9 })), null, 'no rate for the model: nothing is guessed');
  assert.strictEqual(u.check(null), null);
  // the room left binds: a run that starts with 0.02 left stops at 0.02
  const left = budget.createMeter(budget.room({ limits: budget.normalize({ perRun: 1, perDay: 0.03 }), runtime: { usage: { ...rt.usage, byDay: { [budget.dayKey()]: { costUsd: 0.01 } } } } }), { runtime: rt });
  assert.strictEqual(left.check(full({ inputTokens: 1900 })), null);
  assert.strictEqual(left.check(full({ inputTokens: 2100 })).scope, 'day');
});

test('gate: the room, a meter only for agents that report usage, a refusal with the reason', () => {
  const d = project({ budgets: { perDay: 1 } });
  const g = budget.gate(d, { reportsUsage: true });
  assert.strictEqual(g.ok, true);
  assert.ok(g.meter && g.room.usd === 1);
  assert.strictEqual(budget.gate(d, { reportsUsage: false }).meter, null, 'plain-text agents cannot be metered');
  store.updateRuntime(d, (rt) => { usageLib.addUsage(rt, 'claude', { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 1, model: 'm' }, Date.now()); });
  const refused = budget.gate(d, { reportsUsage: true });
  assert.strictEqual(refused.ok, false);
  assert.strictEqual(refused.blocked.scope, 'day');
  assert.strictEqual(budget.gate(project(), { reportsUsage: true }).meter, null, 'no budgets, no meter');
});

// ---- what the parsers report while a run is going on -------------------------------------------------------------------------

test('progress: a message announced once per content block is counted once; the final result takes over; sub-agents count', () => {
  const p = agentOutput.createParser('claude-stream-json');
  const u = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 } };
  const ev = (o) => p.line(JSON.stringify(o));
  assert.strictEqual(p.progress(), null, 'nothing yet');
  ev({ type: 'system', subtype: 'init', model: 'claude-x', session_id: 's' });
  ev({ type: 'assistant', message: { id: 'm1', usage: u, content: [{ type: 'text', text: 'a' }] } });
  ev({ type: 'assistant', message: { id: 'm1', usage: u, content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } });
  assert.deepStrictEqual(p.progress(), { inputTokens: 10, outputTokens: 20, cacheReadTokens: 1000, cacheCreationTokens: 2000, cacheCreation1hTokens: 2000, costUsd: null, model: 'claude-x' });
  ev({ type: 'assistant', parent_tool_use_id: 'sub', message: { id: 'm2', usage: { ...u, output_tokens: 5 }, content: [{ type: 'text', text: 'sub-agent' }] } });
  assert.strictEqual(p.progress().outputTokens, 25);
  ev({ type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.5, duration_ms: 9, usage: { input_tokens: 99, output_tokens: 98, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
  assert.deepStrictEqual([p.progress().inputTokens, p.progress().costUsd], [99, 0.5], 'once the result is in, it is the truth');
  assert.strictEqual(p.reportsUsage, true);
  assert.strictEqual(agentOutput.createParser('text').progress(), null);
  assert.strictEqual(agentOutput.createParser('text').reportsUsage, false);
  const cx = agentOutput.createParser('codex-jsonl');
  assert.strictEqual(cx.progress(), null);
  cx.line(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 } }));
  assert.deepStrictEqual([cx.progress().inputTokens, cx.progress().cacheReadTokens, cx.progress().outputTokens, cx.progress().costUsd], [60, 40, 7, null]);
});

test('progress on a REAL Claude Code stream equals what its result reports, to the token', () => {
  const lines = fs.readFileSync(FIXT('claude-real-first.jsonl'), 'utf8').split('\n').filter(Boolean);
  const p = agentOutput.createParser('claude-stream-json');
  let before = null;
  for (const l of lines) { if (JSON.parse(l).type === 'result') before = p.progress(); p.line(l); }
  const after = p.progress(), usage = p.usage();
  assert.ok(before && before.model, 'the model is known from the init event');
  assert.strictEqual(before.cacheCreationTokens, usage.cacheCreationTokens);
  assert.strictEqual(before.cacheReadTokens, usage.cacheReadTokens);
  assert.strictEqual(before.cacheCreation1hTokens, usage.cacheCreation1hTokens);
  assert.strictEqual(after.costUsd, usage.costUsd);
});

test('partialUsage: what a stopped run still consumed — flagged partial, its cost an estimate, nothing when nothing was seen', () => {
  assert.strictEqual(agentOutput.partialUsage(null), null);
  assert.strictEqual(agentOutput.partialUsage({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }), null);
  const u = agentOutput.partialUsage({ inputTokens: 5, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 3, cacheCreation1hTokens: 0, model: 'm' }, { durationMs: 40, costUsd: 0.002 });
  assert.deepStrictEqual([u.partial, u.costEstimated, u.costUsd, u.durationMs, u.model], [true, true, 0.002, 40, 'm']);
  assert.strictEqual(agentOutput.partialUsage({ inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }).costUsd, null);
});

test('usage totals: an estimate is kept apart (estUsd), a partial run never skews the per-model unit price, tasks are counted', () => {
  const rt = {};
  const full = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.5, model: 'm' };
  usageLib.addUsage(rt, 'claude', full, Date.now(), { task: 'T-1', step: 'Develop' });
  usageLib.addUsage(rt, 'claude', { ...full, costUsd: 0.2, costEstimated: true, partial: true }, Date.now(), { task: 'T-1' });
  const day = rt.usage.byDay[budget.dayKey()];
  assert.deepStrictEqual([day.runs, day.costRuns, day.costUsd, day.estUsd], [2, 1, 0.5, 0.2]);
  assert.deepStrictEqual([rt.usage.byModel.m.runs, rt.usage.byModel.m.costUsd], [1, 0.5], 'byModel keeps to complete runs');
  assert.strictEqual(rt.usage.byTask['T-1'].runs, 2);
  assert.strictEqual(budget.rateFor(rt, 'm') > 0, true);
  assert.deepStrictEqual(budget.spentToday(rt), { usd: 0.7, tokens: 220, runs: 2 });
  assert.strictEqual(budget.spentTask(rt, 'T-1').usd, 0.7);
});

test('the Costs tab: bars of what was spent against each ceiling, the last stop, what cannot be enforced', () => {
  const day = budget.dayKey();
  const rt = {
    usage: { byDay: { [day]: { runs: 2, costRuns: 2, costUsd: 3, inputTokens: 700 } }, byTask: { 'T-1': { runs: 1, costUsd: 1.5 }, 'T-2': { runs: 1, costUsd: 0.2 } }, unreported: { opencode: 1 } },
    agents: [{ id: 'r1', tool: 'claude', usage: { costUsd: 0.6, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 }, stopReason: 'budget-exceeded' }],
    budget: { last: { at: 'x', reason: 'budget-exceeded', scope: 'run', message: 'per-run budget reached' }, warned: { 'agent:opencode': { at: 'y', text: '⚠ opencode reports no usage' } } },
  };
  const c = costs.summarize(rt, { budgets: budget.normalize({ perRun: 0.5, perDay: 4, perTask: 2, tokens: { perDay: 1000 } }) });
  const bar = (id) => c.budget.bars.find((b) => b.id === id);
  assert.deepStrictEqual([bar('day-usd').pct, bar('day-usd').over], [75, false]);
  assert.strictEqual(bar('day-tokens').pct, 70);
  assert.strictEqual(bar('task-usd:T-1').pct, 75);
  assert.deepStrictEqual([bar('run-usd').spent, bar('run-usd').over], [0.6, true]);
  assert.strictEqual(c.budget.last.scope, 'run');
  assert.deepStrictEqual(c.budget.warnings, ['⚠ opencode reports no usage']);
  assert.strictEqual(c.runs[0].stopReason, 'budget-exceeded');
  assert.strictEqual(costs.summarize(rt).budget, null, 'no budgets given: no section');
});

// ---- settings ----------------------------------------------------------------------------------------------------------------

test('settings.save: budgets are set and cleared locally, validated (400), and a remote caller can never touch them', async () => {
  const d = project();
  const ctx = { emit: noEmit };
  const read = () => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
  const r = await ops['settings.save'](d, { budgets: { perRun: 0.5, perDay: 5, tokens: { perRun: 4000, perDay: null } } }, ctx);
  assert.deepStrictEqual(read().budgets, { perRun: 0.5, perDay: 5, tokens: { perRun: 4000 } });
  assert.deepStrictEqual(r.config.budgets, { perRun: 0.5, perDay: 5, tokens: { perRun: 4000 } });
  await assert.rejects(() => ops['settings.save'](d, { budgets: { perRun: -2 } }, ctx), (e) => e.status === 400 && /positive amount/.test(e.message));
  assert.deepStrictEqual(read().budgets.perRun, 0.5, 'a refused patch changes nothing');
  await ops['settings.save'](d, { budgets: { perRun: 9 } }, { emit: noEmit, remote: true });
  await ops['settings.save'](d, { budgets: null }, { emit: noEmit, remote: true });
  assert.strictEqual(read().budgets.perRun, 0.5, 'a remote member cannot lift the ceiling that binds their runs');
  await ops['settings.save'](d, { budgets: null }, ctx);
  assert.strictEqual(read().budgets, undefined);
  const p = await ops['project.read'](d, {}, ctx);
  assert.strictEqual(p.costs.budget.hasLimits, false);
});

// ---- the pipeline ------------------------------------------------------------------------------------------------------------

test('a run is refused at the start when the day is already spent — with the reason, nothing spawned', async () => {
  const d = project({ budgets: { perDay: 1 } });
  store.updateRuntime(d, (rt) => { usageLib.addUsage(rt, 'claude', { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 1.2, model: 'm' }, Date.now()); });
  const events = [];
  const r = startRun(d, { prompt: 'x', agent: 'claude' }, (e) => events.push(e));
  assert.match(r.error, /^budget-exceeded: daily budget reached \(\$1\.20 of \$1\.00\)/);
  assert.strictEqual(r.budgetExceeded.scope, 'day');
  assert.strictEqual(r.child, undefined);
  assert.ok(!events.some((e) => e.type === 'run-start'), 'no run was recorded');
  assert.strictEqual(store.readRuntime(d).budget.last.phase, 'start');
  assert.strictEqual(store.readRuntime(d).budget.last.reason, 'budget-exceeded');
  // the one-shot agents answer to it too
  store.updateRuntime(d, (rt) => { rt.messages = [{ id: 'm1', role: 'user', kind: 'message', text: 'hello' }]; });
  assert.match(runSummarize(d, {}, noEmit).error, /^budget-exceeded: daily budget reached/);
});

test('a TOKEN budget stops the agent mid-run: cleanly, with the reason, and what it consumed is still booked', async () => {
  const d = project({ budgets: { tokens: { perRun: 5000 } } });
  env({ STF_STREAM: 8, STF_GAP_MS: 150 });
  try {
    const { events, end } = await runToEnd(d, { prompt: 'long job', agent: 'claude' });
    // "stopped half way, not after the 8 steps" is what the status and the booked tokens below say (a stop after the 2nd message of 8) —
    // not a wall-clock bound, which a loaded machine (a process that takes a second to start) turns into a flake.
    const run = lastRun(d);
    assert.strictEqual(run.status, 'stopped');
    assert.strictEqual(run.stopReason, 'budget-exceeded');
    assert.deepStrictEqual([run.budget.scope, run.budget.metric, run.budget.estimated, run.budget.stopped], ['run', 'tokens', false, true]);
    assert.match(run.budget.message, /^per-run token budget reached/);
    assert.deepStrictEqual([end.budget.stopped, end.code], [true, null]);
    assert.ok(texts(d).some((t) => /^⛔ budget-exceeded — per-run token budget reached.*the agent was stopped/.test(t)));
    // 3030 tokens per message (counted once although each was announced twice): stopped after the 2nd, which crossed 5000
    assert.strictEqual(run.usage.partial, true);
    assert.strictEqual(run.usage.inputTokens + run.usage.outputTokens + run.usage.cacheReadTokens + run.usage.cacheCreationTokens, 6060);
    assert.strictEqual(run.usage.costUsd, null, 'no earlier run to learn a price from: no cost invented');
    assert.strictEqual(store.readRuntime(d).usage.byDay[budget.dayKey()].inputTokens, 20);
    assert.strictEqual(store.readRuntime(d).budget.last.runId, run.id);
    assert.ok(events.some((e) => e.type === 'run-end' && e.budget && e.budget.stopped));
    // the day's tokens now count against a daily token budget
    setBudgets(d, { tokens: { perDay: 6000 } });
    assert.match(startRun(d, { prompt: 'again', agent: 'claude' }, noEmit).error, /^budget-exceeded: daily token budget reached/);
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined }); }
});

test('an agent that catches SIGTERM and exits by itself (Claude Code leaves with 143) is still a run STOPPED by the budget, with its usage booked', async () => {
  const d = project({ budgets: { tokens: { perRun: 5000 } } });
  env({ STF_STREAM: 8, STF_GAP_MS: 150, STF_TRAP: 1 });
  try {
    const { end } = await runToEnd(d, { prompt: 'long job', agent: 'claude' });
    const run = lastRun(d);
    assert.strictEqual(end.code, 143, 'the process left with its own exit code, not on a signal');
    assert.deepStrictEqual([run.status, run.stopReason, run.budget.stopped], ['stopped', 'budget-exceeded', true]);
    assert.strictEqual(run.usage.partial, true);
    assert.ok(texts(d).includes('stopped'), 'the chat says stopped, not "finished (exit 143)"');
    // the orchestrator reads a non-zero code as "the step did not finish"
    assert.ok(typeof end.code === 'number' && end.code !== 0);
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined, STF_TRAP: undefined }); }
});

test('a USD budget stops the agent mid-run once an earlier run taught the cost per token — estimated, and flagged', async () => {
  const d = project({});
  env({ STF_MODEL: 'stub-model-1', STF_GAP_MS: 100 });
  try {
    // 1) a complete run, no budget: Claude reports 0.01 for its tokens — that is the project's price for this model
    env({ STF_STREAM: 1, STF_COST: 0.01 });
    await runToEnd(d, { prompt: 'first', agent: 'claude' });
    assert.ok(budget.rateFor(store.readRuntime(d), 'stub-model-1') > 0);
    // 2) the same agent with a 0.015 ceiling: each message is worth ≈ 0.01, the second crosses it
    setBudgets(d, { perRun: 0.015 });
    env({ STF_STREAM: 8, STF_COST: 0.08 });
    const { end } = await runToEnd(d, { prompt: 'second', agent: 'claude' });
    const run = lastRun(d);
    // Stopped half way, not after the 8 steps — proved by what happened, not by a wall-clock bound (which fails on a loaded machine):
    // the process was killed (a finished run exits with code 0, a killed one has none), only the messages up to the crossing were
    // counted (≈ 0.01 each: two of eight, see the cost bound below), and the usage is flagged partial.
    assert.strictEqual(end.code, null, 'the agent was stopped, it did not finish by itself');
    assert.strictEqual(run.usage.partial, true);
    assert.strictEqual(run.status, 'stopped');
    assert.deepStrictEqual([run.budget.metric, run.budget.estimated, run.budget.scope], ['usd', true, 'run']);
    assert.match(run.budget.message, /≈ \$0\.0\d+ of \$0\.015, estimated from the tokens so far/);
    assert.strictEqual(run.usage.costEstimated, true);
    assert.ok(run.usage.costUsd > 0.015 && run.usage.costUsd < 0.03);
    assert.deepStrictEqual([end.budget.stopped, end.budget.estimated], [true, true]);
    const u = store.readRuntime(d).usage;
    assert.strictEqual(u.byDay[budget.dayKey()].costUsd, 0.01, 'the reported total only holds REPORTED costs');
    assert.ok(u.byDay[budget.dayKey()].estUsd > 0.015, 'the estimate is kept apart');
    assert.strictEqual(u.byModel['stub-model-1'].runs, 1, 'and never skews the unit price');
  } finally { env({ STF_STREAM: undefined, STF_COST: undefined, STF_MODEL: undefined, STF_GAP_MS: undefined }); }
});

test('without an earlier report the USD cap cannot be watched live — said once, checked when the run ends, never blocking a finished run', async () => {
  const d = project({ budgets: { perRun: 0.001 } });
  env({ STF_STREAM: 2, STF_COST: 0.05, STF_GAP_MS: 50, STF_MODEL: 'never-seen-model' });
  try {
    const first = await runToEnd(d, { prompt: 'x', agent: 'claude' });
    const run = lastRun(d);
    assert.strictEqual(run.status, 'done', 'it ran to the end: nothing could stop it');
    assert.deepStrictEqual([run.budget.stopped, run.budget.phase], [false, 'end']);
    assert.strictEqual(first.end.code, 0);
    const warns = texts(d).filter((t) => /No earlier run of never-seen-model reported its cost/.test(t));
    assert.strictEqual(warns.length, 1);
    assert.ok(texts(d).some((t) => /^⚠ budget-exceeded — per-run budget reached \(\$0\.050 of \$0\.0010\) \(the run had already finished\)/.test(t)));
    // …and now the price is known: the next run IS stopped live, and the warning is not repeated
    await runToEnd(d, { prompt: 'again', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'stopped');
    assert.strictEqual(texts(d).filter((t) => /No earlier run of never-seen-model/.test(t)).length, 1);
  } finally { env({ STF_STREAM: undefined, STF_COST: undefined, STF_GAP_MS: undefined, STF_MODEL: undefined }); }
});

test('an agent that reports no usage cannot be metered: said once, the run goes ahead, nothing is pretended', async () => {
  const d = project({ budgets: { perRun: 0.01, perDay: 1 }, stream: false });
  env({ STF_WRITE: 'a.txt' });
  try {
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    await runToEnd(d, { prompt: 'y', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'done');
    assert.strictEqual(texts(d).filter((t) => /Budgets cannot be enforced for claude: it reports no usage/.test(t)).length, 1, 'said once');
    assert.strictEqual(Object.keys(store.readRuntime(d).budget.warned).length, 1);
    const c = (await ops['project.read'](d, {}, { emit: noEmit })).costs;
    assert.match(c.budget.warnings[0], /reports no usage/);
  } finally { env({ STF_WRITE: undefined }); }
});

test('a team server\'s ceilings on a remote run: no room refuses it, the room left caps it, and the scope says "team server"', async () => {
  const d = project({});
  // (the budget travels on the op frame of a remote run; startRun takes it the same way whoever called)
  const refused = startRun(d, { prompt: 'x', agent: 'claude', budget: { remainingUsd: 0 } }, noEmit);
  assert.match(refused.error, /^budget-exceeded: team server budget reached/);
  assert.strictEqual(refused.budgetExceeded.scope, 'server');
  env({ STF_STREAM: 8, STF_GAP_MS: 100 });
  try {
    await runToEnd(d, { prompt: 'x', agent: 'claude', budget: { remainingTokens: 4000 } });
    const run = lastRun(d);
    assert.strictEqual(run.status, 'stopped');
    assert.deepStrictEqual([run.budget.scope, run.budget.metric], ['server', 'tokens']);
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined }); }
});

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-budget-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return BASE;
}
function flowProject(workflow, budgets) {
  const d = tmpDir('stf-budget-flow-');
  fs.cpSync(base(), d, { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode: 'autopilot', agent: 'claude', runners: { claude: `node ${AGENT}` }, runnerOutput: { claude: 'claude-stream-json' }, sandbox: 'off', ...(budgets ? { budgets } : {}) }, null, 2));
  allowRunners(d);
  return d;
}
const approve = () => Promise.resolve({ decision: 'approve' });

test('the orchestrator: a step stopped by a budget BLOCKS the run with the reason; raising the budget and resuming finishes it', async () => {
  const d = flowProject('- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review needs:Develop}\n', { tokens: { perRun: 4000 } });
  env({ STF_STREAM: 6, STF_GAP_MS: 80 });
  try {
    const o = await orch.runOrchestration({ root: d, request: 'build it', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: approve }, noEmit);
    assert.strictEqual(o.status, 'blocked');
    const st = flow.load(d, o.runId);
    assert.strictEqual(st.nodes.develop.state, 'blocked');
    assert.match(st.nodes.develop.reason, /^budget-exceeded: per-run token budget reached/);
    assert.strictEqual(st.nodes.review.state, 'pending');
    assert.ok(flow.runs.log(d, o.runId).some((e) => e.type === 'blocked' && e.code === 'budget-exceeded'));
    assert.match(o.steps.find((s) => s.name === 'Develop').reason, /budget-exceeded/);
    assert.ok(texts(d).some((t) => /Develop failed \(per-run token budget reached/.test(t)));
    // a person raises the ceiling; the run resumes and Develop runs again
    setBudgets(d, { tokens: { perRun: 10 ** 7 } });
    env({ STF_STREAM: 2, STF_GAP_MS: 20 });
    const again = await orch.runOrchestration({ root: d, resume: true, mode: 'autopilot', runStep: orch.defaultRunStep, confirm: approve }, noEmit);
    assert.strictEqual(again.status, 'done');
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined }); }
});

test('a workflow step refused at the start by the day\'s budget blocks the run too (nothing was run)', async () => {
  const d = flowProject('- [x] Develop {cap:implementation skill:implement}\n', { perDay: 1 });
  store.updateRuntime(d, (rt) => { usageLib.addUsage(rt, 'claude', { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 2, model: 'm' }, Date.now()); });
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'blocked');
  assert.match(flow.load(d, o.runId).nodes.develop.reason, /^budget-exceeded: daily budget reached/);
  assert.strictEqual((store.readRuntime(d).agents || []).length, 0, 'no agent run was started');
});
