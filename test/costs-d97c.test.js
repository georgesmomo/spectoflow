'use strict';
// D97c — the Costs tab counts every run, reads the terminal sessions, splits the tokens and prices the cache correctly:
// a run killed without its final report is booked (partial / unreported), the sessions in the agents' own transcripts are imported
// once (never twice), and the price ratios are learned from the cost breakdowns the runs reported.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { allowRunners } = require('./helpers/allow-runners');
const { tmpDir } = require('./helpers/tmp');
const pricing = require('../lib/pricing');
const budget = require('../lib/budget');
const usageLib = require('../lib/usage');
const costs = require('../lib/costs');
const agentOutput = require('../lib/agent-output');
const store = require('../lib/store');
const flowRuns = require('../lib/flow/runs');
const flowAttr = require('../lib/flow/attribute');
const terminal = require('../lib/terminal-usage');
const { startRun, stopRuns } = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');

const AGENT = path.resolve(__dirname, 'fixtures', 'write-agent.js').split(path.sep).join('/');
const noEmit = () => {};
const env = (o) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = String(v); } };

// ---- prices: learned ratios, family constants ----------------------------------------------------------------------------------

// The real cost breakdown of claude-fable-5-2 (carnet-prets-5): $8 / $40 / $0.20 / $16 per million → 8e-6 × (in + 5·out + 0.025·cacheRead + 2·cache1hWrite).
const FABLE = (t) => ({ ...t, costUsd: 8e-6 * (t.inputTokens + 5 * t.outputTokens + 0.025 * t.cacheReadTokens + 2 * (t.cacheCreation1hTokens || 0) + 1.25 * ((t.cacheCreationTokens || 0) - (t.cacheCreation1hTokens || 0))) });
const SAMPLES = [
  { inputTokens: 8, outputTokens: 2545, cacheReadTokens: 186499, cacheCreationTokens: 55537, cacheCreation1hTokens: 55537 },
  { inputTokens: 14, outputTokens: 6094, cacheReadTokens: 394441, cacheCreationTokens: 65820, cacheCreation1hTokens: 65820 },
  { inputTokens: 30, outputTokens: 13448, cacheReadTokens: 1317972, cacheCreationTokens: 31715, cacheCreation1hTokens: 31715 },
  { inputTokens: 12, outputTokens: 16982, cacheReadTokens: 928683, cacheCreationTokens: 29823, cacheCreation1hTokens: 19823 },
  { inputTokens: 40, outputTokens: 900, cacheReadTokens: 50000, cacheCreationTokens: 90000, cacheCreation1hTokens: 0 },
].map(FABLE);

test('the real fable cost breakdown prices at 8e-6 per weighted token with a cache read of 0.025× — not 0.1×', () => {
  const r = pricing.familyRatios('claude-fable-5-2');
  assert.strictEqual(r.cacheRead, 0.025);
  assert.strictEqual(pricing.familyRatios('claude-opus-5-5').cacheRead, 0.1, 'another family keeps the published multiplier');
  // the numbers of the real run: $5.6300388 for 9 runs
  const t = { inputTokens: 88, outputTokens: 55313, cacheReadTokens: 4601274, cacheCreationTokens: 156035, cacheCreation1hTokens: 156035 };
  const cost = 5.6300388;
  const rt = { usage: { byModel: { 'claude-fable-5-2': { runs: 9, costRuns: 9, ...t, costUsd: cost } } } };
  assert.ok(Math.abs(budget.rateFor(rt, 'claude-fable-5-2') - 8e-6) < 1e-10, `unit price ${budget.rateFor(rt, 'claude-fable-5-2')}`);
  // …where the old constant would have said $2.5e-5 per token nonsense: 4× off on the biggest part
  const old = cost / (88 + 5 * 55313 + 0.1 * 4601274 + 2 * 156035);
  assert.ok(old < 8e-6 * 0.7, 'the single 0.1× ratio misprices this model by a third');
});

