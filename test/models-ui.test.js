'use strict';
// D97a — the dashboard side of the models: every string is in the six languages, the page wires the script and the chips, and the
// script's own logic (a picker, the chip, a save) runs against a minimal DOM.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(pub, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];

test('every string models-ui.js uses is in all six languages, with its placeholders', () => {
  const keys = new Set([...read('models-ui.js').matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)].map((m) => m[1]));
  for (const g of ['alias', 'cli', 'api', 'seen', 'custom']) keys.add('settings.models.group.' + g); // built as 'settings.models.group.' + id
  for (const k of ['sd.model', 'sd.modelAsked', 'sd.modelAskedOnly', 'settings.models.title', 'settings.models.note']) keys.add(k); // the drawer and the card's own markup
  for (const k of keys) if (k.endsWith('.')) keys.delete(k);
  assert.ok(keys.size > 20);
  const I = new Function(`${read('i18n.js')}\nreturn I18N;`)();
  for (const lang of LANGS) for (const k of keys) assert.ok(I[lang][k], `${lang} is missing ${k}`);
  for (const lang of LANGS) {
    assert.ok(I[lang]['settings.models.fileManual'].includes('{line}') && I[lang]['settings.models.fileManual'].includes('{file}'), lang);
    assert.ok(I[lang]['chat.model.default'].includes('{model}'), lang);
    assert.ok(I[lang]['sd.modelAsked'].includes('{used}') && I[lang]['sd.modelAsked'].includes('{asked}'), lang);
  }
  assert.match(I.fr['settings.models.note'], /défaut/, 'French keeps its accents');
});

test('the page loads the script before app.js and has the card and a chip per chat surface; the message send carries the chip\'s choice', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('/models-ui.js') > 0 && html.indexOf('/models-ui.js') < html.indexOf('/app.js'));
  for (const id of ['modelsRoot', 'runModel', 'tabRunModel']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(read('app.js'), /mdChipValue\(promptEl\)/);
});

// ---- the script's logic against a minimal DOM ----
function dom() {
  class Node {
    constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.dataset = {}; this.className = ''; this.hidden = false; this.disabled = false; this.value = ''; this._text = ''; }
    append(...n) { n.forEach((x) => { x.parent = this; this.children.push(x); }); }
    set innerHTML(v) { this.children = []; this._text = ''; }
    get innerHTML() { return ''; }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    get childNodes() { return this.children; }
    get options() { const out = []; const walk = (n) => n.children.forEach((c) => (c.tagName === 'OPTION' ? out.push(c) : walk(c))); walk(this); return out; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    fire(ev, e) { (this.listeners[ev] || []).forEach((f) => f(e || { key: '', preventDefault() {} })); }
    contains(n) { return n === this || this.children.some((c) => c.contains(n)); }
    focus() { dom.active = this; }
    find(pred) { if (pred(this)) return this; for (const c of this.children) { const r = c.find(pred); if (r) return r; } return null; }
    findAll(pred, acc = []) { if (pred(this)) acc.push(this); this.children.forEach((c) => c.findAll(pred, acc)); return acc; }
  }
  return Node;
}

function load(opts) {
  const Node = dom();
  const byId = {};
  const doc = { createElement: (t) => new Node(t), get activeElement() { return dom.active || null; } };
  const sentBodies = [];
  const notes = [];
  const sandbox = {
    document: doc, P: { knownAgents: [{ id: 'claude', label: 'Claude Code', model: true }, { id: 'kiro', label: 'Kiro', model: false, headless: true }], installedAgents: ['claude', 'kiro'], config: { agent: 'claude', models: { default: { claude: 'sonnet' } } }, agents: [{ name: 'qa-engineer', title: 'QA engineer' }], workflow: [{ id: 'develop', name: 'Develop' }] },
    REMOTE: !!(opts && opts.remote), currentLang: 'en',
    t: (k, v) => (k + (v ? JSON.stringify(v) : '')),
    el: (tag, cls, txt) => { const n = new Node(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; },
    $: (sel) => byId[sel.slice(1)] || null,
    withProject: (u) => u, flash() {}, showNote: (m, err) => notes.push({ m, err: !!err }),
    fetch: async (url, init) => {
      if (init && init.method === 'POST') { sentBodies.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ config: { models: JSON.parse(init.body).models }, modelFiles: [{ status: 'written', file: '.claude/settings.local.json' }] }) }; }
      return { ok: true, json: async () => ({ agent: 'claude', supported: true, apiAvailable: false, groups: [{ id: 'alias', models: [{ id: 'default', label: 'default' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }] }] }) };
    },
  };
  const src = read('models-ui.js');
  const fn = new Function(...Object.keys(sandbox), `${src}\nreturn { mdRender, mdFillSelect, mdPicker, mdChipValue, mdResetChip, mdSave, mdValid, MODEL_LISTS };`);
  const api = fn(...Object.values(sandbox));
  return { api, Node, byId, sandbox, sentBodies, notes };
}
const tick = () => new Promise((r) => setImmediate(r));

