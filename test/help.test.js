'use strict';
// D99b — contextual help: the popover's placement (pure), the words in six languages for every id the pages use, and the "?" buttons' markup.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Help = require('../lib/dashboard/public/help');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];

// ---- placement ---------------------------------------------------------------------------------------------------------------------
const btn = (left, top) => ({ left, top, width: 18, height: 18 });

test('the popover opens below its button, centred on it, when there is room', () => {
  const p = Help.helpPlace(btn(400, 100), { w: 360, h: 200 }, { w: 1280, h: 800 });
  assert.strictEqual(p.side, 'below');
  assert.strictEqual(p.top, 100 + 18 + Help.GAP);
  assert.strictEqual(p.width, 360);
  assert.strictEqual(p.left, Math.round(409 - 180));
});

test('it flips above when the bottom of the window is too close and there is more room above', () => {
  const p = Help.helpPlace(btn(400, 700), { w: 360, h: 260 }, { w: 1280, h: 800 });
  assert.strictEqual(p.side, 'above');
  assert.strictEqual(p.top, 700 - Help.GAP - 260);
  assert.ok(p.top >= Help.MARGIN);
});

test('it never leaves the viewport: clamped at both edges, and narrower than a phone screen', () => {
  const view = { w: 390, h: 844 };
  const left = Help.helpPlace(btn(2, 300), { w: 360, h: 200 }, view);
  assert.ok(left.left >= Help.MARGIN && left.left + left.width <= view.w - Help.MARGIN);
  const right = Help.helpPlace(btn(370, 300), { w: 360, h: 200 }, view);
  assert.ok(right.left >= Help.MARGIN && right.left + right.width <= view.w - Help.MARGIN, JSON.stringify(right));
  const tiny = Help.helpPlace(btn(10, 10), { w: 360, h: 100 }, { w: 300, h: 600 });
  assert.ok(tiny.width <= 300 - 2 * Help.MARGIN);
});

test('in a visible area that does not start at 0, 0 (a page wider than the screen, zoomed) it stays inside that area', () => {
  const view = { x: 600, y: 200, w: 390, h: 700 };
  const p = Help.helpPlace(btn(900, 400), { w: 360, h: 200 }, view);
  assert.ok(p.left >= 600 + Help.MARGIN && p.left + p.width <= 600 + 390 - Help.MARGIN, JSON.stringify(p));
  assert.ok(p.top >= 200 + Help.MARGIN && p.top + 200 <= 200 + 700 - Help.MARGIN);
  const up = Help.helpPlace(btn(700, 860), { w: 300, h: 300 }, view);
  assert.strictEqual(up.side, 'above'); assert.ok(up.top >= 200 + Help.MARGIN);
});

test('a popover taller than the room takes the larger side and scrolls inside it', () => {
  const view = { w: 390, h: 500 };
  const p = Help.helpPlace(btn(100, 300), { w: 340, h: 900 }, view);
  assert.ok(p.maxH < 900 && p.maxH >= 80, 'its content scrolls');
  assert.ok(p.top >= Help.MARGIN && p.top + p.maxH <= view.h - Help.MARGIN + 1, `inside the window: ${JSON.stringify(p)}`);
  const small = Help.helpPlace(btn(100, 10), { w: 340, h: 900 }, { w: 390, h: 300 });
  assert.strictEqual(small.side, 'below', 'more room below than above: below');
});

// ---- content lookup ----------------------------------------------------------------------------------------------------------------
test('helpContent reads help.<id>.* and returns nothing for an id without words', () => {
  const dict = { 'help.x.t': 'Title', 'help.x.what': 'What', 'help.x.why': 'Why', 'help.x.ex': 'one\n\ntwo\nthree\nfour', 'help.x.do': 'Do', 'help.y.t': 'Only a title' };
  globalThis.t = (k) => (k in dict ? dict[k] : k);
  try {
    const c = Help.helpContent('x');
    assert.deepStrictEqual(c.examples, ['one', 'two', 'three'], 'at most three examples, blank lines dropped');
    assert.strictEqual(c.todo, 'Do'); assert.strictEqual(c.title, 'Title');
    const y = Help.helpContent('y');
    assert.strictEqual(y.what, ''); assert.deepStrictEqual(y.examples, []); assert.strictEqual(y.todo, '');
    assert.strictEqual(Help.helpContent('nope'), null);
    assert.strictEqual(Help.helpContent(''), null);
  } finally { delete globalThis.t; }
});

