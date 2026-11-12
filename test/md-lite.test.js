'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mdLite, escHtml, safeUrl } = require('../lib/dashboard/public/md-lite.js');

// Every <a ...> the renderer produced must be exactly: href="<safe>" target="_blank" rel="noopener noreferrer".
const anchors = (html) => [...html.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
const wellFormed = (a) => /^<a href="[^"<>]*" target="_blank" rel="noopener noreferrer">$/.test(a);
// No tag other than the ones mdLite itself writes, and no attribute outside href/target/rel.
const onlyOurTags = (html) => [...html.matchAll(/<\/?([a-z0-9]+)/gi)].every((m) => ['p', 'ul', 'li', 'a', 'code', 'pre', 'strong', 'h1', 'h2', 'h3'].includes(m[1].toLowerCase()));

test('E1: raw HTML is escaped, never rendered', () => {
  const html = mdLite('<img src=x onerror=alert(1)> and <script>alert(1)</script> & "quoted" \'single\'');
  assert.ok(!/<img|<script/i.test(html));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(onlyOurTags(html));
  assert.strictEqual(escHtml('"\'<&>'), '&quot;&#39;&lt;&amp;&gt;');
});

test('E1: a link URL cannot break out of the href attribute', () => {
  for (const md of [
    '[x](https://a.com/"onmouseover="alert(1))',
    '[x](https://a.com/\'onmouseover=\'alert(1))',
    'https://a.com/"onmouseover="alert(1)',
    '[x](https://a.com/><img src=x onerror=alert(1)>)',
    'see https://a.com/<script>alert(1)</script>',
  ]) {
    const html = mdLite(md);
    assert.ok(anchors(html).every(wellFormed), md + ' -> ' + html);
    assert.ok(!/ on\w+=/i.test(html.replace(/&quot;|&#39;/g, '')) || anchors(html).every(wellFormed), md);
    assert.ok(!/<img|<script/i.test(html), md);
  }
});

test('E1: only http, https, mailto and relative URLs become links', () => {
  const href = (md) => (anchors(mdLite(md))[0] || '').replace(/^<a href="/, '').replace(/".*$/, '') || null;
  assert.strictEqual(href('[a](https://example.com/p?q=1&r=2)'), 'https://example.com/p?q=1&amp;r=2');
  assert.strictEqual(href('[a](http://example.com)'), 'http://example.com');
  assert.strictEqual(href('[a](mailto:me@example.com)'), 'mailto:me@example.com');
  assert.strictEqual(href('[a](docs/guide.md)'), 'docs/guide.md');
  assert.strictEqual(href('[a](/specs/a.md)'), '/specs/a.md');
  assert.strictEqual(href('[a](#section)'), '#section');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd',
    '//evil.example/x', '\u0001javascript:alert(1)', 'java\u0000script:alert(1)']) {
    const html = mdLite(`[click](${bad.replace(/ /g, '%20')})`);
    assert.deepStrictEqual(anchors(html), [], JSON.stringify(bad) + ' -> ' + html);
    assert.match(html, /click/);
  }
  assert.strictEqual(safeUrl('javascript:alert(1)'), null);
  assert.strictEqual(safeUrl('\u0001javascript:alert(1)'), null);
});

test('E1: every link opens with rel="noopener noreferrer", bare URLs included', () => {
  const html = mdLite('[a](https://a.example) and https://b.example/path and `https://c.example`');
  const as = anchors(html);
  assert.strictEqual(as.length, 2);
  assert.ok(as.every(wellFormed));
  assert.match(html, /<code>https:\/\/c\.example<\/code>/, 'a code span is left alone');
});

test('mdLite keeps the ordinary subset working: headings, lists, bold, code, front-matter', () => {
  const html = mdLite('---\nname: x\n---\n# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n\n```\n<b>raw</b>\n```\n');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<pre><code>&lt;b&gt;raw&lt;\/b&gt;<\/code><\/pre>/);
  assert.ok(!/name: x/.test(html));
  assert.strictEqual(mdLite(''), '<pre>(empty file)</pre>');
});

test('the dashboard page loads md-lite.js before app.js, and app.js no longer carries its own renderer', () => {
  const pub = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
  const index = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.ok(index.indexOf('/md-lite.js') > -1 && index.indexOf('/md-lite.js') < index.indexOf('/app.js'));
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  assert.ok(!/^function mdLite/m.test(app) && !/^function escHtml/m.test(app));
});
