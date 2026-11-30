'use strict';
// The command card and the Connections tab, client side (D98c): every string in six languages, the markup the script needs, the hooks in app.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const app = read('app.js'), html = read('index.html'), ui = read('cmd-ui.js'), css = read('cmd-ui.css');

function load() {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N; this.t = t;', ctx);
  vm.runInContext(ui.replace(/^'use strict';/, '') + '\n;this.CMD_I18N = CMD_I18N;', ctx);
  return ctx;
}
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('the script merges its strings into all six languages, same keys, same {placeholders}, none left in English by mistake', () => {
  const ctx = load();
  const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];
  assert.deepStrictEqual(Object.keys(ctx.CMD_I18N), LANGS);
  const keys = Object.keys(ctx.CMD_I18N.en);
  assert.ok(keys.length > 60);
  for (const l of LANGS) {
    assert.deepStrictEqual(Object.keys(ctx.CMD_I18N[l]).sort(), [...keys].sort(), `${l}: the same keys as English`);
    for (const k of keys) {
      assert.strictEqual(typeof ctx.I18N[l][k], 'string', `${l}.${k} reached the dictionary`);
      assert.strictEqual(placeholders(ctx.I18N[l][k]), placeholders(ctx.I18N.en[k]), `${l}.${k} placeholders`);
      assert.ok(ctx.I18N[l][k].trim().length > 0, `${l}.${k} is not empty`);
    }
  }
  // a string identical to English is an untranslated one — except these (a brand, or a word the language shares)
  const shared = { fr: ['conn.self', 'conn.docker', 'cmd.via.terminal'], es: ['conn.self', 'conn.docker', 'cmd.via.terminal'], de: ['conn.self', 'conn.docker'], pt: ['conn.self', 'conn.docker', 'cmd.via.terminal'], it: ['conn.self', 'conn.docker', 'cmd.output'] };
  for (const l of LANGS.slice(1)) for (const k of keys) {
    if (ctx.I18N[l][k] === ctx.I18N.en[k]) assert.ok(shared[l].includes(k), `${l}.${k} is still English: ${ctx.I18N.en[k]}`);
  }
  // the French is French (accents, not ASCII-folded)
  assert.match(ctx.I18N.fr['conn.recheck'], /Revérifier/);
  assert.match(ctx.I18N.fr['conn.connectedAs'], /Connecté en tant que \{account\}/);
  assert.match(ctx.I18N.fr['cmd.terminalConfirm'], /Ouvrir une fenêtre de terminal/);
  assert.match(ctx.I18N.fr['cmd.launched'], /Terminez-y, puis revérifiez/);
});