test('ratios are learned from the cost breakdowns reported (least squares kept as a dozen numbers), used only when well determined', () => {
  let fit = null;
  for (const s of SAMPLES.slice(0, 3)) fit = pricing.fitAdd(fit, s);
  assert.strictEqual(pricing.fitSolve(fit), null, 'fewer than four reports: not trusted');
  for (const s of SAMPLES.slice(3)) fit = pricing.fitAdd(fit, s);
  const r = pricing.fitSolve(fit);
  assert.ok(r && r.learned && r.reports === 5);
  assert.ok(Math.abs(r.cacheRead - 0.025) < 1e-6, `cache read ${r.cacheRead}`);
  assert.ok(Math.abs(r.write1h - 2) < 1e-6 && Math.abs(r.write5m - 1.25) < 1e-6);
  // learned wins over the family: a model whose name says nothing is priced from its own reports
  const rt = { usage: { fit: { 'mystery-model': fit } } };
  assert.ok(Math.abs(pricing.ratiosFor(rt, 'mystery-model').cacheRead - 0.025) < 1e-6);
  assert.strictEqual(pricing.ratiosFor(rt, 'other').cacheRead, 0.1);
  // a cost that is not linear in the tokens (a price that changed) is rejected, never half-trusted
  let bad = null;
  SAMPLES.forEach((s, i) => { bad = pricing.fitAdd(bad, { ...s, costUsd: s.costUsd * (i % 2 ? 3 : 1) }); });
  assert.strictEqual(pricing.fitSolve(bad), null);
  // the same report added many times (a session reporting the same totals) is collinear: no fit
  let same = null; for (let i = 0; i < 6; i++) same = pricing.fitAdd(same, SAMPLES[0]);
  assert.strictEqual(pricing.fitSolve(same), null);
  assert.strictEqual(pricing.fitAdd(null, { costUsd: 0 }), null, 'a report with no cost teaches nothing');
});

test('Claude Code result.modelUsage becomes a per-model breakdown; the cache split is never guessed', () => {
  const result = (mu, extra) => JSON.stringify({ type: 'result', total_cost_usd: 1, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 100, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 100 }, ...extra }, modelUsage: mu });
  const one = agentOutput.parseAll('claude-stream-json', result({ 'claude-fable-5-2': { inputTokens: 8, outputTokens: 2545, cacheReadInputTokens: 186499, cacheCreationInputTokens: 55537, costUSD: 1.0277558 } }));
  assert.deepStrictEqual(one.usage.modelBreakdown, [{ model: 'claude-fable-5-2', inputTokens: 8, outputTokens: 2545, cacheReadTokens: 186499, cacheCreationTokens: 55537, cacheCreation1hTokens: 55537, costUsd: 1.0277558 }], 'no 5-minute cache written in the run: every write is 1-hour');
  const split = agentOutput.parseAll('claude-stream-json', result({ m: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: 50, cacheCreationEphemeral1hInputTokens: 20, costUSD: 0.1 } }));
  assert.strictEqual(split.usage.modelBreakdown[0].cacheCreation1hTokens, 20, 'the split the agent gives wins');
  // two models, 5-minute cache written, no split given: left out rather than guessed
  const unknown = agentOutput.parseAll('claude-stream-json', result({ a: { cacheCreationInputTokens: 50, costUSD: 0.1 }, b: { cacheCreationInputTokens: 50, costUSD: 0.1 } }, { cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 60 }, cache_creation_input_tokens: 100 }));
  assert.strictEqual(unknown.usage.modelBreakdown, undefined);
  assert.strictEqual(agentOutput.parseAll('claude-stream-json', result(null)).usage.modelBreakdown, undefined);
});

test('addUsage learns the fit from the breakdowns, remembers the session ids, and counts a partial run without putting it in byModel', () => {
  const rt = {};
  for (const s of SAMPLES) usageLib.addUsage(rt, 'claude', { ...s, durationMs: 1, model: 'claude-fable-5-2', modelBreakdown: [{ model: 'claude-fable-5-2', ...s }] }, '2026-11-30T10:00:00Z');
  assert.strictEqual(rt.usage.fit['claude-fable-5-2'].n, 5);
  assert.ok(Math.abs(pricing.ratiosFor(rt, 'claude-fable-5-2').cacheRead - 0.025) < 1e-6);
  assert.ok(!('modelBreakdown' in JSON.parse(JSON.stringify(rt.usage.byAgent.claude))));
  usageLib.addSession(rt, 's1'); usageLib.addSession(rt, 's1'); usageLib.addSession(rt, 's2');
  assert.deepStrictEqual(rt.usage.sessionIds, ['s1', 's2']);
  const before = rt.usage.byModel['claude-fable-5-2'].runs;
  usageLib.addUsage(rt, 'claude', { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4, costUsd: 0.25, costEstimated: true, partial: true, model: 'claude-fable-5-2' }, '2026-11-30T11:00:00Z');
  assert.strictEqual(rt.usage.byModel['claude-fable-5-2'].runs, before, 'a partial run never skews the price learned per model');
  assert.strictEqual(rt.usage.byAgent.claude.partialRuns, 1);
  assert.strictEqual(rt.usage.byAgent.claude.estUsd, 0.25);
});

