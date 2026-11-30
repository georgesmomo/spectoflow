'use strict';
// D99a — the visual QA pass of the local dashboard: text cut off on the left (the Console rail covering the banners and the fullscreen
// chat), a fullscreen chat hiding the page a nav click is for, long words cutting a bubble on a phone. What can be checked without a
// browser is checked here (the real pass was done in headless Chrome, screenshots in the D99a entry).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const css = read('styles.css'), consoleCss = read('designs/console.css'), orbitCss = read('designs/orbit.css');
const chatUi = read('chat-ui.js'), app = read('app.js');

// ---- the pieces of chat-ui.js that decide the fullscreen, run against a stub page ----------------------------------------------
function chatEnv({ tabs } = {}) {
  const attrs = {};
  const mk = () => ({ dataset: {}, title: '', attrs: {}, props: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, style: { setProperty(k, v) { this.props[k] = v; }, props: {} } });
  const els = { '#chat': mk(), '#chatExpand': mk(), '#chatFull': mk(), '#chatLog': mk(), '#tabs': tabs || null };
  els['#chat'].dataset.size = 'normal';
  els['#chat'].style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
  const body = { cls: new Set(), classList: { toggle(c, on) { on ? body.cls.add(c) : body.cls.delete(c); }, contains: (c) => body.cls.has(c) } };
  const slice = chatUi.slice(chatUi.indexOf("let chatSizeBase"), chatUi.indexOf('function chatApplyPrefs'));
  const saved = [];
  const run = new Function('$', 't', 'saveSetting', 'scrollChat', 'syncJump', 'document', 'window', 'getComputedStyle', 'setTimeout',
    `${slice}\nreturn { setChatSize, leaveChatFull, chatFullInsets, fitChatFull };`);
  const api = run((sel) => els[sel], (k) => k, (p) => saved.push(p), () => {}, () => {},
    { body, querySelector: () => null },
    { innerWidth: 1440, innerHeight: 900 },
    (e) => e.computed || {}, () => {});
  return { api, els, body, saved };
}

test('leaving fullscreen goes back to the size the panel had, and drops the body class', () => {
  const { api, els, body } = chatEnv();
  api.setChatSize('large', false);
  api.setChatSize('full', false);
  assert.strictEqual(els['#chat'].dataset.size, 'full'); assert.ok(body.cls.has('chat-full'));
  api.leaveChatFull();
  assert.strictEqual(els['#chat'].dataset.size, 'large', 'back to the previous size, not collapsed');
  assert.ok(!body.cls.has('chat-full'));
  api.leaveChatFull(); // not fullscreen: nothing to do
  assert.strictEqual(els['#chat'].dataset.size, 'large');
});

test('the fullscreen panel starts right of a Console rail (it used to slide under it and cut the first words of every line)', () => {
  const rail = { computed: { position: 'fixed', display: 'flex', visibility: 'visible' }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 208, bottom: 900, width: 208, height: 900 }) };
  const { api, els } = chatEnv({ tabs: rail });
  api.setChatSize('full', false);
  assert.strictEqual(els['#chat'].style.props['--chat-full-left'], '220px', 'rail width + 12');
  assert.strictEqual(els['#chat'].style.props['--chat-full-top'], '12px');
  // the rail narrows (the viewer collapses it): fitChatFull re-measures
  rail.getBoundingClientRect = () => ({ left: 0, top: 0, right: 72, bottom: 900, width: 72, height: 900 });
  api.fitChatFull();
  assert.strictEqual(els['#chat'].style.props['--chat-full-left'], '84px');
});

test('with no side rail the fullscreen panel keeps the plain margin (a horizontal tab bar is not a rail)', () => {
  const bar = { computed: { position: 'fixed', display: 'flex', visibility: 'visible' }, getBoundingClientRect: () => ({ left: 0, top: 783, right: 390, bottom: 844, width: 390, height: 61 }) };
  const { api, els } = chatEnv({ tabs: bar });
  api.setChatSize('full', false);
  assert.strictEqual(els['#chat'].style.props['--chat-full-left'], '12px');
});