// ---- the words, in six languages -----------------------------------------------------------------------------------------------------
const ctx = {}; vm.createContext(ctx);
vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n' + read('help-text.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N; this.HELP_TEXT = HELP_TEXT;', ctx);
const { I18N, HELP_TEXT } = ctx;
const placeholders = (s) => (String(s).match(/\{\{?\w+\}?\}/g) || []).sort().join(',');

test('every language has the same help ids, the same fields and the same {placeholders} as English', () => {
  const ids = Object.keys(HELP_TEXT.en.topics);
  assert.ok(ids.length >= 80, `found ${ids.length}`);
  for (const l of LANGS) {
    assert.deepStrictEqual(Object.keys(HELP_TEXT[l].topics).sort(), ids.slice().sort(), `${l}: same ids`);
    assert.deepStrictEqual(Object.keys(HELP_TEXT[l].ui).sort(), Object.keys(HELP_TEXT.en.ui).sort(), `${l}: same popover labels`);
    for (const k of Object.keys(HELP_TEXT.en.ui)) { assert.ok(HELP_TEXT[l].ui[k], `${l}.ui.${k}`); assert.strictEqual(placeholders(HELP_TEXT[l].ui[k]), placeholders(HELP_TEXT.en.ui[k]), `${l}.ui.${k}`); }
    for (const id of ids) {
      const e = HELP_TEXT.en.topics[id], x = HELP_TEXT[l].topics[id];
      for (const f of ['t', 'what', 'why']) assert.ok(typeof x[f] === 'string' && x[f].trim().length > 3, `${l}.${id}.${f} is empty`);
      assert.ok(Array.isArray(x.ex) && x.ex.length >= 1 && x.ex.length <= 3, `${l}.${id}: one to three examples`);
      assert.strictEqual(x.ex.length, e.ex.length, `${l}.${id}: same number of examples as English`);
      assert.strictEqual(!!x.do, !!e.do, `${l}.${id}: "what to do" present in the same topics (an empty one would fall back to English)`);
      assert.ok(x.ex.every((s) => s.trim() && !s.includes('\n')), `${l}.${id}.ex`);
      for (const f of ['t', 'what', 'why', 'do']) assert.strictEqual(placeholders(x[f]), placeholders(e[f]), `${l}.${id}.${f} has other {placeholders}`);
      assert.ok(x.t.length <= 60, `${l}.${id}.t is a title, not a paragraph`);
    }
  }
});

test('the words are merged into the page dictionary under help.<id>.<field> for each language', () => {
  for (const l of LANGS) {
    assert.ok(I18N[l]['help.open'] && I18N[l]['help.about'].includes('{topic}'), l);
    assert.ok(I18N[l]['help.brain.cat.avoid.t'] && I18N[l]['help.brain.cat.avoid.ex'].includes('\n'), l);
  }
  assert.notStrictEqual(I18N.fr['help.board.progress.what'], I18N.en['help.board.progress.what'], 'French is translated, not English copied');
});