test('the Models card: one picker per installed agent that can take a model, grouped options, the saved value selected; a custom id is checked then saved', async () => {
  const { api, Node, byId, sandbox, sentBodies, notes } = load();
  byId.modelsRoot = new Node('div');
  api.mdRender();
  await tick(); await tick();
  api.mdRender();
  const selects = byId.modelsRoot.findAll((n) => n.tagName === 'SELECT');
  assert.ok(selects.length >= 1);
  const top = selects[0];
  assert.strictEqual(top.value, 'sonnet');
  const opts = top.options.map((o) => o.value);
  assert.deepStrictEqual(opts.slice(0, 4), ['', 'default', 'sonnet', 'haiku']);
  assert.strictEqual(opts[opts.length - 1], '__custom__');
  assert.ok(!byId.modelsRoot.find((n) => n.tagName === 'SPAN' && n.className === 'md-label' && /Kiro/.test(n.textContent)), 'an agent with no model flag has no picker');
  // Pick another model: the whole models object is saved, the response's file note is said.
  top.value = 'haiku'; top.fire('change');
  await tick(); await tick();
  assert.deepStrictEqual(sentBodies[0].models, { default: { claude: 'haiku' } });
  assert.ok(notes.some((n) => /settings\.models\.fileWritten/.test(n.m)));
  // Clearing sends no entry for the agent.
  top.value = ''; top.fire('change');
  await tick(); await tick();
  assert.deepStrictEqual(sentBodies[1].models.default, {});
  // Custom…: the field appears; an invalid id is refused on the page, a valid one is saved.
  const picker = top.parent || byId.modelsRoot.find((n) => n.className === 'md-picker');
  const input = picker.find((n) => n.tagName === 'INPUT');
  top.value = '__custom__'; top.fire('change');
  assert.strictEqual(input.hidden, false);
  input.value = '--evil'; input.fire('keydown', { key: 'Enter', preventDefault() {} });
  assert.ok(!sentBodies[2], 'nothing sent for an invalid id');
  input.value = 'my-model_1'; input.fire('keydown', { key: 'Enter', preventDefault() {} });
  await tick(); await tick();
  assert.strictEqual(sentBodies[2].models.default.claude, 'my-model_1');
  assert.ok(api.mdValid('opus[1m]') && !api.mdValid('-x') && !api.mdValid('a b'));
  void sandbox;
});

test('online, the Models card is read-only and the chat chip is hidden (a remote caller cannot change a model)', async () => {
  const r = load({ remote: true });
  r.byId.modelsRoot = new r.Node('div'); r.byId.runModel = new r.Node('select'); r.byId.runAgent = Object.assign(new r.Node('select'), { value: 'claude' });
  r.api.mdRender(); await tick(); await tick(); r.api.mdRender();
  const sels = r.byId.modelsRoot.findAll((n) => n.tagName === 'SELECT');
  assert.ok(sels.length && sels.every((x) => x.disabled), 'every picker is disabled');
  assert.ok(r.byId.modelsRoot.textContent.includes('settings.models.remote'));
  assert.strictEqual(r.byId.runModel.hidden, true);
  assert.strictEqual(r.api.mdChipValue({ id: 'runPrompt' }), '');
});

test('the chat chip: the project default is its first entry, a pick applies to one message and resets after it', async () => {
  const c = load();
  c.byId.runModel = new c.Node('select'); c.byId.runAgent = Object.assign(new c.Node('select'), { value: 'claude' });
  c.api.mdRender(); await tick(); await tick(); c.api.mdRender();
  const chip = c.byId.runModel;
  assert.strictEqual(chip.hidden, false);
  assert.match(chip.options[0].textContent, /chat\.model\.default.*sonnet/);
  assert.strictEqual(c.api.mdChipValue({ id: 'runPrompt' }), '');
  chip.value = 'haiku';
  assert.strictEqual(c.api.mdChipValue({ id: 'runPrompt' }), 'haiku');
  c.api.mdResetChip({ id: 'runPrompt' });
  assert.strictEqual(c.api.mdChipValue({ id: 'runPrompt' }), '');
  // An agent that cannot be given a model has no chip.
  c.byId.runAgent.value = 'kiro'; c.api.mdRender();
  assert.strictEqual(chip.hidden, true);
});

test('the Advanced part lists personas and steps for the active agent and saves under byStep / byPersona', async () => {
  const a = load();
  a.byId.modelsRoot = new a.Node('div');
  a.api.mdRender(); await tick(); await tick(); a.api.mdRender();
  const labels = a.byId.modelsRoot.findAll((n) => n.className === 'md-label').map((n) => n.textContent);
  assert.ok(labels.includes('QA engineer') && labels.includes('Develop'), labels.join('|'));
  const details = a.byId.modelsRoot.find((n) => n.tagName === 'DETAILS');
  assert.ok(details);
  // A per-step choice is saved under byStep for the active agent only.
  const stepRow = a.byId.modelsRoot.findAll((n) => n.className === 'md-row').find((r) => /Develop/.test(r.textContent));
  const sel = stepRow.find((n) => n.tagName === 'SELECT');
  sel.value = 'haiku'; sel.fire('change'); await tick(); await tick();
  assert.deepStrictEqual(a.sentBodies[0].models.byStep, { develop: { claude: 'haiku' } });
  assert.deepStrictEqual(a.sentBodies[0].models.default, { claude: 'sonnet' }, 'the default is kept');
});