// ---- the pipeline: every run is counted ----------------------------------------------------------------------------------------

function project(extra = {}) {
  const d = tmpDir('stf-d97c-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'autopilot', agent: 'claude', runners: { claude: `node ${AGENT}` }, runnerOutput: { claude: 'claude-stream-json' }, sandbox: 'off', ...extra }, null, 2));
  allowRunners(d);
  return d;
}
const runToEnd = (root, o) => new Promise((resolve) => {
  const events = [];
  const r = startRun(root, o, (e) => { events.push(e); if (e.type === 'run-end') resolve({ r, events, end: e }); });
  if (r.error) resolve({ r, events, end: null });
});
const lastRun = (root) => store.readRuntime(root).agents.at(-1);

test('a run that crashes after two messages is booked as a PARTIAL run — in the totals, never "all reported"', async () => {
  const d = project();
  env({ STF_STREAM: 3, STF_GAP_MS: 20, STF_DIE: 3 }); // dies when the 3rd message is out: no final result
  try {
    const { end } = await runToEnd(d, { prompt: 'x', agent: 'claude' });
    assert.strictEqual(end.code, 3);
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined, STF_DIE: undefined }); }
  const run = lastRun(d);
  assert.strictEqual(run.status, 'failed');
  assert.strictEqual(run.usage.partial, true);
  assert.strictEqual(run.usage.inputTokens + run.usage.outputTokens + run.usage.cacheReadTokens + run.usage.cacheCreationTokens, 3 * 3030, 'what its events showed');
  assert.strictEqual(run.usage.costUsd, null, 'no earlier run to price it from: no cost invented');
  const rt = store.readRuntime(d);
  assert.strictEqual(rt.usage.byAgent.claude.runs, 1);
  assert.strictEqual(rt.usage.byAgent.claude.partialRuns, 1);
  assert.strictEqual(rt.usage.unreported, undefined);
  const c = costs.summarize(rt);
  assert.strictEqual(c.total.partialRuns, 1);
  assert.strictEqual(c.total.costRuns, 0, 'nothing reported a cost');
  assert.strictEqual(c.hasData, true);
});

test('the Stop button on an agent that catches SIGTERM (exit 143, no signal) is a STOPPED run with its tokens and an estimated cost, kept apart', async () => {
  const d = project();
  env({ STF_STREAM: 1, STF_COST: 0.01 });
  try { await runToEnd(d, { prompt: 'first', agent: 'claude' }); } finally { env({ STF_STREAM: undefined, STF_COST: undefined }); }
  assert.ok(budget.rateFor(store.readRuntime(d), 'stub-model-1') > 0, 'the first run taught a price');
  env({ STF_STREAM: 2, STF_GAP_MS: 50, STF_HANG: 1, STF_TRAP: 1 });
  let end;
  try {
    end = await new Promise((resolve) => {
      let stopped = false;
      startRun(d, { prompt: 'second', agent: 'claude' }, (e) => {
        if (e.type === 'run-line' && /step 2/.test(e.chunk) && !stopped) { stopped = true; assert.strictEqual(stopRuns(d), 1); }
        if (e.type === 'run-end') resolve(e);
      });
    });
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined, STF_HANG: undefined, STF_TRAP: undefined }); }
  assert.strictEqual(end.code, 143);
  const run = lastRun(d);
  assert.strictEqual(run.status, 'stopped', 'a Stop is a stop, whatever the way the agent left');
  assert.strictEqual(run.usage.partial, true);
  assert.strictEqual(run.usage.costEstimated, true);
  assert.ok(run.usage.costUsd > 0.015 && run.usage.costUsd < 0.025, `2 messages ≈ 0.02, got ${run.usage.costUsd}`);
  const c = costs.summarize(store.readRuntime(d));
  assert.strictEqual(c.total.costUsd, 0.01, 'the reported total holds REPORTED costs only');
  assert.ok(c.total.estUsd > 0.015);
  assert.strictEqual(c.total.partialRuns, 1);
  assert.strictEqual(c.total.runs, 2);
});