test('a page change leaves fullscreen: navigateTab, the back button and the phone menu all call leaveChatFull — except the Chat page itself', () => {
  const nav = app.slice(app.indexOf('function navigateTab('), app.indexOf('function closeNav'));
  assert.match(nav, /if\(tabId!=='chat'\) leaveChatFull\(\);/);
  assert.ok(nav.indexOf('leaveChatFull') < nav.indexOf('activeTab=tabId'), 'before the page changes');
  assert.match(app, /window\.addEventListener\('popstate',\(\)=>\{\s*activeTab = tabFromPath\(\) \|\| 'board'; if\(activeTab!=='chat'\) leaveChatFull\(\);/);
  assert.match(app, /navToggle\.addEventListener\('click',e=>\{ e\.stopPropagation\(\); leaveChatFull\(\);/);
  assert.match(chatUi, /function leaveChatFull\(\)/);
  assert.match(chatUi, /new ResizeObserver\(fitChatFull\)\.observe\(railEl\)/, 'the panel follows the rail when it widens or narrows');
});

// ---- CSS -------------------------------------------------------------------------------------------------------------------------
test('Console: the banners that sit outside .stage (offline, update, YOLO) are pushed right of the rail, like the footer', () => {
  const rule = consoleCss.match(/\.app-footer,\s*html\[data-design="console"\] \.offline-bar,\s*html\[data-design="console"\] \.update-bar,\s*html\[data-design="console"\] \.yolo-confirm \{ margin-left:var\(--cx-rail-w\)/);
  assert.ok(rule, 'one rule, the rail width');
  assert.match(consoleCss, /@media \(max-width:820px\) \{[\s\S]*\.update-bar,\s*html\[data-design="console"\] \.yolo-confirm \{ margin-left:0; \}/, 'the rail is a bottom bar on a phone');
});

test('the floating chat never sticks out of the window nor goes under the Console rail', () => {
  assert.ok(!/\.chat\[data-size="large"\][^}]*96vw/.test(css), 'no 96vw width: with a right margin it left the panel 4px off-screen on a phone');
  assert.match(css, /\.chat\[data-size="large"\] \{ width:min\(720px,calc\(100vw - 40px\)\)/);
  assert.match(css, /\.chat \{[^}]*width:min\(420px,calc\(100vw - 40px\)\); max-width:calc\(100vw - 40px\)/);
  assert.match(consoleCss, /@media \(min-width:821px\) \{\s*html\[data-design="console"\] \.chat:not\(\[data-size="full"\]\) \{ max-width:calc\(100vw - var\(--cx-rail-w\) - 32px\)/);
  const full = css.match(/\.chat\[data-size="full"\] \{([^}]*)\}/)[1];
  for (const v of ['left:var(--chat-full-left,12px)', 'top:var(--chat-full-top,12px)', 'bottom:var(--chat-full-bottom,12px)']) assert.ok(full.includes(v), v);
  assert.match(css, /overflow:clip;/, 'the panel cannot be scrolled sideways by a focus or a selection');
});

test('a long word or path wraps inside the bubbles and the logs never scroll sideways', () => {
  assert.match(css, /\.msg\.agentmsg \.bubble \{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.chat-log, \.chat-tab-log \{ overflow-x:hidden; \}/);
});

test('the Console bottom bar (phone) fills the window instead of shrinking to its content, and so does the other designs\' menu', () => {
  assert.match(consoleCss, /width:auto; justify-self:stretch;/);
  assert.match(css, /\.tabs \{ position:absolute; top:100%; left:0; right:0; justify-self:stretch;/);
});

test('Orbit: the header\'s backdrop-filter no longer captures the "fixed" hub on a phone', () => {
  assert.match(orbitCss, /@media \(max-width:900px\) \{[\s\S]*?html\[data-design="orbit"\] \.topbar \{ backdrop-filter:none; \}/);
});

test('phone: a request title and a command description wrap instead of ending in "…"', () => {
  assert.match(css, /@media \(max-width:640px\) \{\s*\.request-title \{ white-space:normal;/);
  assert.match(css, /\.cmd-row-label \.cmd-desc \{ white-space:normal;/);
});

test('an answer\'s code block scrolls inside the turn instead of widening it, and the wide tables no longer stretch their grid cell past the window', () => {
  assert.match(css, /\.turn-main \{ flex:1; min-width:0; max-width:100%;/);
  assert.match(css, /\.turn-body \{[^}]*max-width:100%/);
  assert.match(css, /\.info-grid \{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media \(max-width:760px\)\{ \.info-grid \{ grid-template-columns:minmax\(0,1fr\); \}/);
  assert.match(css, /\.docs-grid \{ grid-template-columns:minmax\(0,1fr\); \}/, 'Documentation: the 720px tables scroll in their card (body has overflow-x:hidden: the page was cut, not scrolled)');
  assert.match(css, /\.info-section \{ min-width:0;/);
});

test('Backlog at a medium window (the rail open): title and phase wrap, the status chip does not', () => {
  assert.match(css, /@media \(max-width:1180px\) \{\s*\.bl-title \{ white-space:normal;[^}]*max-width:none;/);
  assert.match(css, /\.backlog-table \.chip \{ white-space:nowrap; \}/);
});

test('the Chat page on a phone: one toolbar row, and the composer leaves room for the round button', () => {
  assert.match(css, /\.chat-tab-toolbar \.chat-agent \{ flex:1 1 90px; min-width:0;/);
  assert.match(css, /body\[data-tab="chat"\] \.chat-page \.composer\.chat-tab-input \{ padding-right:68px; \}/);
  // the bubble itself is still always there (test/chat-ui.test.js): nothing here hides it
  assert.ok(!/\.chat-fab[^{]*\{[^}]*display:\s*none/.test(css.replace(/body\.chat-full \.chat-fab \{ display:none; \}/, '')));
});

test('Costs on a phone: the 30 per-day bars scroll inside their card, they no longer stretch the grid cell and the page sideways', () => {
  assert.match(css, /@media \(max-width:900px\)\{ \.overview-top \{ grid-template-columns:minmax\(0,1fr\); \} \}/);
  assert.match(css, /\.ocard \{ min-width:0;/);
  assert.match(css, /\.costs-days \{[^}]*max-width:100%; overflow-x:auto;/);
});
