'use strict';
// The Costs tab's arithmetic (lib/costs.js) and the tabs a project starts with (lib/nav.js), as project.read sends them.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const costs = require('../lib/costs');
const nav = require('../lib/nav');
const usage = require('../lib/usage');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const U = (o = {}) => ({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 1000, cacheCreationTokens: 200, costUsd: 0.5, durationMs: 1000, model: 'm-big', ...o });

// ---- costs -------------------------------------------------------------------------------------------------------------

test('costs: totals, per day / agent / model / step, and what no step accounts for', () => {
  const rt = { agents: [] };
  usage.addUsage(rt, 'claude', U(), '2026-11-12T10:00:00Z', { step: 'Develop' });
  usage.addUsage(rt, 'claude', U({ costUsd: 0.25, model: 'm-small' }), '2026-11-12T11:00:00Z', { step: 'Develop' });
  usage.addUsage(rt, 'claude', U({ costUsd: 1 }), '2026-11-13T09:00:00Z', { step: 'Review' });
  usage.addUsage(rt, 'claude', U({ costUsd: 2 }), '2026-11-13T09:30:00Z'); // a chat message: no step
  usage.addUsage(rt, 'codex', U({ costUsd: null, model: null }), '2026-11-13T10:00:00Z', { step: 'Develop' });
  usage.addUnreported(rt, 'opencode'); usage.addUnreported(rt, 'opencode');
  const c = costs.summarize(rt);
  assert.strictEqual(c.total.runs, 5);
  assert.strictEqual(c.total.costRuns, 4, 'one run reported no cost');
  assert.ok(Math.abs(c.total.costUsd - 3.75) < 1e-9);
  assert.strictEqual(c.total.tokens, 5 * 1350, 'every token that went through, cache included');
  assert.deepStrictEqual(c.byDay.map((d) => [d.key, d.runs]), [['2026-11-12', 2], ['2026-11-13', 3]]);
  assert.deepStrictEqual(c.byAgent.map((a) => [a.key, a.runs, a.unreportedRuns]), [['claude', 4, 0], ['codex', 1, 0], ['opencode', 0, 2]]);
  assert.strictEqual(c.byAgent.find((a) => a.key === 'codex').costRuns, 0, 'tokens, but no cost to show');
  assert.deepStrictEqual(c.byModel.map((m) => [m.key, m.runs]), [['m-big', 3], ['m-small', 1]], 'a run with no model is in no model row');
  assert.deepStrictEqual(c.byStep.map((s) => s.key), ['Review', 'Develop'], 'the costliest step first');
  assert.strictEqual(c.outside.runs, 1, 'the chat message');
  assert.ok(Math.abs(c.outside.costUsd - 2) < 1e-9);
  assert.strictEqual(c.unreported, 2);
  assert.strictEqual(c.hasData, true);
});

test('costs: nothing reported is nothing shown — no invented zero, no estimate', () => {
  const none = costs.summarize({ agents: [] });
  assert.strictEqual(none.hasData, false); assert.strictEqual(none.total.runs, 0); assert.deepStrictEqual(none.runs, []);
  assert.strictEqual(costs.summarize(null).hasData, false);
  assert.strictEqual(costs.summarize({ usage: 'garbage', agents: 'garbage' }).hasData, false);
  const plain = { agents: [], usage: { unreported: { gemini: 3 } } };
  const c = costs.summarize(plain);
  assert.strictEqual(c.hasData, true, 'runs that gave no figures are still runs');
  assert.deepStrictEqual(c.byAgent.map((a) => [a.key, a.runs, a.unreportedRuns]), [['gemini', 0, 3]]);
  assert.strictEqual(c.total.costUsd, 0);
});

test('costs: the run list — newest first, the step, the model, "no usage" as null, a bounded length', () => {
  const agents = Array.from({ length: 60 }, (_, i) => ({
    id: 'r' + i, tool: i % 2 ? 'claude' : 'gemini', status: 'done', startedAt: `2026-11-12T10:${String(i).padStart(2, '0')}:00Z`, endedAt: `2026-11-12T10:${String(i).padStart(2, '0')}:30Z`,
    ...(i % 2 ? { usage: U({ model: 'm-big' }), model: 'm-big', flow: { runId: 'f', nodeId: 'dev', step: 'Develop' }, resumed: i === 59 } : {}),
  }));
  const c = costs.summarize({ agents });
  assert.strictEqual(c.runs.length, 20, 'project.read carries the first page of the history (D99b)'); assert.strictEqual(c.runsTotal, 60, 'and says how many runs there are');
  assert.strictEqual(c.runs[0].id, 'r59');
  assert.strictEqual(c.runs[0].step, 'Develop'); assert.strictEqual(c.runs[0].resumed, true); assert.strictEqual(c.runs[0].model, 'm-big');
  assert.strictEqual(c.runs[0].usage.costUsd, 0.5);
  assert.strictEqual(c.runs[1].usage, null, 'a plain-text agent reported nothing'); assert.strictEqual(c.runs[1].model, null);
  assert.strictEqual(c.runs[1].durationMs, 30000, 'its duration is still known from the clock');
});