test('a run that dies before saying anything is "without figures", counted — and a run that never started is not', async () => {
  const d = project();
  env({ STF_EXIT_NOW: 143 });
  try { await runToEnd(d, { prompt: 'x', agent: 'claude' }); } finally { env({ STF_EXIT_NOW: undefined }); }
  const rt = store.readRuntime(d);
  assert.strictEqual(lastRun(d).status, 'failed');
  assert.deepStrictEqual(rt.usage.unreported, { claude: 1 });
  const c = costs.summarize(rt);
  assert.strictEqual(c.unreported, 1);
  assert.strictEqual(c.hasData, true);
  const nope = project({ runners: { claude: 'definitely-not-a-command-xyz' } });
  allowRunners(nope);
  await runToEnd(nope, { prompt: 'x', agent: 'claude' });
  assert.strictEqual((store.readRuntime(nope).usage || {}).unreported, undefined, 'a command that could not even start consumed nothing');
});

test('the session id is recorded as the run starts, so the terminal import can leave it out while it still runs', async () => {
  const d = project();
  env({ STF_STREAM: 3, STF_GAP_MS: 80 });
  const seen = [];
  try {
    await new Promise((resolve) => startRun(d, { prompt: 'x', agent: 'claude' }, (e) => {
      if (e.type === 'run-line' || e.type === 'message') { const rt = store.readRuntime(d); seen.push((rt.usage && rt.usage.sessionIds) || []); }
      if (e.type === 'run-end') resolve();
    }));
  } finally { env({ STF_STREAM: undefined, STF_GAP_MS: undefined }); }
  assert.ok(seen.some((ids) => ids.includes('sess-stub')), 'known before the run ended');
  assert.deepStrictEqual(store.readRuntime(d).usage.sessionIds, ['sess-stub']);
});

// ---- which workflow step did a chat run serve ----------------------------------------------------------------------------------

function flowRun(d, nodes, extra = {}) {
  const order = nodes.map((n) => n.id);
  const state = { v: 1, runId: 'fattr1', driver: 'agent', status: 'running', createdAt: nodes[0].startedAt, updatedAt: new Date().toISOString(), order, nodes: Object.fromEntries(nodes.map((n) => [n.id, n])), ...extra };
  flowRuns.create(d, state, []);
}
test('an agent-driven chat run is attributed to the steps its flow run was in while it lived — the longest overlap is its step', () => {
  const d = project();
  const t0 = Date.parse('2026-11-30T10:00:00Z'), at = (m) => new Date(t0 + m * 60000).toISOString();
  flowRun(d, [
    { id: 'spec', name: 'Spec', state: 'done', startedAt: at(0), endedAt: at(3) },
    { id: 'plan', name: 'Plan', state: 'done', startedAt: at(3), endedAt: at(4) },
    { id: 'develop', name: 'Develop', state: 'running', startedAt: at(4), endedAt: null },
    { id: 'skipped', name: 'Deliver', state: 'skipped', startedAt: null, endedAt: null },
  ]);
  const r = flowAttr.attribute(d, { from: at(1), to: at(10) });
  assert.strictEqual(r.run, 'fattr1');
  assert.strictEqual(r.step, 'Develop', '6 minutes in Develop against 2 in Spec and 1 in Plan');
  assert.deepStrictEqual(r.steps, ['Develop', 'Spec', 'Plan']);
  assert.deepStrictEqual(flowAttr.current(d), { run: 'fattr1', step: 'Develop' });
  assert.strictEqual(flowAttr.attribute(d, { from: '2026-01-01T00:00:00Z', to: '2026-01-01T01:00:00Z' }), null, 'a run that lived before the flow run is attributed to nothing');
  assert.strictEqual(flowAttr.attribute(d, { from: 'garbage' }), null);
});

test('a chat run inside an agent-driven flow run keeps its step on the record and in byStep — no longer all "outside workflow runs"', async () => {
  const d = project();
  flowRun(d, [{ id: 'develop', name: 'Develop', state: 'running', startedAt: new Date(Date.now() - 1000).toISOString(), endedAt: null }]);
  env({ STF_STREAM: 1, STF_COST: 0.01 });
  try { await runToEnd(d, { prompt: 'build it', agent: 'claude' }); } finally { env({ STF_STREAM: undefined, STF_COST: undefined }); }
  const run = lastRun(d);
  assert.deepStrictEqual([run.flowAt.run, run.flowAt.step], ['fattr1', 'Develop']);
  assert.strictEqual(run.flow, undefined, 'the chat run keeps being a chat run (its session continues)');
  assert.ok(store.readRuntime(d).sessions.chat, 'the chat session is still kept');
  const c = costs.summarize(store.readRuntime(d));
  assert.deepStrictEqual(c.byStep.map((s) => s.key), ['Develop']);
  assert.strictEqual(c.outside.runs, 0);
  assert.strictEqual(c.runs[0].step, 'Develop');
});

