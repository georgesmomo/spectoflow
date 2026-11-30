'use strict';
// The repository / CI / secret blocks, client side (D100a): every string in six languages, the markup and hooks, and the secret form's promises —
// the value is cleared from its field before the request leaves, is kept in no state, and the form is built once.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const html = read('index.html'), app = read('app.js'), ui = read('repo-ui.js'), css = read('cmd-ui.css');
const code = ui.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];

function load(extra = {}) {
  const ctx = { console, document: { addEventListener() {} }, ...extra };
  vm.createContext(ctx);
  vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N; this.t = t;', ctx);
  vm.runInContext(read('cmd-ui.js').replace(/^'use strict';/, ''), ctx);
  vm.runInContext(ui.replace(/^'use strict';/, '') + '\n;this.REPO_I18N = REPO_I18N; this.REPO = REPO; this.SECRET = SECRET; this.repoBuildOnce = repoBuildOnce; this.secretSubmit = secretSubmit; this.secretSync = secretSync;', ctx);
  return ctx;
}

test('the script merges its strings into all six languages: same keys, same {placeholders}, none left in English by mistake', () => {
  const ctx = load();
  assert.deepStrictEqual(Object.keys(ctx.REPO_I18N), LANGS);
  const keys = Object.keys(ctx.REPO_I18N.en);
  assert.ok(keys.length > 70);
  for (const l of LANGS) {
    assert.deepStrictEqual(Object.keys(ctx.REPO_I18N[l]).sort(), [...keys].sort(), `${l}: the same keys as English`);
    for (const k of keys) {
      assert.strictEqual(typeof ctx.I18N[l][k], 'string', `${l}.${k} reached the dictionary`);
      assert.ok(ctx.I18N[l][k].trim().length > 0, `${l}.${k} is empty`);
      assert.strictEqual(placeholders(ctx.I18N[l][k]), placeholders(ctx.I18N.en[k]), `${l}.${k} placeholders`);
    }
  }
  // a string identical to English is an untranslated one — except a word the language shares, or an example value
  const shared = { de: ['repo.title', 'repo.name', 'sec.name', 'info.repo.title', 'repo.branch', 'sec.name.ph'], it: ['repo.title', 'info.repo.title', 'repo.branch', 'sec.name.ph'], fr: ['sec.name.ph'], es: ['sec.name.ph'], pt: ['sec.name.ph'] };
  for (const l of LANGS.slice(1)) for (const k of keys) if (ctx.I18N[l][k] === ctx.I18N.en[k]) assert.ok(shared[l].includes(k), `${l}.${k} is still English: ${ctx.I18N.en[k]}`);
  assert.match(ctx.I18N.fr['repo.create'], /Créer le dépôt/);
  assert.match(ctx.I18N.fr['sec.never'], /plus jamais affichée/);
});

