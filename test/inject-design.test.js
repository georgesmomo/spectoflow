'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { injectDesign, sanitizeDesign, DEFAULT_DESIGN } = require('../lib/dashboard/inject-design');

test('injectDesign replaces an existing data-design value on the <html> tag', () => {
  const html = '<!doctype html>\n<html lang="en" data-theme="dark" data-design="console">\n<head></head>';
  const out = injectDesign(html, 'orbit');
  assert.match(out, /<html lang="en" data-theme="dark" data-design="orbit">/);
});

test('injectDesign adds data-design when the <html> tag has none', () => {
  const html = '<html lang="en">\n<head></head>';
  const out = injectDesign(html, 'mission');
  assert.match(out, /<html lang="en" data-design="mission">/);
});

test('injectDesign leaves data-theme and every other attribute untouched', () => {
  const html = '<html lang="en" data-theme="dark" data-design="console">';
  const out = injectDesign(html, 'obsidian');
  assert.match(out, /data-theme="dark"/);
  assert.match(out, /lang="en"/);
});

test('injectDesign falls back to the default for a missing/undefined design value', () => {
  const html = '<html lang="en" data-design="console">';
  assert.match(injectDesign(html, undefined), new RegExp(`data-design="${DEFAULT_DESIGN}"`));
  assert.match(injectDesign(html, null), new RegExp(`data-design="${DEFAULT_DESIGN}"`));
});

test('injectDesign never trusts an arbitrary/malicious string into the HTML', () => {
  const html = '<html lang="en" data-design="console">';
  const out = injectDesign(html, '"><script>alert(1)</script>');
  assert.ok(!out.includes('<script>'));
  assert.match(out, new RegExp(`data-design="${DEFAULT_DESIGN}"`));
});

test('sanitizeDesign accepts a real design id and rejects everything else', () => {
  assert.strictEqual(sanitizeDesign('control-room'), 'control-room');
  assert.strictEqual(sanitizeDesign('not valid!'), DEFAULT_DESIGN);
  assert.strictEqual(sanitizeDesign(123), DEFAULT_DESIGN);
});

test('sanitizeDesign rejects a shape-valid id that is not a real, registered design (stale/typo\'d/removed)', () => {
  // 'not-a-real-design' passes the old regex-only shape check but is not in designs.js's DESIGNS —
  // must fall back to the default, not silently produce an unstyled page.
  assert.strictEqual(sanitizeDesign('not-a-real-design'), DEFAULT_DESIGN);
});

test('sanitizeDesign accepts every id currently registered in designs.js (stays in sync automatically)', () => {
  const DESIGNS = require('../lib/dashboard/public/designs.js');
  for (const d of DESIGNS) assert.strictEqual(sanitizeDesign(d.id), d.id);
});

// ---- D100c: the viewer's saved theme is stamped too (no dark first paint for someone who chose light) -------------------------------------
test('injectDesign stamps a saved light | dark theme on the <html> tag, adds it when absent, and ignores anything else', () => {
  const html = '<html lang="en" data-theme="dark" data-design="console">';
  assert.match(injectDesign(html, 'console', 'light'), /data-theme="light"/);
  assert.match(injectDesign(html, 'console', 'dark'), /data-theme="dark"/);
  assert.match(injectDesign('<html lang="en">', 'orbit', 'light'), /<html lang="en" data-design="orbit" data-theme="light">/);
  for (const bad of [undefined, null, '', 'sepia', '"><script>alert(1)</script>']) {
    const out = injectDesign(html, 'console', bad);
    assert.match(out, /data-theme="dark"/, `the file's own theme stays for ${JSON.stringify(bad)}`);
    assert.ok(!out.includes('<script>'));
  }
});

test('the local hub stamps the project\'s saved theme on the served page (hub-server and the online relay both pass it)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const hub = fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard', 'hub-server.js'), 'utf8');
  assert.strictEqual((hub.match(/projectTheme\(root\)\)/g) || []).length, 2, 'the static route and the SPA fallback');
  const relay = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'app.js'), 'utf8');
  assert.match(relay, /injectDesign\(html, design, theme\)/);
  assert.match(relay, /theme = cfg && cfg\.theme/);
});

test('the hub landing page applies its saved theme from <head> (blocking, before the first paint), not from the script at the end of the body', () => {
  const fs = require('node:fs'), path = require('node:path');
  const pub = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
  const html = fs.readFileSync(path.join(pub, 'hub.html'), 'utf8');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<script src="\/theme-early\.js"><\/script>/);
  assert.ok(!/\sdefer|\sasync/.test(head.match(/<script src="\/theme-early\.js"[^>]*>/)[0]), 'blocking');
  const js = fs.readFileSync(path.join(pub, 'theme-early.js'), 'utf8');
  assert.match(js, /localStorage\.getItem\('spf-theme'\)/);
  assert.match(js, /setAttribute\('data-theme'/);
});