// ---- the terminal sessions ----------------------------------------------------------------------------------------------------

const lines = (arr) => arr.map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n';
const msg = (cwd, id, o = {}) => ({ type: 'assistant', cwd, entrypoint: o.entry || 'cli', timestamp: o.ts || '2026-11-23T18:00:00.000Z', isSidechain: !!o.side, uuid: 'u' + Math.random(), message: { id, model: o.model || 'claude-opus-5-5', usage: { input_tokens: o.i || 2, output_tokens: o.o || 10, cache_read_input_tokens: o.cr ?? 1000, cache_creation_input_tokens: o.cw ?? 100, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: o.cw ?? 100 } } } });

function transcripts() {
  const base = tmpDir('stf-term-');
  fs.mkdirSync(path.join(base, 'proj'), { recursive: true });
  const real = fs.realpathSync(path.join(base, 'proj'));
  const claudeDir = path.join(base, 'claude'), codexDir = path.join(base, 'codex');
  const slug = terminal.slugOf(real);
  const put = (rel, text) => { const fp = path.join(base, rel); fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, text); return fp; };
  const P = (...a) => path.join(claudeDir, 'projects', ...a);
  const out = { base, root: real, claudeDir, codexDir, slug, put, P, stateFile: path.join(base, 'state', 'terminal-usage.json') };
  return out;
}

test('slugOf is Claude Code\'s folder rule: every non-alphanumeric character becomes "-"', () => {
  assert.strictEqual(terminal.slugOf('/home/georgesmomo/spectoflow-tests/carnet-prets-5'), '-home-georgesmomo-spectoflow-tests-carnet-prets-5');
  assert.strictEqual(terminal.slugOf('/run/media/u/DATA/projet_tmp/spectoflow/.claude/worktrees/x'), '-run-media-u-DATA-projet-tmp-spectoflow--claude-worktrees-x');
});

test('terminal import: one API message counted once (largest value), worktrees and sub-agents included, other projects and the dashboard\'s own sessions left out', async () => {
  const T = transcripts();
  const own = T.root;
  // a terminal session: message A announced twice (a streamed block carries a partial output count), message B once
  T.put(`claude/projects/${T.slug}/sess-term.jsonl`, lines([
    { type: 'user', cwd: own }, msg(own, 'A', { o: 5 }), msg(own, 'A', { o: 50 }), msg(own, 'B', { i: 3, o: 20, cr: 2000, cw: 300, ts: '2026-11-24T08:00:00.000Z' }),
    msg(own, 'syn', { model: '<synthetic>' }),
  ]));
  // a sub-agent of that session: NOT repeated in the main file
  T.put(`claude/projects/${T.slug}/sess-term/subagents/agent-1.jsonl`, lines([msg(own, 'S1', { side: true, o: 7, cr: 500, cw: 0 })]));
  // a git worktree of the project
  T.put(`claude/projects/${T.slug}--claude-worktrees-x/sess-wt.jsonl`, lines([msg(path.join(own, '.claude', 'worktrees', 'x'), 'W1', { o: 11, model: 'claude-fable-5-2' })]));
  // another project whose folder name begins with this one's slug, and a session spectoflow itself started
  T.put(`claude/projects/${T.slug}-2/sess-other.jsonl`, lines([msg(own + '-2', 'X1', { o: 999999 })]));
  T.put(`claude/projects/${T.slug}/sess-dash.jsonl`, lines([msg(own, 'D1', { entry: 'sdk-cli', o: 40, cr: 4000, cw: 0 }), msg(own, 'D2', { entry: 'cli', o: 8, cr: 80, cw: 0 })]));
  const opts = { claudeDir: T.claudeDir, codexDir: T.codexDir, stateFile: T.stateFile };
  const r = await terminal.refresh(own, opts);
  assert.strictEqual(r.complete, true);
  const runtime = { usage: { sessionIds: ['sess-dash'] }, agents: [] };
  const t = terminal.read(own, { ...opts, runtime });
  const sum = (m) => t.groups.filter((g) => g.model === m).reduce((a, g) => { for (const f of ['n', 'i', 'o', 'cr', 'cw']) a[f] = (a[f] || 0) + g[f]; return a; }, {});
  // opus: A (o 50 — the largest, once), B, the sub-agent's S1, and the human's message in the dashboard session (`cli`), not its sdk-cli ones
  assert.deepStrictEqual(sum('claude-opus-5-5'), { n: 4, i: 2 + 3 + 2 + 2, o: 50 + 20 + 7 + 8, cr: 1000 + 2000 + 500 + 80, cw: 100 + 300 + 0 + 0 });
  assert.deepStrictEqual(sum('claude-fable-5-2'), { n: 1, i: 2, o: 11, cr: 1000, cw: 100 });
  assert.strictEqual(t.groups.some((g) => g.o >= 999999), false, 'the other project\'s tokens are not ours');
  assert.deepStrictEqual(t.excluded, { sessions: 1, n: 1, tokens: 2 + 40 + 4000 + 0 });
  assert.deepStrictEqual(t.sources.map((s) => [s.agent, s.sessions]), [['claude', 3]]);
  assert.ok(t.groups.some((g) => g.day === '2026-11-24'), 'the day comes from the message');
  // without the runtime saying so, the same session is counted as the terminal usage it looks like
  const all = terminal.read(own, { ...opts, runtime: {} });
  assert.strictEqual(all.excluded.sessions, 0);
  assert.ok(all.groups.reduce((n, g) => n + g.o, 0) > t.groups.reduce((n, g) => n + g.o, 0));
  // nothing leaves but totals: no path, no session id
  const wire = JSON.stringify(costs.summarize(runtime, { terminal: t }).terminal);
  assert.ok(!wire.includes('sess-') && !wire.includes(T.base) && !wire.includes('jsonl'), wire.slice(0, 300));
});