test('every key the script asks for exists in English (t(), data-i18n, data-i18n-ph)', () => {
  const ctx = load();
  const used = new Set([...code.matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]));
  for (const m of code.matchAll(/'(?:data-i18n|data-i18n-ph)', '([\w.]+)'/g)) used.add(m[1]);
  for (const m of code.matchAll(/t\((?:[^'()]*\?\s*)?'([\w.]+)'\s*:\s*'([\w.]+)'/g)) { used.add(m[1]); used.add(m[2]); }
  assert.ok(used.size > 35, `found ${used.size}`);
  for (const k of used) assert.ok(k in ctx.I18N.en, `repo-ui.js uses '${k}' — missing`);
  for (const k of ['sec.savedGithub', 'sec.savedGitlab', 'repo.sync.ahead1', 'cmd.title.git-push']) assert.ok(k in ctx.I18N.en, k);
});

test('the markup: the holders are in the Connections panel in order, the script loads after cmd-ui.js and before app.js', () => {
  const at = (s) => html.indexOf(s);
  assert.ok(at('id="connBody"') > 0 && at('id="connBody"') < at('id="connRepo"') && at('id="connRepo"') < at('id="connCi"') && at('id="connCi"') < at('id="connSecret"') && at('id="connSecret"') < at('id="connTail"'));
  assert.ok(at('<script src="/repo-ui.js">') > at('<script src="/cmd-ui.js">') && at('<script src="/repo-ui.js">') < at('<script src="/app.js">'));
  assert.ok(html.indexOf('data-panel="connections"') < at('id="connRepo"') && at('id="connTail"') < html.indexOf('data-panel="docs"'));
});

test('app.js: three small hooks — the tick, the Info section, the two documented commands', () => {
  assert.match(app, /repoTick\(activeTab\);/);
  assert.match(app, /const repoSec=repoInfoSection\(\); if\(repoSec\) box\.append\(repoSec\);/);
  assert.match(app, /\['spectoflow repo create \[--dry-run\]', t\('docs\.cmd\.repo'\)\]/);
  assert.match(app, /\['spectoflow ci init \[--dry-run\]', t\('docs\.cmd\.ci'\)\]/);
});

test('the script never reaches for a native dialog, innerHTML, eval or browser storage; the secret field is a password field that is not remembered', () => {
  for (const bad of [/\bconfirm\s*\(/, /\balert\s*\(/, /\bprompt\s*\(/, /\binnerHTML\b/, /\beval\s*\(/, /new Function/, /document\.write/, /localStorage|sessionStorage|indexedDB/]) assert.ok(!bad.test(code), String(bad));
  assert.match(code, /value\.type = 'password'/);
  assert.match(code, /value\.autocomplete = 'new-password'/);
  assert.match(code, /data-1p-ignore/);
  // the value is emptied from its field BEFORE the request, and no state object holds it
  assert.ok(code.indexOf("SECRET.value.value = '';") > 0 && code.indexOf("SECRET.value.value = '';") < code.indexOf("cmdPost('/api/secret/set'"), 'cleared before the request leaves');
  assert.ok(!/REPO\.[a-zA-Z.]*\s*=\s*value|SECRET\.[a-zA-Z.]*\s*=\s*value|console\.\w+\([^)]*value/.test(code), 'the value is stored nowhere and logged nowhere');
  assert.ok(!/\bvalue\b[^;\n]*textContent|textContent[^;\n]*\bvalue\b/.test(code.replace(/SECRET\.value|\.value\b/g, 'X')), 'never shown');
});

test('the stylesheet additions stay flat: no gradient, no hard-coded colour', () => {
  assert.ok(!/gradient\(/.test(css));
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(css));
  assert.match(css, /\.conn-block \{/);
});

// ---- the secret form, in a fake DOM -------------------------------------------------------------------------------------------------
function fakeDom() {
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.className = ''; this.dataset = {}; this._text = ''; this.listeners = {}; this.attrs = {}; this.hidden = false; this.disabled = false; this.value = ''; this.style = {}; }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    append(...n) { for (const x of n) this.children.push(typeof x === 'string' ? Object.assign(new Node('#text'), { _text: x }) : x); }
    addEventListener(e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); }
    setAttribute(k, v) { this.attrs[k] = v; }
    find(pred, out = []) { for (const c of this.children) { if (pred(c)) out.push(c); c.find(pred, out); } return out; }
  }
  return { Node, create: (t) => new Node(t) };
}

test('the secret form end to end (fake DOM + fake fetch): checked, emptied before the request, sent once, and the answer shows the name — never the value', async () => {
  const { Node } = fakeDom();
  const holder = new Node('section');
  const sent = [];
  let release;
  const ctx = load({
    document: { addEventListener() {}, createElement: (t) => new Node(t), activeElement: null },
    REMOTE: false, setTimeout, withProject: (p) => p,
    el: (tag, cls, text) => { const n = new Node(tag); if (cls) n.className = cls; if (text != null) n._text = String(text); return n; },
    $: (sel) => (sel === '#connSecret' ? holder : null),
    helpAdd: (n) => n, cmdBtn: () => new Node('button'),
    cmdPost: async (p, body) => { const r = await ctx.fetch(p, { method: 'POST', body: JSON.stringify(body) }); return { ok: r.ok, status: r.status, data: await r.json() }; },
    fetch: (url, init) => new Promise((resolve) => { sent.push({ url, body: JSON.parse(init.body), valueAtSend: ctx.SECRET.value.value }); release = () => resolve({ ok: true, status: 200, json: async () => ({ ok: true, provider: 'github', name: 'API_TOKEN' }) }); }),
  });
  ctx.REPO.data = { isRepo: true, origin: { provider: 'github', url: 'https://github.com/o/a.git', web: 'https://github.com/o/a' }, sync: { state: 'up-to-date' } };
  ctx.repoBuildOnce();
  assert.strictEqual(ctx.SECRET.built, true);
  const form = ctx.SECRET.form, S = ctx.SECRET;
  assert.strictEqual(S.value.type, 'password');
  assert.strictEqual(S.value.autocomplete, 'new-password');
  assert.strictEqual(form.hidden, false, 'there is a remote: the form shows');
  const submit = () => form.listeners.submit[0]({ preventDefault() {} });

  // empty or malformed: nothing is sent
  S.name.value = 'lower'; S.value.value = 'v'; await submit();
  assert.match(S.msg.textContent, /capital letters/); assert.strictEqual(sent.length, 0);
  S.name.value = 'API_TOKEN'; S.value.value = ''; await submit();
  assert.match(S.msg.textContent, /Type the value/); assert.strictEqual(sent.length, 0);

  const VALUE = 'my-very-secret-value-123';
  S.value.value = VALUE;
  const pending = submit();
  assert.strictEqual(S.value.value, '', 'the field is empty as soon as the request is on its way');
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].body, { name: 'API_TOKEN', value: VALUE }, 'the body carries it');
  assert.strictEqual(sent[0].valueAtSend, '', 'and the field was already empty when the request left');
  assert.strictEqual(S.btn.disabled, true, 'a second click while it is saving does nothing');
  await submit(); assert.strictEqual(sent.length, 1);
  release(); await pending;
  assert.match(S.msg.textContent, /Saved: GitHub Actions secret API_TOKEN/);
  assert.ok(!JSON.stringify(ctx.REPO).includes(VALUE) && !S.msg.textContent.includes(VALUE) && !JSON.stringify(Object.keys(S).map((k) => (typeof S[k] === 'string' ? S[k] : ''))).includes(VALUE), 'nowhere in the script\'s state');
  assert.strictEqual(S.name.value, '', 'the name is cleared too after a success');
  assert.strictEqual(S.btn.disabled, false);

  // built once: asking again does not rebuild (a refresh must not wipe what is typed)
  S.name.value = 'KEEP_ME'; const before = holder.children.length; ctx.repoBuildOnce(); ctx.secretSync();
  assert.strictEqual(holder.children.length, before); assert.strictEqual(S.name.value, 'KEEP_ME');
  // no remote: the form hides and says why
  ctx.REPO.data = { isRepo: true, origin: null, sync: { state: 'none' } }; ctx.secretSync();
  assert.strictEqual(form.hidden, true); assert.strictEqual(S.needRepo.hidden, false);
});

test('a refusal from the server shows its words and still clears the field', async () => {
  const { Node } = fakeDom();
  const holder = new Node('section');
  const ctx = load({
    document: { addEventListener() {}, createElement: (t) => new Node(t), activeElement: null }, REMOTE: false, setTimeout, withProject: (p) => p,
    el: (tag, cls, text) => { const n = new Node(tag); if (cls) n.className = cls; if (text != null) n._text = String(text); return n; },
    $: () => holder, helpAdd: (n) => n, cmdBtn: () => new Node('button'),
    cmdPost: async (p, body) => { const r = await ctx.fetch(p, { method: 'POST', body: JSON.stringify(body) }); return { ok: r.ok, status: r.status, data: await r.json() }; },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, code: 'not-connected', message: 'You are not signed in to GitHub: connect it from the Connections tab.' }) }),
  });
  ctx.REPO.data = { isRepo: true, origin: { provider: 'gitlab', url: 'x', web: null }, sync: { state: 'none' } };
  ctx.repoBuildOnce();
  ctx.SECRET.name.value = 'DEPLOY_KEY'; ctx.SECRET.value.value = 'abcdefgh12345678';
  await ctx.SECRET.form.listeners.submit[0]({ preventDefault() {} });
  assert.strictEqual(ctx.SECRET.value.value, '');
  assert.match(ctx.SECRET.msg.textContent, /Not saved: You are not signed in to GitHub/);
  assert.ok(!ctx.SECRET.msg.textContent.includes('abcdefgh12345678'));
});