test('every key the script asks for exists in English', () => {
  const ctx = load();
  const used = new Set([...ui.matchAll(/\bt\('([\w.-]+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 40);
  for (const k of used) if (!k.endsWith('.')) assert.ok(k in ctx.I18N.en, `cmd-ui.js uses t('${k}') — missing`);
  // titles are looked up by id: one per catalog entry
  const catalog = require('../lib/command-catalog');
  for (const id of catalog.ids()) assert.ok(`cmd.title.${id}` in ctx.I18N.en, `cmd.title.${id}`);
  for (const k of ['cmd.via.run', 'cmd.via.terminal', 'cmd.via.admin']) assert.ok(k in ctx.I18N.en);
});

test('the markup: a Connections tab button, its panel and body, its icon; the script and stylesheet are loaded before app.js', () => {
  assert.match(html, /<button class="tab" data-tab="connections"[^>]*><span class="tab-ico" data-icon="connections">/);
  assert.match(html, /data-panel="connections"/);
  assert.match(html, /id="connBody"/);
  assert.match(html, /<link rel="stylesheet" href="\/cmd-ui\.css" \/>/);
  assert.ok(html.indexOf('/cmd-ui.js') > 0 && html.indexOf('/cmd-ui.js') < html.indexOf('/app.js'), 'cmd-ui.js is loaded before app.js');
  assert.ok(html.indexOf('/cmd-ui.js') > html.indexOf('/i18n.js'), 'and after i18n.js (it extends the dictionary)');
  assert.ok(require('../lib/dashboard/public/icons.js').connections, 'an icon');
  // the tab sits between Info and Documentation in the native order
  const nav = require('../lib/nav');
  assert.deepStrictEqual(nav.NATIVE_TABS.slice(nav.NATIVE_TABS.indexOf('info'), nav.NATIVE_TABS.indexOf('info') + 3), ['info', 'connections', 'docs']);
  assert.ok(nav.TAB_INFO.connections.shows.length > 20);
  assert.strictEqual(nav.defaults('/x', { profile: 'core', modules: [] }, nav.NATIVE_TABS).defaults.find((d) => d.id === 'connections').enabled, true, 'on by default');
});

test('app.js: the hooks are small and in place — SSE events, the suggest bubble, the tab tick, the delivery help, and the tab is hidden online', () => {
  assert.match(app, /if\(m\.type==='command-line'\|\|m\.type==='command-end'\) return cmdOnEvent\(m\)/);
  // the chat's bubbles moved to chat-ui.js (D98a): the suggest hook lives there now
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard', 'public', 'chat-ui.js'), 'utf8'), /if \(m\.kind === 'suggest' && typeof suggestBubble === 'function'\) \{ const sn = suggestBubble\(m\);/);
  assert.match(app, /cmdTick\(activeTab==='connections'\)/);
  assert.match(app, /const dh=deliveryHelp\(d\); if\(dh\) box\.append\(dh\)/);
  assert.match(app, /const LOCAL_ONLY_TABS = \['connections'\]/);
  assert.match(app, /entry\.enabled && !\(REMOTE && LOCAL_ONLY_TABS\.includes\(entry\.id\)\)/);
  assert.match(app, /'info', 'connections', 'docs'/);
});

test('the script never reaches for the shell or a native dialog: no confirm()/alert()/prompt(), no innerHTML of server text, no eval', () => {
  const code = ui.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const bad of [/\bconfirm\s*\(/, /\balert\s*\(/, /\bprompt\s*\(/, /\binnerHTML\b/, /\beval\s*\(/, /new Function/, /document\.write/]) assert.ok(!bad.test(code), String(bad));
  // the card draws text with textContent (el()), and links only to https pages from the catalog
  assert.match(code, /\/\^https:\\\/\\\//);
});

test('the stylesheet is flat: no gradients, colours from the design\'s own variables', () => {
  assert.ok(!/gradient\(/.test(css));
  assert.match(css, /var\(--signal\)/);
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(css), 'no hard-coded colours');
});

// A minimal DOM, enough to drive a card through offer → confirm → run → output → failure → escalation offers.
function fakeDom() {
  class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.className = ''; this.dataset = {}; this._text = ''; this.listeners = {}; this.attrs = {}; this.style = {}; }
    set textContent(v) { this._text = String(v); this.children = []; } get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    append(...n) { for (const x of n) this.children.push(typeof x === 'string' ? Object.assign(new Node('#text'), { _text: x }) : x); }
    addEventListener(e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); }
    setAttribute(k, v) { this.attrs[k] = v; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const out = []; const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => { for (const c of n.children) { if (cls && String(c.className).split(/\s+/).includes(cls)) out.push(c); walk(c); } };
      walk(this); return out;
    }
    click() { for (const f of this.listeners.click || []) f(); }
  }
  const doc = { createElement: (t) => new Node(t), roots: [], querySelectorAll(sel) { return this.roots.flatMap((r) => (r.className.split(/\s+/).includes(sel.slice(1)) ? [r] : []).concat(r.querySelectorAll(sel))); } };
  return { doc, Node };
}
const buttons = (n) => n.querySelectorAll('.btn');
const labelled = (n, text) => buttons(n).find((b) => b.textContent === text);
const tick = () => new Promise((r) => setImmediate(r));

test('a card end to end (fake DOM + fake fetch): offer → Run → inline confirm → live output → failure → terminal / alternative offers', async () => {
  const ctx = load();
  const { doc } = fakeDom();
  const T = (k, v) => ctx.t(k, v);
  const calls = [];
  ctx.document = doc;
  ctx.REMOTE = false;
  ctx.el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  ctx.withProject = (p) => p;
  ctx.showNote = () => {};
  ctx.connLoad = () => {};
  ctx.$ = () => null;
  ctx.navigator = {};
  ctx.setTimeout = setTimeout;
  ctx.P = {};
  const replies = {
    '/api/command/offer': () => ({ ok: true, status: 200, json: async () => ({ ok: true, offerId: 'abc.1.sig', expiresAt: new Date(Date.now() + 100000).toISOString(), id: 'install-cli', title: 'Install a command-line tool', params: { tool: 'vercel' }, argv: ['npm', 'install', '-g', 'vercel'], display: 'npm install -g vercel', root: false, tty: false, admin: null }) }),
    '/api/command/run': () => ({ ok: true, status: 200, json: async () => ({ started: true, id: 'abc' }) }),
    '/api/command/escalate': () => ({ ok: true, status: 200, json: async () => ({ launched: true, terminal: 'xterm', id: 'zzz' }) }),
  };
  ctx.fetch = async (url, init) => { calls.push({ url, body: init && JSON.parse(init.body) }); return replies[url](); };
  vm.runInContext('this.cmdCard = cmdCard; this.cmdOnEvent = cmdOnEvent;', ctx);

  const box = ctx.cmdCard('k1', { id: 'install-cli', params: { tool: 'vercel' } });
  doc.roots.push(box);
  await tick(); await tick(); await tick();
  assert.deepStrictEqual(calls[0], { url: '/api/command/offer', body: { id: 'install-cli', params: { tool: 'vercel' } } });
  assert.strictEqual(box.querySelector('.cmd-code').textContent, 'npm install -g vercel', 'the exact command');
  assert.strictEqual(box.querySelector('.cmd-title').textContent, 'Install vercel');
  assert.ok(labelled(box, 'Run') && labelled(box, 'Copy') && labelled(box, 'Open a terminal with this command'));
  // Run asks first, INSIDE the card — nothing is sent yet
  labelled(box, 'Run').click(); await tick();
  assert.ok(box.querySelector('.cmd-confirm'), 'inline confirmation');
  assert.strictEqual(box.querySelector('.cmd-confirm-q').textContent, 'Run this command on your computer?');
  assert.strictEqual(calls.filter((c) => c.url === '/api/command/run').length, 0);
  labelled(box, 'Yes, run it').click(); await tick(); await tick();
  assert.deepStrictEqual(calls.at(-1), { url: '/api/command/run', body: { offerId: 'abc.1.sig' } });
  assert.match(box.className, /is-running/);
  // live output, then a failure with the follow-up offers the server minted
  ctx.cmdOnEvent({ type: 'command-line', id: 'abc', chunk: 'npm error EACCES\n' });
  assert.match(box.querySelector('.cmd-out').textContent, /EACCES/);
  ctx.cmdOnEvent({ type: 'command-line', id: 'someone-else', chunk: 'not mine\n' });
  assert.ok(!/not mine/.test(box.querySelector('.cmd-out').textContent), 'another command\'s lines are not shown');
  ctx.cmdOnEvent({ type: 'command-end', id: 'abc', code: 243, followUps: { terminal: { offerId: 't.1.s' }, alternatives: [{ ok: true, offerId: 'alt.1.s', id: 'install-cli-user', params: { tool: 'vercel' }, title: 'x', display: 'npm install -g --prefix /home/u/.local vercel' }] } });
  assert.match(box.className, /is-failed/);
  assert.match(box.querySelector('.cmd-status').textContent, /exit code 243/);
  assert.ok(labelled(box, 'Install vercel for your user only'), 'the EACCES alternative');
  assert.ok(labelled(box, 'Open a terminal with this command') && labelled(box, 'Try again'));
  assert.ok(!labelled(box, 'Run as administrator'), 'no administrator button for a command that needs none');
  // the terminal button asks first, then uses the offer the failure handed back
  labelled(box, 'Open a terminal with this command').click(); await tick();
  assert.strictEqual(box.querySelector('.cmd-confirm-q').textContent, 'Open a terminal window on your computer with this command?');
  labelled(box, 'Yes, open it').click(); await tick(); await tick();
  assert.deepStrictEqual(calls.at(-1), { url: '/api/command/escalate', body: { offerId: 't.1.s', how: 'terminal' } });
  assert.match(box.className, /is-launched/);
  assert.ok(labelled(box, 'Check again'));
});

test('online (REMOTE) a card runs nothing: title and "copy it" only, no request is made', async () => {
  const ctx = load();
  const { doc } = fakeDom();
  let fetched = 0;
  Object.assign(ctx, { document: doc, REMOTE: true, el: (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }, withProject: (p) => p, showNote() {}, fetch: async () => { fetched++; return {}; }, setTimeout });
  vm.runInContext('this.cmdCard = cmdCard;', ctx);
  const box = ctx.cmdCard('r1', { id: 'connect', params: { service: 'github' } });
  await tick();
  assert.strictEqual(buttons(box).length, 0);
  assert.match(box.textContent, /Connect GitHub/);
  assert.strictEqual(fetched, 0);
});
