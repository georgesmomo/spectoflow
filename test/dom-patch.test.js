'use strict';
// D91 — the heart of the "no more blinking" fix, run in a real browser (headless Chrome, when this machine has one; skipped otherwise):
// merging a rebuilt subtree into the live page leaves what did not change EXACTLY as it was (same nodes, no DOM mutation at all),
// updates text in place, and never keeps a stale click handler.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

const PATCH = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public', 'dom-patch.js');
const CHROME = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find((b) => spawnSync(b, ['--version'], { stdio: 'ignore' }).status === 0);

const PAGE = `<!doctype html><html><body><div id="live"></div><script src="file://${PATCH}"></script><script>
const out = {};
const live = document.getElementById('live');
const build = (opts) => {
  const box = document.createElement('div');
  const list = document.createElement('ul');
  [['a', 'alpha'], ['b', 'beta'], ['c', 'gamma']].forEach(([id, text]) => {
    const li = document.createElement('li'); li.dataset.id = id; li.className = 'row';
    const name = document.createElement('span'); name.className = 'name'; name.textContent = text; li.append(name);
    const bar = document.createElement('i'); bar.className = 'bar'; bar.style.width = (id === opts.grow ? opts.pct : 50) + '%'; li.append(bar);
    list.append(li);
  });
  const btn = document.createElement('button'); btn.textContent = opts.label || 'Go'; btn.addEventListener('click', () => { window.clicked = opts.who; });
  box.append(list, btn);
  return box;
};
const patchInto = (opts) => { const twin = document.createElement('div'); twin.append(...build(opts).childNodes); patchKids(live, twin); };
patchInto({ who: 'first' });                       // the first build fills the page
const nodes = [...live.querySelectorAll('li')], button = live.querySelector('button');
const mo = new MutationObserver(() => {}); mo.observe(live, { childList: true, subtree: true, attributes: true, characterData: true });

patchInto({ who: 'second' });                      // identical markup, new closure
out.identical = mo.takeRecords().length;
out.sameNodes = [...live.querySelectorAll('li')].every((n, i) => n === nodes[i]) && live.querySelector('button') === button;

patchInto({ who: 'third', grow: 'b', pct: 80 });   // one bar grows
const recs = mo.takeRecords();
out.changeRecords = recs.length;
out.changeOnlyInRowB = recs.every((r) => r.target.closest('li') && r.target.closest('li').dataset.id === 'b');
out.siblingsKept = [...live.querySelectorAll('li')].every((n, i) => n === nodes[i]);
out.barWidth = live.querySelector('li[data-id="b"] .bar').style.width;

patchInto({ who: 'fourth', label: 'Run' });        // the button's text changes: it is replaced, with ITS handler
out.buttonReplaced = live.querySelector('button') !== button;
live.querySelector('button').click();
out.handler = window.clicked;
out.labelNow = live.querySelector('button').textContent;
document.body.setAttribute('data-result', JSON.stringify(out));
</script></body></html>`;

test('patchKids: no change, no mutation; one change, one mutation; no stale handler', { skip: CHROME ? false : 'no Chrome on this machine' }, () => {
  const dir = tmpDir('stf-patch-');
  const page = path.join(dir, 'page.html');
  fs.writeFileSync(page, PAGE);
  const r = spawnSync(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${path.join(dir, 'profile')}`, '--allow-file-access-from-files', '--virtual-time-budget=2000', '--dump-dom', `file://${page}`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...(os.tmpdir().length > 40 ? { TMPDIR: '/tmp' } : {}) } }); // Chrome puts a unix socket under TMPDIR: a long one is refused
  const m = String(r.stdout).match(/data-result="([^"]*)"/);
  assert.ok(m, `the page did not report: ${String(r.stderr).slice(0, 300)}`);
  const out = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.strictEqual(out.identical, 0, 'identical markup touches nothing');
  assert.strictEqual(out.sameNodes, true, 'and keeps the very same nodes');
  assert.ok(out.changeRecords > 0 && out.changeOnlyInRowB, 'a change touches only the row it is in');
  assert.strictEqual(out.siblingsKept, true, 'the other rows are the same nodes (animations, scroll and hover survive)');
  assert.strictEqual(out.barWidth, '80%');
  assert.strictEqual(out.buttonReplaced, true, 'a button that differs is replaced, never patched in place');
  assert.strictEqual(out.handler, 'fourth', 'the click runs the NEW handler');
  assert.strictEqual(out.labelNow, 'Run');
});
