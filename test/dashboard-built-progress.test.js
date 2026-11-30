'use strict';
// D96a: a finished task waits in to_validate until the person validates it, so the headline progress is the BUILT share
// (done + to_validate), with the validated share visible apart. `done` / `pct` keep their meaning (custom dashboards bind them).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stats } = require('../lib/dashboard/public/stats');
const C = require('../lib/dashboard/public/charts');

const PUB = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const tk = (id, status) => ({ id, title: id, status });
const project = (phases) => ({ plans: [{ file: 'p.md', phases: phases.map((tasks, i) => ({ title: 'Phase ' + (i + 1), tasks })) }] });

test('stats: built counts done + to_validate, pct stays the validated share', () => {
  const s = stats(project([[tk('T-1', 'to_validate'), tk('T-2', 'to_validate'), tk('T-3', 'to_validate'), tk('T-4', 'to_validate'), tk('T-5', 'todo'), tk('T-6', 'todo'), tk('T-7', 'todo'), tk('T-8', 'todo'), tk('T-9', 'in_progress')]]));
  assert.strictEqual(s.total, 9);
  assert.strictEqual(s.done, 0);
  assert.strictEqual(s.pct, 0, 'the validated share is unchanged');
  assert.strictEqual(s.built, 4);
  assert.strictEqual(s.builtPct, 44);
});
test('stats: validated tasks count as built too; no task = 0', () => {
  const s = stats(project([[tk('T-1', 'done'), tk('T-2', 'to_validate'), tk('T-3', 'todo'), tk('T-4', 'blocked')]]));
  assert.deepStrictEqual([s.done, s.pct, s.built, s.builtPct], [1, 25, 2, 50]);
  const e = stats({});
  assert.deepStrictEqual([e.built, e.builtPct, e.pct], [0, 0, 0]);
});
test('stats: per-phase built and builtPct', () => {
  const s = stats(project([[tk('T-1', 'done'), tk('T-2', 'to_validate'), tk('T-3', 'todo')], [tk('T-4', 'to_validate'), tk('T-5', 'to_validate')], []]));
  assert.deepStrictEqual(s.phases.map((p) => [p.done, p.pct, p.built, p.builtPct, p.total]), [[1, 33, 2, 67, 3], [0, 0, 2, 100, 2], [0, 0, 0, 0, 0]]);
});

test('charts.bars: a solid share draws a flat lighter segment behind it; without one nothing changes', () => {
  const two = C.bars([{ label: 'P', value: 60, solid: 20, sub: 'x' }]);
  assert.match(two, /class="bar-wait" style="width:60%"/);
  assert.match(two, /class="bar-fill" style="width:20%/);
  assert.match(two, /data-count="60"/, 'the number is the built share');
  assert.doesNotMatch(C.bars([{ label: 'P', value: 60 }]), /bar-wait/);
  assert.doesNotMatch(C.bars([{ label: 'P', value: 50, solid: 50 }]), /bar-wait/, 'nothing waits, no second segment');
  assert.doesNotMatch(two, /gradient/);
});
test('charts.ring: two arcs when something waits, the label is the built share', () => {
  const two = C.ring(44, { solid: 11, stroke2: 'var(--s-done)', stroke3: 'var(--s-to_validate)' });
  assert.strictEqual((two.match(/<circle/g) || []).length, 3);
  assert.match(two, />44%</);
  assert.match(two, /var\(--s-to_validate\)/);
  assert.strictEqual((C.ring(50).match(/<circle/g) || []).length, 2, 'the plain ring is as before');
  assert.strictEqual((C.ring(40, { solid: 40 }).match(/<circle/g) || []).length, 2);
  assert.strictEqual((C.ring(40, { solid: 0 }).match(/<circle/g) || []).length, 2, 'only the waiting arc');
});

test('the headline reads the built share: meter, ring, phase bars, Info tile', () => {
  const app = read('app.js');
  assert.match(app, /meterFill\.style\.width=\(s\.builtPct/);
  assert.match(app, /globalMeterDone/);
  assert.match(app, /ring\(s\.builtPct,52/);
  assert.match(app, /pct:ph\.builtPct,suffix:'%',solid:ph\.pct/);
  assert.match(app, /t\('info\.builtSub'/);
  assert.match(read('index.html'), /id="globalMeterDone"/);
});

test('the new strings exist in all six languages with the same placeholders', () => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx);
  const dict = ctx.I18N;
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const want = { 'kpi.builtSub': 'built,done,total', 'kpi.globalTitle': 'built,done,n,total', 'info.builtSub': 'done,pct', 'phase.sub': 'built,done,total' };
  for (const lang of ['en', 'fr', 'es', 'de', 'pt', 'it']) for (const [k, p] of Object.entries(want)) {
    assert.ok(dict[lang][k], `${lang} ${k}`);
    assert.strictEqual(ph(dict[lang][k]), p, `${lang} ${k}`);
  }
  assert.match(dict.fr['kpi.globalTitle'], /construit.*validé/);
  assert.match(dict.fr['kpi.builtSub'], /validées par vous/);
});
