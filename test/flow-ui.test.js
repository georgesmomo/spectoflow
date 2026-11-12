'use strict';
// The Workflow tab shows the graph (read-only) and the chat can answer a step's question and resume a stopped run:
// every string the client uses exists in all six languages, and the client talks to routes that exist.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUB = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];

// The dictionary, as the browser builds it.
function dictionaries() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx);
  return ctx.I18N;
}
const dict = dictionaries();
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('every language has the same keys as English (nothing falls back to a raw key)', () => {
  const en = Object.keys(dict.en);
  for (const l of LANGS.slice(1)) {
    const missing = en.filter((k) => !(k in dict[l]));
    assert.deepStrictEqual(missing, [], `${l} lacks: ${missing.slice(0, 8).join(', ')}`);
  }
});

test('the graph and question strings: present in 6 languages, same {placeholders} everywhere, none empty', () => {
  const keys = Object.keys(dict.en).filter((k) => /^(wf\.(badge|state|row|lastRun|noRun|columns|problems|desc\.security)|approval\.(asks|answerPh|stopped)|action\.(sendAnswer|resume)|notify\.answer)/.test(k));
  assert.ok(keys.length >= 38, `found ${keys.length} keys`);
  for (const k of keys) for (const l of LANGS) {
    assert.ok(typeof dict[l][k] === 'string' && dict[l][k].trim(), `${l}.${k} is empty`);
    assert.strictEqual(placeholders(dict[l][k]), placeholders(dict.en[k]), `${l}.${k} has other {placeholders} than English`);
  }
  for (const k of keys) assert.strictEqual((read('i18n.js').match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} defined once per language`);
});

test('every key the client asks for exists: literals, and the states / gates / stopped statuses built from a prefix', () => {
  const app = read('app.js');
  for (const m of app.matchAll(/\bt\('((?:wf|approval)\.[\w.]+)'/g)) if (!m[1].endsWith('.')) assert.ok(m[1] in dict.en, `app.js uses t('${m[1]}') — missing`);
  for (const s of ['pending', 'running', 'done', 'skipped', 'failed', 'blocked', 'awaiting_approval', 'awaiting_answer', 'interrupted', 'paused', 'cancelled']) assert.ok(`wf.state.${s}` in dict.en, `wf.state.${s}`);
  for (const g of ['user', 'policy']) assert.ok(`wf.badge.gate.${g}` in dict.en);
  for (const s of ['failed', 'blocked', 'interrupted', 'paused']) assert.ok(`approval.stopped.${s}` in dict.en);
  for (const k of ['wf.badge.when', 'wf.badge.required', 'wf.badge.check', 'wf.badge.loop', 'notify.answer', 'action.sendAnswer', 'action.resume']) assert.ok(k in dict.en, k);
});

test('the client draws the graph in columns with badges and run states, and exposes the run controls', () => {
  const app = read('app.js'), css = read('styles.css');
  assert.match(app, /function renderWorkflow\(\)/);
  assert.match(app, /el\('div','wf-col'\)/, 'one column per level');
  assert.match(app, /P\.flow/, 'reads the graph layout and the newest run from project.read');
  assert.match(app, /run-'\+rn\.state/, 'a class per run state');
  assert.match(app, /rn\.reason/, 'the skipped reason is on the step (hover)');
  for (const b of ['b-when', 'b-req', 'b-gate', 'b-check', 'b-loop']) assert.ok(app.includes(b), b);
  assert.match(app, /\/api\/orchestrate\/resume/);
  assert.match(app, /approve\('answer',/);
  assert.match(app, /o\.status==='awaiting_answer'/);
  for (const c of ['.wf-col', '.wf-badge', '.wf-state', '.wf-step2.run-done', '.wf-step2.run-blocked', '.approval-answer', '.approval-q']) assert.ok(css.includes(c), c);
  assert.match(css, /@media \(max-width:760px\)\{ \.wf-col \{ display:contents; \} \}/, 'columns dissolve on a phone');
});

test('the routes the client calls exist, and the new one is a POST of orchestrate.resume', () => {
  const { findRoute } = require('../lib/dashboard/routes');
  assert.strictEqual(findRoute('POST', '/api/orchestrate/resume')[2], 'orchestrate.resume');
  assert.strictEqual(findRoute('POST', '/api/orchestrate/approve')[2], 'orchestrate.approve');
  assert.strictEqual(findRoute('GET', '/api/orchestrate/resume'), undefined);
});

test('a step the graph adds gets an icon and a description of its own', () => {
  const icons = require('../lib/dashboard/public/icons.js');
  assert.notStrictEqual(icons.wf('Security review'), icons.wf('Review'), 'security has its own icon');
  assert.strictEqual(icons.wf('Deliver'), icons.wf('Deploy'), 'Deliver reads as a deployment');
  const app = read('app.js');
  assert.match(app, /secur\/\.test\(n\)\) return t\('wf\.desc\.security'\)/);
  assert.match(app, /deploy\|deliver\|ship/);
});
