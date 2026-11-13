'use strict';
// The governance surfaces (D87): the budget card of the Costs tab, the policy and sandbox section of the Info tab, `spectoflow policy`.
require('./helpers/allow-runners');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const { tmpDir } = require('./helpers/tmp');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');

function dictionaries() {
  const src = fs.readFileSync(path.join(PUB, 'i18n.js'), 'utf8');
  const sandbox = { window: {}, self: {}, module: { exports: {} }, document: { addEventListener() {} } };
  vm.createContext(sandbox);
  vm.runInContext(src + '\n;this.__d = (typeof DICT !== "undefined" ? DICT : (typeof I18N !== "undefined" ? I18N : null));', sandbox);
  return sandbox.__d;
}

const KEYS = ['costs.budget.title', 'costs.budget.sub', 'costs.budget.none', 'costs.budget.of', 'costs.budget.today', 'costs.budget.task', 'costs.budget.latestRun', 'costs.budget.last', 'costs.budget.est', 'costs.budget.edit',
  'costs.budget.perRun', 'costs.budget.perDay', 'costs.budget.perTask', 'costs.budget.tokPerRun', 'costs.budget.tokPerDay', 'costs.budget.tokPerTask', 'costs.budget.save', 'costs.budget.saved', 'costs.budget.localOnly',
  'costs.server.title', 'costs.server.line', 'costs.server.manage', 'costs.stopped', 'info.policy.title', 'info.policy.none', 'info.policy.problems', 'info.policy.builtin',
  'info.policy.kind.gate', 'info.policy.kind.require', 'info.policy.kind.signoff', 'info.policy.kind.forbid', 'info.policy.kind.limit', 'info.sandbox.line', 'info.sandbox.on', 'info.sandbox.off'];

test('every governance string exists in all six languages, with the same placeholders as English', () => {
  const d = dictionaries();
  assert.ok(d && d.en, 'the dictionaries were read');
  for (const lang of ['en', 'fr', 'es', 'de', 'pt', 'it']) {
    for (const k of KEYS) {
      assert.ok(typeof d[lang][k] === 'string' && d[lang][k].length > 1, `${lang} ${k}`);
      assert.deepStrictEqual((d[lang][k].match(/\{\w+\}/g) || []).sort(), (d.en[k].match(/\{\w+\}/g) || []).sort(), `${lang} ${k}: same placeholders`);
    }
    assert.doesNotMatch(d[lang]['costs.note'], /never estimated|jamais estimés|nunca estimadas|nie geschätzt|nunca estimados|mai stimat/i, `${lang}: the note no longer claims an estimate never appears`);
  }
});

