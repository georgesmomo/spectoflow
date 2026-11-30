'use strict';
// `::spectoflow suggest {…}` (D98c): bounded, catalog-only, one JSON line — anything else stays text.
const { test } = require('node:test');
const assert = require('node:assert');
const suggest = require('../lib/suggest');
const ask = require('../lib/ask');

const line = (obj) => '::spectoflow suggest ' + JSON.stringify(obj);

test('a valid line becomes a card: the catalog id, its validated params, the entry\'s title', () => {
  const r = suggest.parseSuggestLine(line({ id: 'connect', params: { service: 'github' } }));
  assert.deepStrictEqual(r, { suggest: { id: 'connect', params: { service: 'github' }, title: 'Connect an account' } });
  assert.deepStrictEqual(suggest.parseSuggestLine(line({ id: 'spectoflow-version' })).suggest.params, {});
  assert.strictEqual(suggest.parseSuggestLine(line({ id: 'install-cli', params: { tool: 'vercel' } })).suggest.id, 'install-cli');
});

test('decoration an agent adds around a line is tolerated (a bullet, a quote marker, backticks)', () => {
  for (const pre of ['- ', '> ', '* ', '`', '  ']) {
    const r = suggest.parseSuggestLine(pre + line({ id: 'docker-start' }) + (pre === '`' ? '`' : ''));
    assert.ok(r && r.suggest && r.suggest.id === 'docker-start', JSON.stringify(pre));
  }
});

test('a line that is not a suggest line is not one; a broken one is an error, never a card', () => {
  for (const l of ['hello', 'run `gh auth login` please', '::spectoflow role=dev kind=status msg=x', '::spectoflow ask {"question":"x"}', 'gh auth login', '', null, undefined, 7]) assert.strictEqual(suggest.parseSuggestLine(l), null, String(l));
  for (const l of ['::spectoflow suggest', '::spectoflow suggest gh auth login', '::spectoflow suggest [1]', '::spectoflow suggest {bad json', '::spectoflow suggest "x"', '::spectoflow suggest null']) {
    const r = suggest.parseSuggestLine(l); assert.ok(r && r.error && !r.suggest, l);
  }
});

test('free text and shell syntax never become a card: only catalog ids with params that pass the catalog', () => {
  const bad = [
    { id: 'rm -rf /' }, { id: 'sh', params: { c: 'id' } }, { command: 'gh auth login' }, { id: 'connect', params: { service: 'github; id' } },
    { id: 'connect', params: { service: 'github', extra: 'x' } }, { id: 'install-cli', params: { tool: '$(id)' } }, { id: 'connect' }, { id: 'connect', params: [] },
    { id: 'connect', params: { service: 'github' }, argv: ['sh'] }, { id: 'constructor' }, { id: '__proto__' },
  ];
  for (const o of bad) { const r = suggest.parseSuggestLine(line(o)); assert.ok(r && r.error && !r.suggest, JSON.stringify(o)); }
});

test('bounds: an over-long line is refused before it is parsed', () => {
  const long = line({ id: 'deliver', params: { env: 'a' }, pad: 'x'.repeat(suggest.MAX_LINE * 3) });
  assert.ok(suggest.parseSuggestLine(long).error);
  const huge = '::spectoflow suggest {"id":"connect","params":{"service":"github"}}' + ' '.repeat(100000) + 'x';
  assert.ok(suggest.parseSuggestLine(huge) === null || suggest.parseSuggestLine(huge).error);
  assert.ok(suggest.MAX_LINE <= 1000);
});

test('the protocol note an agent started by the dashboard is given says how, and that anything else stays text', () => {
  assert.match(ask.PROTOCOL_NOTE, /::spectoflow suggest/);
  assert.match(ask.PROTOCOL_NOTE, /plain text to copy/);
  for (const id of ['install-cli', 'connect', 'docker-start']) assert.ok(suggest.NOTE.includes(id), id);
  assert.ok(ask.PROTOCOL_NOTE.length < 2400, 'the note stays short');
});
