'use strict';
// D98b: the one detail panel (public/drawer.js), the navigation icons and the Console rail's sections (public/nav-groups.js).
const { tmpDir } = require('./helpers/tmp');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HOME = tmpDir('stf-navdrawer-home-');
process.env.SPECTOFLOW_HOME = HOME; // before any lib reads the home dir

const PUB = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const D = require(path.join(PUB, 'drawer.js'));
const ICON = require(path.join(PUB, 'icons.js'));
const G = require(path.join(PUB, 'nav-groups.js'));
const { NATIVE_TABS } = require('../lib/nav');
const dict = (() => { const ctx = {}; vm.createContext(ctx); vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx); return ctx.I18N; })();
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];

// ---- the panel's arithmetic ----------------------------------------------------------------------------------------------

test('drawer: the width stays between 360 px and 90% of the window, and a bad value falls back to the default', () => {
  assert.strictEqual(D.clampWidth(500, 1440), 500);
  assert.strictEqual(D.clampWidth(100, 1440), 360, 'never under 360');
  assert.strictEqual(D.clampWidth(5000, 1440), 1296, '90% of 1440');
  assert.strictEqual(D.clampWidth(900, 800), 720, 'a smaller window caps it at 90% of that window');
  assert.strictEqual(D.clampWidth(NaN, 1440), D.DEFAULT_W);
  assert.strictEqual(D.clampWidth(undefined, 1440), D.DEFAULT_W);
  assert.strictEqual(D.clampWidth(null, 1440), D.DEFAULT_W);
  assert.strictEqual(D.clampWidth('640', 1440), 640, 'a number saved as text still reads');
  assert.strictEqual(D.clampWidth(499.6, 1440), 500, 'whole pixels');
  assert.strictEqual(D.clampWidth(500, 0), 500, 'no window size known: 1280 is assumed');
});

test('drawer: dragging the left edge sets the width from the pointer, the arrow keys step it', () => {
  assert.strictEqual(D.widthFromPointer(940, 1440), 500, 'the panel hugs the right edge: what is left of the pointer');
  assert.strictEqual(D.widthFromPointer(1300, 1440), 360, 'dragged past the minimum');
  assert.strictEqual(D.widthFromPointer(10, 1440), 1296, 'dragged past the maximum');
  assert.strictEqual(D.stepWidth(480, 1, false, 1440), 504);
  assert.strictEqual(D.stepWidth(480, -1, false, 1440), 456);
  assert.strictEqual(D.stepWidth(480, 1, true, 1440), 576, 'Shift = a big step');
  assert.strictEqual(D.stepWidth(365, -1, false, 1440), 360, 'stops at the minimum');
});

test('drawer: side <-> modal, and a phone always gets the sheet', () => {
  assert.strictEqual(D.toggleMode('side'), 'modal');
  assert.strictEqual(D.toggleMode('modal'), 'side');
  assert.strictEqual(D.toggleMode(undefined), 'modal');
  assert.strictEqual(D.effectiveMode('side', 1440), 'side');
  assert.strictEqual(D.effectiveMode('modal', 1440), 'modal');
  assert.strictEqual(D.effectiveMode('modal', 719), 'sheet', 'under 720 px: full screen, no expand');
  assert.strictEqual(D.effectiveMode('side', 390), 'sheet');
  assert.strictEqual(D.effectiveMode('modal', 720), 'modal');
  assert.strictEqual(D.effectiveMode('weird', 1440), 'side');
});

test('drawer: the large window is at most 1100 px wide and 88% of the height', () => {
  assert.deepStrictEqual(D.modalSize(1920, 1000), { width: 1100, height: 880 });
  assert.deepStrictEqual(D.modalSize(900, 700), { width: 864, height: 616 });
});