test('terminal import is incremental: a growing file is read from where it was left, a half-written last line waits, a message continued later is not counted twice', async () => {
  const T = transcripts();
  const own = T.root;
  const fp = T.put(`claude/projects/${T.slug}/sess-grow.jsonl`, lines([msg(own, 'A', { o: 5 })]));
  const opts = { claudeDir: T.claudeDir, codexDir: T.codexDir, stateFile: T.stateFile };
  await terminal.refresh(own, opts);
  const tot = () => terminal.read(own, { ...opts, runtime: {} }).groups.reduce((a, g) => ({ n: a.n + g.n, o: a.o + g.o }), { n: 0, o: 0 });
  assert.deepStrictEqual(tot(), { n: 1, o: 5 });
  const state1 = JSON.parse(fs.readFileSync(T.stateFile, 'utf8'));
  const off1 = Object.values(state1.files)[0].offset;
  assert.strictEqual(off1, fs.statSync(fp).size);
  // more of message A (its output grew), a new message B, and a line still being written
  const half = JSON.stringify(msg(own, 'C', { o: 100 }));
  fs.appendFileSync(fp, lines([msg(own, 'A', { o: 50 }), msg(own, 'B', { o: 20 })]) + half.slice(0, 40));
  await terminal.refresh(own, opts);
  assert.deepStrictEqual(tot(), { n: 2, o: 70 }, 'A once at its largest (50), B; the unfinished line C is not read');
  fs.appendFileSync(fp, half.slice(40) + '\n');
  await terminal.refresh(own, opts);
  assert.deepStrictEqual(tot(), { n: 3, o: 170 });
  const before = fs.readFileSync(T.stateFile, 'utf8');
  const r = await terminal.refresh(own, opts);
  assert.strictEqual(r.bytes, 0, 'nothing new: nothing read');
  assert.strictEqual(JSON.parse(fs.readFileSync(T.stateFile, 'utf8')).files[fp].offset, JSON.parse(before).files[fp].offset);
  // a file that was rewritten shorter is read again from the top
  fs.writeFileSync(fp, lines([msg(own, 'Z', { o: 3 })]));
  await terminal.refresh(own, opts);
  assert.deepStrictEqual(tot(), { n: 1, o: 3 });
  // a deleted transcript's usage goes with it
  fs.rmSync(fp);
  await terminal.refresh(own, opts);
  assert.deepStrictEqual(tot(), { n: 0, o: 0 });
});