// ---- every id a page uses has words ------------------------------------------------------------------------------------------------------
const pages = ['index.html', 'app.js', 'flow-view.js', 'chat-ui.js', 'cmd-ui.js', 'repo-ui.js', 'drawer.js'];
const used = new Set();
for (const m of read('index.html').matchAll(/data-help="([^"]+)"/g)) used.add(m[1]);
for (const f of pages.slice(1)) {
  for (const line of read(f).split('\n')) {
    if (!/\b(helpAdd|sdHelp|helpButton|ocard|kpiCard|infoSection|sec)\(/.test(line)) continue;
    for (const m of line.matchAll(/'([a-z]+(?:\.[a-z]+)+)'/g)) if (!(m[1] in I18N.en)) used.add(m[1]);
  }
}
for (const c of ['profile', 'preferences', 'workflow', 'avoid', 'project', 'conventions', 'pitfalls', 'glossary', 'constraints']) used.add('brain.cat.' + c); // built as 'brain.cat.'+cat

test('every help id the pages use exists, and every id written is used somewhere', () => {
  const topics = Object.keys(HELP_TEXT.en.topics);
  assert.ok(used.size >= 60, `found ${used.size} ids in the pages`);
  const missing = [...used].filter((id) => !topics.includes(id));
  assert.deepStrictEqual(missing, [], `used but not written: ${missing.join(', ')}`);
  const sources = pages.map(read).join('\n');
  const unused = topics.filter((id) => !used.has(id) && !sources.includes(`'${id}'`));
  assert.deepStrictEqual(unused, [], `written but never placed: ${unused.join(', ')}`);
});

test('the memory categories of both notebooks are each explained with examples', () => {
  const brain = require('../lib/brain'), pm = require('../lib/project-memory');
  for (const c of [...brain.CATEGORIES, ...pm.CATEGORIES]) {
    for (const l of LANGS) assert.ok(HELP_TEXT[l].topics['brain.cat.' + c] && HELP_TEXT[l].topics['brain.cat.' + c].ex.length >= 1, `${l}: category ${c}`);
  }
  assert.ok(HELP_TEXT.en.topics['brain.pending'] && HELP_TEXT.en.topics['brain.move'], 'To confirm and Move to');
});

// ---- the markup ----------------------------------------------------------------------------------------------------------------------
test('the "?" buttons are real buttons, never inside another button, and the page loads the files in order', () => {
  const html = read('index.html');
  const buttons = [...html.matchAll(/<button class="help-btn"[^>]*>\?<\/button>/g)];
  assert.ok(buttons.length >= 30);
  for (const b of buttons) assert.match(b[0], /type="button"/);
  for (const line of html.split('\n')) if (/class="tab"/.test(line)) assert.ok(!/help-btn/.test(line), 'a help button inside a nav tab button is invalid HTML');
  const order = ['/i18n.js', '/help-text.js', '/help.js', '/app.js'].map((s) => html.indexOf(`<script src="${s}"`));
  assert.ok(order.every((n) => n > 0) && order.every((n, i) => i === 0 || n > order[i - 1]), `script order: ${order}`);
  assert.ok(html.includes('<link rel="stylesheet" href="/help.css" />'));
});

test('help.css uses the design tokens only: no gradient, no hard-coded colour', () => {
  const css = read('help.css');
  assert.ok(!/gradient\(/.test(css));
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(code) && !/\brgba?\(/.test(code), 'colours come from var(--…)');
  assert.match(code, /\.help-pop\s*\{[^}]*position:fixed/);
  assert.match(code, /max-width:calc\(100vw - 16px\)/, 'never wider than a phone');
});

test('help.js: one delegated click handler, Escape closes and gives the focus back, a click outside closes', () => {
  const src = read('help.js');
  assert.match(src, /document\.addEventListener\('click'/);
  assert.match(src, /e\.key === 'Escape'/);
  assert.match(src, /b\.focus\(/);
  assert.match(src, /role', 'dialog'/);
  assert.ok(!/\b(alert|confirm|prompt)\(/.test(src), 'a native dialog would block the live updates');
});

// ---- D100c: the floating chat has its own "?", and the popover keeps off the Console rail -----------------------------------------------
test('helpView: a vertical bar pinned to the left edge narrows the area the popover may use; a top / bottom bar, or none, does not', () => {
  const view = { x: 0, y: 0, w: 1440, h: 900 };
  const rail = { left: 0, right: 72, top: 0, bottom: 856, width: 72, height: 856 };
  assert.deepStrictEqual(Help.helpView(view, rail), { x: 72, y: 0, w: 1368, h: 900 });
  assert.deepStrictEqual(Help.helpView(view, { ...rail, right: 208, width: 208 }), { x: 208, y: 0, w: 1232, h: 900 }, 'the rail opened');
  assert.strictEqual(Help.helpView(view, null), view);
  assert.strictEqual(Help.helpView(view, { left: 0, right: 390, top: 800, bottom: 844, width: 390, height: 44 }), view, 'the phone\'s bottom bar');
  assert.strictEqual(Help.helpView(view, { ...rail, left: 600, right: 672 }), view, 'a bar elsewhere');
  // a button right next to the rail: the popover stays to the right of it
  const near = Help.helpPlace({ left: 80, top: 200, width: 18, height: 18 }, { w: 360, h: 200 }, Help.helpView(view, rail));
  assert.ok(near.left >= 72 + Help.MARGIN, `clear of the rail: ${JSON.stringify(near)}`);
  // without the rail the same button would have put it over the icons
  assert.ok(Help.helpPlace({ left: 80, top: 200, width: 18, height: 18 }, { w: 360, h: 200 }, view).left < 72 + Help.MARGIN);
});

test('the floating chat widget has a "?" of its own (the chat topic), and the code measures the rail before placing the popover', () => {
  const html = read('index.html');
  const head = html.slice(html.indexOf('<div class="chat-head">'), html.indexOf('<div class="chat-subhead">'));
  assert.match(head, /<button class="help-btn is-sm"[^>]*data-help="chat"/);
  const js = read('help.js');
  assert.match(js, /view = helpView\(view, railRect\(\)\)/);
});
