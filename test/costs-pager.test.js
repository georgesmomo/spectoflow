'use strict';
// D99b — the Costs tab's run history is read a page at a time: the first page rides on project.read, `costs.runs` serves the others.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp');
process.env.SPECTOFLOW_HOME = tmpDir('stf-cp-home-');
const costs = require('../lib/costs');
const stats = require('../lib/dashboard/public/stats');
const { ROUTES } = require('../lib/dashboard/routes');

const rt = (n) => ({ agents: Array.from({ length: n }, (_, i) => ({ id: 'r' + String(i).padStart(3, '0'), tool: 'claude', startedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01 } })) });

test('project.read side: summarize carries the newest page and the total, not the whole history', () => {
  const c = costs.summarize(rt(87));
  assert.strictEqual(c.runs.length, costs.RUNS_PAGE);
  assert.strictEqual(c.runsTotal, 87);
  assert.strictEqual(c.runsPage, costs.RUNS_PAGE);
  assert.strictEqual(c.runs[0].id, 'r086', 'newest first');
  assert.strictEqual(c.runs[19].id, 'r067');
  assert.strictEqual(costs.summarize(rt(5)).runs.length, 5);
  assert.strictEqual(costs.summarize({}).runsTotal, 0);
});

test('runsPage walks the history newest first, in pages, to the very first run', () => {
  const r = rt(87);
  const seen = [];
  let offset = 0, pages = 0;
  for (;;) {
    const p = costs.runsPage(r, { offset, limit: 20 });
    pages++; seen.push(...p.runs.map((x) => x.id));
    assert.strictEqual(p.total, 87); assert.strictEqual(p.offset, offset);
    if (!p.hasMore) break;
    offset += p.runs.length;
  }
  assert.strictEqual(pages, 5);
  assert.strictEqual(seen.length, 87);
  assert.deepStrictEqual(seen, r.agents.map((a) => a.id).reverse(), 'no run twice, none missing, newest first');
  const last = costs.runsPage(r, { offset: 80, limit: 20 });
  assert.deepStrictEqual(last.runs.map((x) => x.id), ['r006', 'r005', 'r004', 'r003', 'r002', 'r001', 'r000'].slice(0, 7));
  assert.strictEqual(last.hasMore, false);
});

test('runsPage is hostile-input safe: bad offsets and limits are clamped, garbage runtimes give an empty page', () => {
  const r = rt(30);
  assert.strictEqual(costs.runsPage(r, { offset: -5, limit: 10 }).runs[0].id, 'r029');
  assert.strictEqual(costs.runsPage(r, { offset: 'x', limit: 'y' }).runs.length, 20, 'defaults');
  assert.strictEqual(costs.runsPage(r, { offset: 9999, limit: 10 }).runs.length, 0);
  assert.strictEqual(costs.runsPage(r, { offset: 0, limit: 100000 }).runs.length, 30, 'the page size is capped, the history is short');
  assert.ok(costs.runsPage(rt(120), { limit: 100000 }).runs.length <= 50, 'at most 50 a page');
  assert.deepStrictEqual(costs.runsPage(null).runs, []);
  assert.deepStrictEqual(costs.runsPage({ agents: 'junk' }).runs, []);
  assert.strictEqual(costs.runsPage({ agents: [null, 3, { id: 'ok' }] }).runs.length, 1);
});

test('pageWindow: the numbers a pager shows ("21–40 of 87"), clamped', () => {
  assert.deepStrictEqual(stats.pageWindow(87, 2, 20), { page: 2, pages: 5, size: 20, offset: 20, from: 21, to: 40, total: 87 });
  assert.deepStrictEqual(stats.pageWindow(87, 5, 20), { page: 5, pages: 5, size: 20, offset: 80, from: 81, to: 87, total: 87 });
  assert.strictEqual(stats.pageWindow(87, 99, 20).page, 5, 'past the end: the last page');
  assert.strictEqual(stats.pageWindow(87, -3, 20).page, 1);
  assert.deepStrictEqual(stats.pageWindow(0, 1, 20), { page: 1, pages: 1, size: 20, offset: 0, from: 0, to: 0, total: 0 });
  assert.strictEqual(stats.pageWindow(20, 1, 20).pages, 1);
  assert.strictEqual(stats.pageWindow(21, 1, 20).pages, 2);
});

test('costs.runs is a read-only route, relayed with project.read, and answers from the machine', async () => {
  const route = ROUTES.find((r) => r[2] === 'costs.runs');
  assert.ok(route && route[0] === 'GET' && route[1] === '/api/costs/runs');
  assert.deepStrictEqual(route[3](new URL('http://x/api/costs/runs?offset=40&limit=20')), { offset: 40, limit: 20 });
  assert.deepStrictEqual(route[3](new URL('http://x/api/costs/runs')), { offset: 0, limit: undefined });
  const relay = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'relay.js'), 'utf8');
  assert.match(relay, /'costs\.runs': 'project\.read'/);

  const store = require('../lib/store');
  const { ops } = require('../lib/dashboard/ops');
  const root = tmpDir('stf-costs-pager-');
  fs.mkdirSync(path.join(root, '.spectoflow'), { recursive: true });
  store.updateRuntime(root, (x) => { x.agents = rt(45).agents; });
  const page = await ops['costs.runs'](root, { offset: 20, limit: 20 }, { remote: true });
  assert.strictEqual(page.total, 45); assert.strictEqual(page.runs.length, 20); assert.strictEqual(page.runs[0].id, 'r024'); assert.strictEqual(page.hasMore, true);
  const read = await ops['project.read'](root, {}, { remote: true, emit() {} });
  assert.strictEqual(read.costs.runs.length, 20); assert.strictEqual(read.costs.runsTotal, 45);
});

test('the Costs tab pages the history: a pager under the table, the others fetched, no stale page number in a kept button', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard', 'public', 'app.js'), 'utf8');
  assert.match(app, /function costsPager\(c\)/);
  assert.match(app, /\/api\/costs\/runs\?offset=/);
  assert.match(app, /SpectoStats\.pageWindow\(/);
  assert.match(app, /prev\.addEventListener\('click',\(\)=>costsGo\(costsPage-1\)\)/, 'the click reads the current page: dom-patch keeps an identical button and its old handler');
  assert.match(app, /next\.addEventListener\('click',\(\)=>costsGo\(costsPage\+1\)\)/);
  assert.match(app, /costsRunsShown\(c\)/);
});