test('the Costs tab: budget bars, the last stop, what cannot be enforced; the form only on the machine the project runs on; an estimate only ever flagged', () => {
  for (const fn of ['budgetCard', 'budgetBar', 'budgetForm', 'serverBudgetCard', 'policyBox']) assert.match(app, new RegExp(`function ${fn}\\(`), fn);
  assert.match(app, /if\(!REMOTE\)\{ wrap\.append\(el\('div','budget-edit-title'/, 'the form is local only');
  assert.match(app, /costs\.budget\.localOnly/);
  assert.match(app, /document\.activeElement[^;]*closest\('#costsBody \.budget-form'\)\) return;/, 'a refresh never wipes what someone is typing');
  assert.match(app, /const body=\{budgets:\{perRun:out\.usd\.perRun/);
  assert.match(app.slice(app.indexOf('function budgetForm('), app.indexOf('function budgetCard(')), /fetch\(withProject\('\/api\/settings'\)/, 'saved through the one settings op');
  assert.match(app, /\/\^\\\/projects\\\/\[A-Za-z0-9_-\]\+\\\/budgets\$\/\.test\(sb\.url\)/, 'the team budget link is only followed when it has the expected shape');
  assert.ok(!/innerHTML\s*=\s*[^'"]*(msg|message|reason|label)/.test(app.slice(app.indexOf('function budgetLabel('), app.indexOf('function renderCosts('))), 'text only, no innerHTML from data');
  for (const cls of ['.budget-card', '.budget-track', '.budget-fill', '.budget-row.is-over', '.budget-form', '.policy-problems', '.costs-stopped']) assert.ok(css.includes(cls), cls);
});

test('the budget form of the Costs tab renders what the project says and sends one validated settings patch', () => {
  // run the real functions against a tiny fake DOM
  const start = app.indexOf('let budgetDraft=null;'), end = app.indexOf('function serverBudgetCard()');
  const mk = (tag) => { const e = { tag, children: [], cls: '', text: '', dataset: {}, style: {}, listeners: {}, elements: {}, classList: { add() {}, remove() {} } }; e.append = (...c) => { e.children.push(...c); }; e.addEventListener = (n, f) => { e.listeners[n] = f; }; Object.defineProperty(e, 'textContent', { get: () => e.text, set: (v) => { e.text = String(v); } }); return e; };
  const sent = [];
  const sandbox = {
    REMOTE: false, t: (k, v) => k + (v ? JSON.stringify(v) : ''), fmtCost: (v) => `$${v}`, fmtTok: (v) => `${v}`, ocard: (title, content) => ({ title, content }),
    el: (tag, cls, text) => { const e = mk(tag); e.cls = cls || ''; if (text !== undefined && text !== null) e.text = String(text); if (tag === 'form') { const form = e; const oldAppend = e.append; e.append = (...c) => { oldAppend(...c); for (const ch of c) if (ch && ch.children) { /* labels hold inputs */ for (const g of ch.children) if (g && g.name) form.elements[g.name] = g; } }; } return e; },
    withProject: (u) => u, document: {}, fetch: async (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { ok: true, json: async () => ({}) }; },
  };
  vm.createContext(sandbox);
  vm.runInContext(app.slice(start, end), sandbox);
  const card = sandbox.budgetCard({ budget: { hasLimits: true, limits: { usd: { perRun: 0.5, perDay: 5, perTask: null }, tokens: { perRun: null, perDay: 1000, perTask: null } }, bars: [{ id: 'day-usd', metric: 'usd', spent: 6, limit: 5, pct: 100, over: true }], last: { at: null, message: 'per-run budget reached' }, warnings: ['⚠ codex reports tokens'] } });
  assert.strictEqual(card.title, 'costs.budget.title');
  const kids = card.content.children;
  assert.ok(kids.some((k) => /⛔ costs\.budget\.last/.test(k.text) && /per-run budget reached/.test(k.text)), 'the last stop is shown');
  assert.ok(kids.some((k) => k.cls === 'budget-row is-over'), 'an exceeded ceiling is marked');
  assert.ok(kids.some((k) => k.cls === 'budget-warn' && k.text === '⚠ codex reports tokens'));
  const form = kids.find((k) => k.tag === 'form');
  assert.strictEqual(form.elements['usd.perRun'].value, '0.5');
  assert.strictEqual(form.elements['tokens.perDay'].value, '1000');
  assert.strictEqual(form.elements['usd.perTask'].value, '');
  form.elements['usd.perDay'].value = '7,5'; form.elements['tokens.perDay'].value = '';
  return form.listeners.submit({ preventDefault() {} }).then(() => {
    assert.deepStrictEqual(sent[0].body, { budgets: { perRun: 0.5, perDay: 7.5, perTask: null, tokens: { perRun: null, perDay: null, perTask: null } } });
    form.elements['usd.perRun'].value = 'lots';
    return form.listeners.submit({ preventDefault() {} });
  }).then(() => {
    assert.strictEqual(sent.length, 1, 'a value that is not a number is never sent');
    // online: the ceilings are shown, the form is not
    sandbox.REMOTE = true;
    const online = sandbox.budgetCard({ budget: { hasLimits: false, bars: [], warnings: [] } });
    assert.ok(!online.content.children.some((k) => k.tag === 'form'));
    assert.ok(online.content.children.some((k) => k.text === 'costs.budget.none'));
  });
});

test('spectoflow policy: lists the rules and the built-in one; names the line of a rule it cannot read, exit 1', () => {
  const d = tmpDir('stf-polcli-');
  const sf = (...args) => spawnSync('node', [BIN, ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.strictEqual(spawnSync('node', [BIN, 'init', d, '--profile=core', '--agent=claude'], { encoding: 'utf8' }).status, 0);
  const ok = sf('policy');
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /gate\s+on profile=deliver · when target=vps\|platform · “Delivering to a remote environment”/);
  assert.match(ok.stdout, /forbid\s+\.spectoflow\/policy\.md \(built in:/);
  const j = JSON.parse(sf('policy', '--json').stdout);
  assert.deepStrictEqual([j.exists, j.errors, j.rules.map((r) => r.kind)], [true, [], ['gate', 'require', 'signoff', 'forbid']]);
  fs.appendFileSync(path.join(d, '.spectoflow', 'policy.md'), '\n```policy\n- nonsense\n```\n');
  const bad = sf('policy');
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stdout, /! line \d+: unknown rule "nonsense"/);
  assert.match(bad.stdout, /Agent runs are refused until this is fixed/);
  assert.match(sf('policy', '--help').stdout, /fenced .*policy.* block/);
  assert.match(sf('help').stdout, /policy .*the rules the engine enforces/);
});