test('terminal import is bounded: a pass over its time cap says it is not complete and the next one goes on', async () => {
  const T = transcripts();
  const own = T.root;
  T.put(`claude/projects/${T.slug}/a.jsonl`, lines([msg(own, 'A', { o: 5 })]));
  T.put(`claude/projects/${T.slug}/b.jsonl`, lines([msg(own, 'B', { o: 6 })]));
  const opts = { claudeDir: T.claudeDir, codexDir: T.codexDir, stateFile: T.stateFile };
  const first = await terminal.refresh(own, { ...opts, budgetMs: -1 });
  assert.strictEqual(first.complete, false);
  assert.strictEqual(terminal.read(own, opts).complete, false);
  assert.strictEqual(terminal.wantsRefresh(own, opts), true, 'an unfinished import wants another pass');
  const second = await terminal.refresh(own, opts);
  assert.strictEqual(second.complete, true);
  assert.strictEqual(terminal.read(own, opts).groups.reduce((n, g) => n + g.o, 0), 11);
  assert.strictEqual(terminal.wantsRefresh(own, opts), false, 'fresh and complete');
  const bytes = await terminal.refresh(own, { ...opts, maxBytes: 1 });
  assert.strictEqual(bytes.complete, true, 'nothing left to read, so the cap is not hit');
});

test('Codex rollouts of this project: the growth of the session total, the model of the turn, duplicates ignored, other folders left out', async () => {
  const T = transcripts();
  const own = T.root;
  const tc = (ts, tot) => ({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: tot.in, cached_input_tokens: tot.c, cache_write_input_tokens: 0, output_tokens: tot.out, total_tokens: tot.in + tot.out } } } });
  T.put('codex/sessions/2026/11/30/rollout-2026-11-30T10-00-00-aaa.jsonl', lines([
    { timestamp: '2026-11-30T10:00:00Z', type: 'session_meta', payload: { id: 'cx-mine', cwd: own, source: 'cli' } },
    { timestamp: '2026-11-30T10:00:01Z', type: 'turn_context', payload: { model: 'gpt-5.5' } },
    { timestamp: '2026-11-30T10:00:02Z', type: 'event_msg', payload: { type: 'token_count', info: null } },
    tc('2026-11-30T10:00:03Z', { in: 1000, c: 800, out: 50 }),
    tc('2026-11-30T10:00:03Z', { in: 1000, c: 800, out: 50 }),
    tc('2026-11-30T10:05:00Z', { in: 1500, c: 1200, out: 80 }),
  ]));
  T.put('codex/sessions/2026/11/30/rollout-2026-11-30T11-00-00-bbb.jsonl', lines([
    { timestamp: '2026-11-30T11:00:00Z', type: 'session_meta', payload: { id: 'cx-other', cwd: '/somewhere/else', source: 'cli' } },
    tc('2026-11-30T11:00:03Z', { in: 99999, c: 0, out: 99999 }),
  ]));
  const opts = { claudeDir: T.claudeDir, codexDir: T.codexDir, stateFile: T.stateFile };
  await terminal.refresh(own, opts);
  const t = terminal.read(own, { ...opts, runtime: {} });
  assert.strictEqual(t.groups.length, 1);
  assert.deepStrictEqual({ ...t.groups[0] }, { agent: 'codex', day: '2026-11-30', model: 'gpt-5.5', entry: 'cli', n: 2, i: 300, o: 80, cr: 1200, cw: 0, cw1: 0 });
  // a session the dashboard ran through `codex exec` is theirs, not "terminal"
  const ex = terminal.read(own, { ...opts, runtime: { usage: { sessionIds: ['cx-mine'] } } });
  assert.strictEqual(ex.groups.length, 0);
  assert.strictEqual(ex.excluded.sessions, 1);
  // Codex reports no cost, and nothing prices a model the dashboard never priced
  const c = costs.summarize({}, { terminal: t });
  assert.strictEqual(c.terminal.total.estUsd, null);
  assert.strictEqual(c.terminal.total.costComplete, false);
});

