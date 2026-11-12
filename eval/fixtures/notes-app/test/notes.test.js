'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../lib/notes');
const { createServer } = require('../server');

test('the store adds, lists and removes notes', () => {
  const s = createStore();
  const n = s.add({ title: 'milk' });
  assert.deepStrictEqual(s.list(), [{ id: n.id, title: 'milk', body: '' }]);
  assert.strictEqual(s.remove(n.id), true);
  assert.strictEqual(s.remove(n.id), false);
  assert.deepStrictEqual(s.list(), []);
});

test('a note needs a title', () => {
  assert.throws(() => createStore().add({ body: 'x' }), /title is required/);
});

test('the HTTP API creates and lists notes', async () => {
  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const created = await fetch(base + '/notes', { method: 'POST', body: JSON.stringify({ title: 'a', body: 'b' }) });
    assert.strictEqual(created.status, 201);
    const list = await (await fetch(base + '/notes')).json();
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].title, 'a');
  } finally {
    server.close();
  }
});