test('usage keeps its tables bounded: models and steps never grow past the cap, the busiest survive', () => {
  const rt = {};
  for (let i = 0; i < usage.MAX_KEYS + 15; i++) usage.addUsage(rt, 'claude', U({ model: 'model-' + i }), '2026-11-12T10:00:00Z', { step: 'step-' + i });
  for (let k = 0; k < 5; k++) usage.addUsage(rt, 'claude', U({ model: 'model-0' }), '2026-11-12T10:00:00Z', { step: 'step-0' });
  usage.addUsage(rt, 'claude', U({ model: 'model-new' }), '2026-11-12T10:00:00Z', { step: 'step-new' });
  assert.ok(Object.keys(rt.usage.byModel).length <= usage.MAX_KEYS && Object.keys(rt.usage.byStep).length <= usage.MAX_KEYS);
  assert.ok(rt.usage.byModel['model-0'] && rt.usage.byModel['model-new'], 'the busiest and the newest stay');
});

test('project.read carries costs and the suggested tabs', async () => {
  const d = tmpDir('stf-costnav-');
  assert.strictEqual(spawnSync('node', [BIN, 'init', d, '--agent=claude'], { encoding: 'utf8' }).status, 0);
  const p = await ops['project.read'](d);
  assert.strictEqual(p.costs.hasData, false);
  assert.ok(Array.isArray(p.nav.defaults) && p.nav.defaults.length === 16);
  assert.ok(!('navTabs' in p.config), 'a fresh project saves no tab list');
});

// ---- nav ---------------------------------------------------------------------------------------------------------------

const IDS = ['board', 'chat', 'requests', 'attention', 'backlog', 'workflow', 'team', 'files', 'costs', 'notes', 'meeting', 'info', 'connections', 'docs', 'brain', 'personalize'];
const on = (r) => r.defaults.filter((d) => d.enabled).map((d) => d.id);
const empty = tmpDir('stf-nav-');

const EVERY_BUT_OPT_IN = IDS.filter((id) => id !== 'notes' && id !== 'meeting');

test('nav (D95a): every tab is on by default except the opt-in Notes and Daily meeting — whatever is installed', () => {
  for (const cfg of [{ profile: 'core', modules: [] }, { profile: 'standard' }, { profile: 'full' }, { modules: ['security'] }, { mode: 'semi' }]) {
    const r = nav.defaults(empty, cfg, IDS);
    assert.deepStrictEqual(on(r), EVERY_BUT_OPT_IN, JSON.stringify(cfg));
    assert.deepStrictEqual(r.defaults.map((d) => d.id), IDS, 'one entry per tab, in order');
  }
  const core = nav.defaults(empty, { profile: 'core', modules: [] }, IDS);
  assert.strictEqual(core.legacy, false);
  assert.ok(core.defaults.find((d) => d.id === 'personalize').enabled, 'never locked out');
  for (const id of ['team', 'backlog', 'requests', 'info', 'docs', 'brain', 'attention']) assert.strictEqual(core.defaults.find((d) => d.id === id).enabled, true, id + ' is back');
  assert.strictEqual(core.defaults.find((d) => d.id === 'notes').why, 'opt-in');
});

test('nav: a project from before profiles gets the same list and says it is legacy', () => {
  const r = nav.defaults(empty, { mode: 'semi' }, IDS);
  assert.strictEqual(r.legacy, true);
  assert.deepStrictEqual(IDS.filter((id) => !on(r).includes(id)), ['notes', 'meeting']);
});

test('nav: a saved config.json navTabs is still respected over the defaults', () => {
  const cur = nav.current(empty, { profile: 'core', modules: [], navTabs: [{ id: 'board', enabled: true }, { id: 'backlog', enabled: false }] });
  assert.strictEqual(cur.find((t) => t.id === 'backlog').enabled, false, 'the owner turned it off');
  assert.strictEqual(cur.find((t) => t.id === 'team').enabled, true, 'a tab added since comes in at its default');
  assert.strictEqual(cur.find((t) => t.id === 'notes').enabled, false);
});

