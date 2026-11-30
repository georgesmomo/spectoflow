'use strict';
// The Studio's client side (D84), checked without a browser: the strings exist in six languages, the client talks to routes
// that exist, the tab lists agree between server and client, and the tab-defaults logic does what the plan says (run in a
// vm from app.js's own source). The look is verified in a real browser (see the release notes).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const routes = require('../lib/dashboard/routes');
const nav = require('../lib/nav');

const PUB = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];
const app = read('app.js'), html = read('index.html'), css = read('styles.css'), i18nSrc = read('i18n.js');

const dict = (() => { const ctx = {}; vm.createContext(ctx); vm.runInContext(i18nSrc.replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx); return ctx.I18N; })();
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('every string of the Studio exists in six languages, defined once each, with the same {placeholders}', () => {
  const keys = Object.keys(dict.en).filter((k) => /^(ask\.|costs\.|wf\.run\.|wf\.row\.(attempts|cost|asks)|nav\.costs|settings\.navTabs\.(note|reset))/.test(k));
  assert.ok(keys.length >= 50, `found ${keys.length}`);
  for (const k of keys) {
    assert.strictEqual((i18nSrc.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} defined once per language`);
    for (const l of LANGS) {
      assert.ok(typeof dict[l][k] === 'string' && dict[l][k].trim(), `${l}.${k} is empty`);
      assert.strictEqual(placeholders(dict[l][k]), placeholders(dict.en[k]), `${l}.${k} has other {placeholders} than English`);
    }
  }
});

test('every key the client asks for exists (literals), and the client uses the routes the server has', () => {
  for (const m of app.matchAll(/\bt\('((?:ask|costs|wf\.run|wf\.row|nav|settings\.navTabs)\.[\w.]+)'/g)) if (!m[1].endsWith('.')) assert.ok(m[1] in dict.en, `app.js uses t('${m[1]}') — missing`);
  for (const id of ['board', 'chat', 'costs', 'personalize']) assert.ok(`nav.${id === 'personalize' ? 'settings' : id}` in dict.en);
  assert.ok(routes.findRoute('POST', '/api/ask/answer'), 'POST /api/ask/answer is a route');
  assert.strictEqual(routes.findRoute('POST', '/api/ask/answer')[2], 'ask.answer');
  assert.match(app, /\/api\/ask\/answer/);
});

test('the tab lists agree: ops.js, app.js (NATIVE_TABS and ROUTES), the markup, the icon — and Personalize stays', () => {
  const list = (src, name) => { const m = src.match(new RegExp(`${name}\\s*=\\s*\\[([^\\]]*)\\]`)); assert.ok(m, name); return m[1].split(',').map((x) => x.trim().replace(/['"]/g, '')).filter(Boolean); };
  const server = list(fs.readFileSync(path.join(__dirname, '..', 'lib', 'nav.js'), 'utf8'), 'const NATIVE_TABS'); // lib/nav.js owns the list (D91); ops.js reads it from there
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard', 'ops.js'), 'utf8'), /const NATIVE_TABS = nav\.NATIVE_TABS/);
  assert.deepStrictEqual(nav.NATIVE_TABS, server);
  assert.deepStrictEqual(Object.keys(nav.TAB_INFO), server, 'every native tab says what it shows');
  const client = list(app, 'const NATIVE_TABS');
  assert.deepStrictEqual(client, server, 'the same native tabs, in the same order');
  assert.deepStrictEqual([...list(app, 'const ROUTES')].sort(), [...server].sort(), 'every native tab has a route');
  assert.ok(server.includes('costs') && server.length === 16);
  for (const id of server) assert.match(html, new RegExp(`<button class="tab[^"]*" data-tab="${id}"`), `${id} has a tab button`);
  assert.match(html, /data-panel="costs"/);
  assert.match(html, /id="costsBody"/);
  assert.ok(require('../lib/dashboard/public/icons.js').costs, 'a costs icon');
  assert.match(html, /data-icon="costs"/);
  assert.deepStrictEqual(nav.defaults('/nonexistent', { profile: 'core', modules: [] }, server).defaults.map((d) => d.id), server);
});

// ---- the tab defaults, as the client computes them (app.js's own source, run in a vm) ---------------------------------
function clientNav(P) {
  const head = app.slice(app.indexOf('const NATIVE_TABS'), app.indexOf('let boardView'));
  const a = app.indexOf('function currentNavTabs() {');
  const fn = app.slice(a, app.indexOf('\n}\n', a) + 3);
  const ctx = { P };
  vm.createContext(ctx);
  vm.runInContext(head + fn + '\nthis.currentNavTabs = currentNavTabs; this.NATIVE_TABS = NATIVE_TABS;', ctx);
  return { list: JSON.parse(JSON.stringify(ctx.currentNavTabs())), NATIVE: JSON.parse(JSON.stringify(ctx.NATIVE_TABS)) }; // out of the vm: plain arrays
}
const IDS = clientNav({}).NATIVE;
const enabled = (l) => l.filter((e) => e.enabled).map((e) => e.id);
const server = (cfg) => nav.defaults('/nonexistent', cfg, IDS);

test('a project with no saved tab list gets the suggested ones — every tab but the opt-in Notes and Daily meeting (D95a), core project or not', () => {
  const P = { config: {}, nav: server({ profile: 'core', modules: [] }) };
  const { list } = clientNav(P);
  assert.deepStrictEqual(enabled(list), IDS.filter((id) => id !== 'notes' && id !== 'meeting'));
  assert.deepStrictEqual(list.map((e) => e.id), IDS, 'in the standard order');
  const withModules = clientNav({ config: {}, nav: server({ modules: ['governance', 'devops'] }) }).list;
  assert.ok(['attention', 'team', 'info'].every((t) => enabled(withModules).includes(t)));
});