test('terminal usage is priced only with what the dashboard\'s own runs of that model reported — with the learned ratios — and the grand total says what it includes', () => {
  const rt = {};
  for (const s of SAMPLES) usageLib.addUsage(rt, 'claude', { ...s, durationMs: 1, model: 'claude-fable-5-2', modelBreakdown: [{ model: 'claude-fable-5-2', ...s }] }, '2026-11-30T10:00:00Z');
  const groups = [
    { agent: 'claude', day: '2026-11-23', model: 'claude-fable-5-2', entry: 'cli', n: 10, i: 100, o: 1000, cr: 1000000, cw: 50000, cw1: 50000 },
    { agent: 'claude', day: '2026-11-23', model: 'claude-opus-5-5', entry: 'cli', n: 5, i: 10, o: 100, cr: 100000, cw: 1000, cw1: 1000 },
  ];
  const c = costs.summarize(rt, { terminal: { updatedAt: '2026-11-30T12:00:00Z', complete: true, stale: false, sources: [{ agent: 'claude', files: 2, sessions: 2 }], groups, excluded: { sessions: 0, n: 0, tokens: 0 } } });
  const fable = c.terminal.byModel.find((m) => m.key === 'claude-fable-5-2');
  const expected = 8e-6 * (100 + 5 * 1000 + 0.025 * 1000000 + 2 * 50000);
  assert.ok(Math.abs(fable.estUsd - expected) < 1e-6, `${fable.estUsd} vs ${expected}`);
  assert.strictEqual(c.terminal.byModel.find((m) => m.key === 'claude-opus-5-5').estUsd, null, 'a model nothing priced is "not reported", not guessed');
  assert.strictEqual(c.terminal.total.costComplete, false);
  assert.strictEqual(c.terminal.total.estUsd, fable.estUsd, 'the total is what could be priced');
  // the grand total
  assert.deepStrictEqual(c.grand.includes, ['dashboard', 'terminal']);
  assert.strictEqual(c.grand.tokens, c.total.tokens + c.terminal.total.tokens);
  assert.strictEqual(c.grand.costComplete, false);
  assert.strictEqual(c.grand.costUsd, c.total.costUsd);
  assert.ok(Math.abs(c.grand.estUsd - fable.estUsd) < 1e-9);
  // tokens split four ways, "new" leaves the cache re-reads out
  assert.strictEqual(c.total.newTokens, c.total.inputTokens + c.total.outputTokens + c.total.cacheCreationTokens);
  assert.ok(c.total.newTokens < c.total.tokens / 5);
  // backward compatible: every key of before is still here, and without the import the grand total includes the dashboard only
  const plain = costs.summarize(rt);
  for (const k of ['total', 'byDay', 'byAgent', 'byModel', 'byStep', 'outside', 'runs', 'unreported', 'hasData', 'budget']) assert.ok(k in plain, k);
  assert.strictEqual(plain.terminal, null);
  assert.deepStrictEqual(plain.grand.includes, ['dashboard']);
  assert.deepStrictEqual(costs.summarize({}, { terminal: { pending: true } }).terminal, { available: false, pending: true, total: null, byModel: [], byDay: [], byAgent: [], sources: [], excluded: null });
});

test('project.read carries the terminal aggregate (online too), never a path or a session id, and a remote caller never starts a pass', async () => {
  const T = transcripts();
  const own = T.root;
  T.put(`claude/projects/${T.slug}/sess-secret-id.jsonl`, lines([msg(own, 'A', { o: 5 })]));
  const d = own;
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'autopilot', agent: 'claude' }));
  const saved = { a: process.env.CLAUDE_CONFIG_DIR, b: process.env.SPECTOFLOW_TERMINAL_USAGE_STATE, c: process.env.CODEX_HOME };
  env({ CLAUDE_CONFIG_DIR: T.claudeDir, SPECTOFLOW_TERMINAL_USAGE_STATE: T.stateFile, CODEX_HOME: T.codexDir });
  try {
    const events = [];
    const remote = await ops['project.read'](d, {}, { emit: (e) => events.push(e), remote: true });
    assert.strictEqual(remote.costs.terminal, null, 'a remote caller starts nothing and, with nothing read yet, gets nothing');
    assert.strictEqual(fs.existsSync(T.stateFile), false);
    const first = await ops['project.read'](d, {}, { emit: (e) => events.push(e) });
    assert.deepStrictEqual(first.costs.terminal && first.costs.terminal.pending, true, 'the first read says "reading…" and starts the pass in the background');
    for (let i = 0; i < 100 && !fs.existsSync(T.stateFile); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(events.some((e) => e.type === 'change'), 'the page is told when the pass found something');
    const online = await ops['project.read'](d, {}, { emit: noEmit, remote: true });
    assert.strictEqual(online.costs.terminal.available, true);
    assert.strictEqual(online.costs.terminal.total.outputTokens, 5);
    const wire = JSON.stringify(online.costs);
    assert.ok(!wire.includes('sess-secret-id') && !wire.includes(T.base), 'no session id and no path in what is relayed');
    await assert.rejects(ops['costs.refresh'](d, {}, { emit: noEmit, remote: true }), /Unknown operation/);
    assert.strictEqual((await ops['costs.refresh'](d, {}, { emit: noEmit })).ok, true);
  } finally { env({ CLAUDE_CONFIG_DIR: saved.a, SPECTOFLOW_TERMINAL_USAGE_STATE: saved.b, CODEX_HOME: saved.c }); }
});