test('drawer: Tab wraps inside the panel (the focus trap)', () => {
  const [a, b, c] = ['a', 'b', 'c'];
  assert.strictEqual(D.trapTarget([a, b, c], c, false), a, 'Tab on the last goes to the first');
  assert.strictEqual(D.trapTarget([a, b, c], a, true), c, 'Shift+Tab on the first goes to the last');
  assert.strictEqual(D.trapTarget([a, b, c], b, false), null, 'in the middle the browser moves on');
  assert.strictEqual(D.trapTarget([a, b, c], 'outside', false), a, 'focus that escaped is pulled back');
  assert.strictEqual(D.trapTarget([], a, false), null);
});

// ---- the panel's markup and wiring -------------------------------------------------------------------------------------

test('drawer: ONE panel — header, body that scrolls, sticky footer, dialog semantics — drives the task, step and file drawers', () => {
  const html = read('index.html');
  for (const id of ['drawerPanel', 'drawerResize', 'drawerEyebrow', 'drawerTitle', 'drawerChips', 'drawerExpand', 'drawerClose', 'drawerBody', 'drawerFoot']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="drawerTitle"/);
  assert.match(html, /role="separator" aria-orientation="vertical"/, 'the drag handle is a separator a keyboard can use');
  assert.ok(html.indexOf('/drawer.js') > -1 && html.indexOf('/drawer.js') < html.indexOf('/flow-view.js') && html.indexOf('/drawer.js') < html.indexOf('/app.js'), 'loaded before its users');
  assert.ok(html.indexOf('/nav-groups.js') < html.indexOf('/designs/console.js'));
  const app = read('app.js'), fv = read('flow-view.js');
  for (const [name, src] of [['app.js', app], ['flow-view.js', fv]]) {
    assert.ok(!/\.drawer-panel/.test(src), `${name} no longer scrolls .drawer-panel by hand`);
    assert.ok(!/setAttribute\('aria-hidden'\s*,\s*'(true|false)'\)/.test(src.split('\n').filter((l) => /#drawer'|getElementById\('drawer'\)/.test(l)).join('\n')), `${name} opens and closes through SpectoDrawer`);
  }
  assert.match(app, /SpectoDrawer\.header\(/); assert.match(fv, /SpectoDrawer\.header\(/);
  assert.match(app, /SpectoDrawer\.footer\(foot\)/, 'Validate / Send back go to the footer');
  assert.match(fv, /SpectoDrawer\.footer\(act\)/, 'the step switch goes to the footer');
  assert.match(app, /saveSetting\(\{drawerWidth:w\}\)/, 'the width is a saved preference, not localStorage');
  assert.ok(!/localStorage[^;]*drawer/i.test(read('drawer.js') + app), 'no localStorage for the drawer');
});

test('drawer: Esc, backdrop and the close button all end in closeDrawer (route cleanup runs)', () => {
  const src = read('drawer.js');
  assert.match(src, /e\.key === 'Escape'/);
  assert.match(src, /\$id\('drawerScrim'\)\.addEventListener\('click', requestClose\)/);
  assert.match(src, /\$id\('drawerClose'\)\.addEventListener\('click', requestClose\)/);
  assert.match(read('app.js'), /SpectoDrawer\.init\(\{ onClose:closeDrawer/);
  assert.match(src, /opener/, 'focus goes back to what opened it');
});

test('drawer css: a phone gets a full-screen sheet, the modal is capped at 1100 px / 88vh, motion respects the user, no gradient', () => {
  const css = read('styles.css');
  assert.match(css, /@media \(max-width:719px\)/);
  assert.match(css, /\.drawer\[data-mode="modal"\] \.drawer-panel \{[^}]*min\(1100px,96vw\)/);
  assert.match(css, /\.drawer\[data-mode="modal"\] \.drawer-panel \{[^}]*min\(88vh/);
  assert.match(css, /\.drawer-body \{[^}]*overflow-y:auto/, 'the body scrolls on its own');
  assert.match(css, /\.drawer-foot \{/);
  assert.match(css, /clamp\(360px,var\(--drawer-w,480px\),90vw\)/);
  assert.match(css, /prefers-reduced-motion: reduce\)\{ \*\{ animation:none!important; transition:none!important/);
  assert.match(css, /\.tab:focus-visible \{/);
  assert.match(css, /\.drawer-btn:focus-visible/);
});

test('drawerWidth is a per-viewer preference: kept when sane, ignored otherwise, never in config.json', async () => {
  const prefs = require('../lib/prefs');
  const d = tmpDir('stf-drawerw-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', language: 'en' }));
  prefs.write(d, { drawerWidth: 640.4 });
  assert.strictEqual(prefs.read(d).drawerWidth, 640);
  prefs.write(d, { drawerWidth: 'wide' }); assert.strictEqual(prefs.read(d).drawerWidth, 640, 'text is refused');
  prefs.write(d, { drawerWidth: 20 }); assert.strictEqual(prefs.read(d).drawerWidth, 640, 'absurdly small is refused');
  prefs.write(d, { drawerWidth: 1e9 }); assert.strictEqual(prefs.read(d).drawerWidth, 640, 'absurdly large is refused');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8')).drawerWidth, undefined);
});

// ---- the icons --------------------------------------------------------------------------------------------------------

test('icons: every native tab has its own icon, on one 24-unit grid with one stroke width', () => {
  const seen = new Map();
  for (const id of NATIVE_TABS) {
    const svg = ICON[id];
    assert.ok(typeof svg === 'string' && svg.startsWith('<svg'), `an icon for ${id}`);
    assert.match(svg, /viewBox="0 0 24 24"/, `${id} is on the 24 grid`);
    assert.match(svg, /stroke-width="2"/, `${id} has the common stroke width`);
    assert.match(svg, /stroke-linecap="round" stroke-linejoin="round"/);
    assert.match(svg, /aria-hidden="true"/, `${id} is decorative: its tab carries the name`);
    assert.ok(!/<(linearGradient|radialGradient)/.test(svg), 'no gradient');
    assert.ok(!seen.has(svg), `${id} must not look like ${seen.get(svg)}`);
    seen.set(svg, id);
  }
  assert.strictEqual(ICON.agents, ICON.team, 'the old names a custom dashboard uses still work');
  assert.strictEqual(ICON.settings, ICON.personalize);
  for (const k of ['board', 'requests', 'backlog', 'workflow', 'agents', 'chat', 'info', 'attention', 'settings', 'run', 'brain', 'docs', 'costs', 'files', 'theme', 'meeting']) assert.ok(ICON[k], `${k} is still there`);
});

test('icons: each tab button in index.html draws the icon of its own tab', () => {
  const html = read('index.html');
  for (const id of NATIVE_TABS) {
    const m = html.match(new RegExp(`data-tab="${id}"[^>]*>\\s*<span class="tab-ico" data-icon="([a-z]+)"`));
    assert.ok(m, `the ${id} tab has an icon placeholder`);
    assert.strictEqual(m[1], id, `${id} uses its own icon, not another tab's`);
    assert.ok(ICON[m[1]]);
  }
});

// ---- the rail's sections ----------------------------------------------------------------------------------------------

test('nav groups: every native tab is in a section; Work / Project / Help & settings', () => {
  for (const id of NATIVE_TABS) assert.ok(G.GROUPS.some((g) => g.tabs.includes(id)), `${id} is in a section`);
  assert.deepStrictEqual(G.GROUPS.map((g) => g.id), ['work', 'project', 'help']);
  assert.strictEqual(G.groupOf('board'), 'work'); assert.strictEqual(G.groupOf('files'), 'project'); assert.strictEqual(G.groupOf('docs'), 'help'); assert.strictEqual(G.groupOf('personalize'), 'help');
  assert.strictEqual(G.groupOf('custom:my-view'), 'project', 'a custom dashboard goes in Project');
});

test('nav groups: only the tabs that are on, the viewer\'s order kept inside each section, empty sections dropped', () => {
  // the viewer's order: info first, files, board, a custom view, personalize; chat/notes/etc. are off
  const lay = G.layout(['info', 'files', 'board', 'custom:x', 'personalize']);
  assert.deepStrictEqual(lay, [
    { group: 'work', ids: ['board'] },
    { group: 'project', ids: ['info', 'files', 'custom:x'] },
    { group: 'help', ids: ['personalize'] },
  ]);
  assert.deepStrictEqual(G.layout(['docs']), [{ group: 'help', ids: ['docs'] }], 'a section with nothing on is not drawn');
  assert.deepStrictEqual(G.layout([]), []);
  assert.deepStrictEqual(G.layout(['chat', 'board']), [{ group: 'work', ids: ['chat', 'board'] }], 'the order within a section is the viewer\'s');
});

test('console rail: grouped, labelled by default on a wide screen, instant names when icon-only', () => {
  const js = read('designs/console.js'), css = read('designs/console.css');
  assert.match(js, /min-width:1280px/, 'expanded by default from 1280 px');
  assert.match(js, /railChoice\(\)/, 'a choice the viewer made wins over the width');
  assert.match(js, /window\.SpectoNavGroups/);
  assert.match(js, /style\.order/, 'sections by CSS order: the DOM order (the viewer\'s saved order) is untouched');
  assert.match(css, /\.cx-group/);
  assert.match(css, /nav\.tabs#tabs \.tab-label \{[^}]*transition:none/, 'the name shows at once on hover or focus');
  assert.match(css, /nav\.tabs#tabs \.tab:focus-visible/);
  assert.match(read('app.js'), /aria-current/, 'the open page is exposed to assistive tech');
  assert.match(read('index.html'), /<nav class="tabs" id="tabs"[^>]*aria-label=/);
});

test('orbit: a tab switched off is not in the radial menu, and each item has an accessible name', () => {
  const js = read('designs/orbit.js');
  assert.match(js, /filter\(function \(t\) \{ return !t\.hidden; \}\)/);
  assert.match(js, /aria-label="' \+ escapeHtml/);
});

// ---- strings ------------------------------------------------------------------------------------------------------------

test('i18n: the new strings exist in the six languages, and French has its accents', () => {
  const keys = ['drawer.close', 'drawer.expand', 'drawer.collapse', 'drawer.resize', 'drawer.resize.hint', 'nav.aria', 'nav.group.work', 'nav.group.project', 'nav.group.help', 'nav.rail.expand', 'nav.rail.collapse', 'nav.rail.expandShort', 'nav.rail.collapseShort'];
  for (const l of LANGS) for (const k of keys) assert.ok(dict[l][k] && dict[l][k].length > 1, `${l} ${k}`);
  assert.strictEqual(dict.fr['nav.group.help'], 'Aide et réglages');
  assert.strictEqual(dict.fr['drawer.expand'], 'Agrandir en grande fenêtre');
  assert.match(dict.fr['drawer.collapse'], /latéral/);
  for (const k of ['drawer.expand', 'drawer.resize', 'nav.group.project']) for (const l of LANGS.slice(1)) assert.notStrictEqual(dict[l][k], dict.en[k], `${l} ${k} is translated`);
  // every key the new code reads through t() / say() / data-i18n exists
  const used = new Set();
  for (const f of ['drawer.js', 'designs/console.js', 'index.html']) {
    for (const m of read(f).matchAll(/(?:say\(|data-i18n(?:-aria|-title)?=)['"]((?:drawer|nav\.(?:group|rail|aria))[\w.]*)['"]/g)) used.add(m[1]);
  }
  for (const m of read('app.js').matchAll(/t\('(drawer\.(?:expand|collapse|close|resize)[\w.]*)'\)/g)) used.add(m[1]);
  assert.ok(used.size >= 8, 'the scan found the keys');
  for (const k of used) for (const l of LANGS) assert.ok(dict[l][k], `${l} has ${k}`);
});