test('a saved tab list is kept exactly — order and choices — and only a tab added since is appended, after its predecessor', () => {
  const old14 = ['board', 'chat', 'requests', 'attention', 'backlog', 'workflow', 'team', 'files', 'notes', 'meeting', 'info', 'docs', 'brain', 'personalize'].map((id) => ({ id, enabled: id !== 'notes' && id !== 'meeting' }));
  const mine = old14.slice(); [mine[0], mine[1]] = [mine[1], mine[0]]; mine.find((e) => e.id === 'docs').enabled = false; mine.find((e) => e.id === 'backlog').enabled = false;
  const { list } = clientNav({ config: { navTabs: mine }, nav: server({ profile: 'core', modules: [] }) });
  assert.deepStrictEqual(list.filter((e) => e.id !== 'costs' && e.id !== 'connections'), mine, 'every entry the user had, as they had it — even with a core profile that would suggest less');
  const at = list.findIndex((e) => e.id === 'costs');
  assert.strictEqual(list[at - 1].id, 'files', 'Costs lands right after Files, not past Personalize');
  assert.strictEqual(list[at].enabled, true, 'a new core tab starts on');
  assert.strictEqual(list.at(-1).id, 'personalize');
  const cn = list.findIndex((e) => e.id === 'connections');
  assert.strictEqual(list[cn - 1].id, 'info', 'Connections (D98c) lands right after Info');
  assert.strictEqual(list[cn].enabled, true);
});

test('Personalize can never be switched off, whatever is saved or suggested', () => {
  const saved = IDS.map((id) => ({ id, enabled: id !== 'personalize' }));
  assert.strictEqual(clientNav({ config: { navTabs: saved } }).list.find((e) => e.id === 'personalize').enabled, true);
  assert.strictEqual(clientNav({ config: {}, nav: { defaults: IDS.map((id) => ({ id, enabled: false })) } }).list.find((e) => e.id === 'personalize').enabled, true);
});

test('a hub that sends no suggestion falls back to the old defaults (everything but Notes and Daily meeting)', () => {
  const { list } = clientNav({ config: {} });
  assert.deepStrictEqual(IDS.filter((id) => !enabled(list).includes(id)), ['notes', 'meeting']);
});

test('the client draws the question card (options, recommended, other, decide), the run bar and the Costs tab', () => {
  for (const fn of ['function currentAsk()', 'function askCard(cur)', 'function wfRunBar(run)', 'function renderCosts()', 'function costTable(', 'function fmtCost(']) assert.ok(app.includes(fn), fn);
  assert.match(app, /type=ask\.multi\?'checkbox':'radio'|inp\.type=ask\.multi\?'checkbox':'radio'/, 'radio for a single choice, checkboxes for several');
  assert.match(app, /setAttribute\('role',ask\.multi\?'group':'radiogroup'\)/, 'announced as a group');
  assert.match(app, /askDraft\.selected=ask\.multi\?pre:pre\.slice\(0,1\)|selected:ask\.multi\?pre:pre\.slice\(0,1\)/, 'the recommended answer is preselected');
  assert.match(app, /decide:true/, 'an answer of "you decide"');
  assert.match(app, /\(!ask\.multi&&other_\)\?\[\]/, 'words typed beside a single choice replace it');
  assert.match(app, /approve\('answer',/, 'the plain-text path of an older run is kept');
  // The widget and the Chat tab both hold a card for the same question: they stay in step, and — found in a real browser —
  // their radios must not share one group (the document-wide group made ticking one card untick the other).
  assert.match(app, /function syncAskCards\(\)/);
  assert.match(app, /inp\.name='ask-'\+ask\.id\+'-'\+qid/, 'one radio group per card');
  assert.match(app, /wf-qmark/); assert.match(app, /wf-why/); assert.match(app, /is-done/); assert.match(app, /is-live/);
  for (const cls of ['.ask-card', '.ask-opt', '.ask-rec', '.wf-runbar', '.wf-qmark', '.costs-table', '.costs-kpis']) assert.ok(css.includes(cls), cls);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.wf-step2\.run-running/, 'the pulse stops for people who asked for less motion');
});

test('Costs never invents a figure: not reported is a word, an agent without usage is not a zero', () => {
  const body = app.slice(app.indexOf('function fmtCost('), app.indexOf('function renderInfo()'));
  assert.match(body, /typeof v!=='number'[^;]*return t\('costs\.notReported'\)/);
  assert.match(body, /tot\.costRuns\?fmtCost\(tot\.costUsd\):t\('costs\.notReported'\)/);
  assert.match(body, /costs\.agentNoUsage/);
  // D87: a run stopped by a budget before it could report is shown with an ESTIMATE — but only as such: flagged (usage.estimated), marked with ≈
  // and a tooltip, never mixed into the totals. Nowhere else does an estimate, or a price list, appear.
  const rest = body.replace(/never estimated/g, '').replace(/r\.usage\.estimated/g, '').replace(/costs\.budget\.est\b/g, '');
  assert.ok(!/estimat|price list|pricing/i.test(rest), 'no estimate anywhere in the tab except the flagged one');
  assert.match(body, /r\.usage&&r\.usage\.estimated&&typeof r\.usage\.costUsd==='number'[^;]*'≈ '\+fmtCost/);
});
