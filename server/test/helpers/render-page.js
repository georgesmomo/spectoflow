'use strict';
/*
 * Runs a served page's inline script against a minimal fake DOM and returns everything it wrote into the page (every
 * element's innerHTML / textContent). This is how the escaping tests check the thing that matters — what a hostile string
 * looks like AFTER the page's own code has rendered it — rather than grepping the source for an `esc(` call.
 *
 * `responses(url, opts)` answers each fetch the script makes (an object → 200 JSON; { status, body } for others).
 * The script's own `load()` is awaited once more after boot so the test sees the finished render.
 */
const vm = require('node:vm');

function makeElement(id) {
  const el = { id, _html: '', textContent: '', value: '', checked: false, disabled: false, style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, querySelector: () => makeElement('q'), querySelectorAll: () => [] };
  Object.defineProperty(el, 'innerHTML', { get: () => el._html, set: (v) => { el._html = String(v); } });
  return el;
}

async function renderPage({ html, pathname = '/', responses, loadArgs = [] }) {
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  if (!m) throw new Error('no inline script in the page');
  const elements = new Map();
  const get = (id) => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const requests = [];
  const ctx = {
    document: { getElementById: get, querySelector: () => makeElement('q'), querySelectorAll: () => [], addEventListener() {} },
    location: { pathname, origin: 'http://localhost', href: '' },
    window: { confirm: () => true },
    CSS: { escape: (s) => String(s) },
    console,
    fetch: async (url, opts) => {
      requests.push({ url, opts });
      const r = responses(url, opts);
      const status = r && r.status ? r.status : 200;
      const body = r && r.status ? r.body : r;
      return { ok: status < 400, status, json: async () => body };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(m[1], ctx);
  await vm.runInContext(`load(${loadArgs.map((a) => JSON.stringify(a)).join(',')})`, ctx);
  const all = [...elements.values()];
  return { elements, requests, html: all.map((e) => e._html).join('\n'), text: all.map((e) => e.textContent).join('\n'), el: get };
}

module.exports = { renderPage };
