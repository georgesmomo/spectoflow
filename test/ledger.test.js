'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const ledger = require('../lib/ledger');

const SPEC = '# Budget app\n\n## Goal\nTrack the household budget.\n\n## Decisions\n\n- D-001 Web app for the whole household (source: user, 2026-11-12)\n- D-002 Amounts are stored in cents (source: assumption, 2026-11-12)\n\n## Scope\nLater.\n';

test('parse: decisions, source, date, superseded and its replacement', () => {
  const text = '## Decisions\n- D-001 a (source: user, 2026-11-12)\n- ~~D-002 b (source: assumption, 2026-11-12)~~ → D-003\n- D-003 c (source: user, 2026-11-13)\nnot a decision\n';
  const { decisions, section } = ledger.parse(text);
  assert.deepStrictEqual(section, { head: 0, end: 6 });
  assert.deepStrictEqual(decisions.map((d) => [d.id, d.text, d.source, d.date, d.superseded, d.supersededBy]), [
    ['D-001', 'a', 'user', '2026-11-12', false, null],
    ['D-002', 'b', 'assumption', '2026-11-12', true, 'D-003'],
    ['D-003', 'c', 'user', '2026-11-13', false, null],
  ]);
  assert.deepStrictEqual(ledger.active(text).map((d) => d.id), ['D-001', 'D-003']);
});

test('nextId follows the highest id, struck-through ones included', () => {
  assert.strictEqual(ledger.nextId(''), 'D-001');
  assert.strictEqual(ledger.nextId(SPEC), 'D-003');
  assert.strictEqual(ledger.nextId('## Decisions\n- ~~D-007 x (source: user, 2026-01-01)~~ → D-008\n'), 'D-009');
});

test('append adds exactly one line at the end of the section — the rest is untouched', () => {
  const r = ledger.append(SPEC, { text: 'EUR and USD', source: 'user', date: '2026-11-13' });
  assert.strictEqual(r.id, 'D-003');
  assert.strictEqual(r.text, SPEC.replace('(source: assumption, 2026-11-12)\n', '(source: assumption, 2026-11-12)\n- D-003 EUR and USD (source: user, 2026-11-13)\n'));
});

test('append creates the section at the end when the spec has none, and under an empty one', () => {
  const a = ledger.append('# Spec\n\ntext\n', { text: 'first', date: '2026-11-12' });
  assert.strictEqual(a.text, '# Spec\n\ntext\n\n## Decisions\n\n- D-001 first (source: user, 2026-11-12)\n');
  assert.strictEqual(ledger.append('', { text: 'x', date: '2026-11-12' }).text, '## Decisions\n\n- D-001 x (source: user, 2026-11-12)\n');
  const b = ledger.append('# S\n\n## Decisions\n\n## Other\nz\n', { text: 'y', date: '2026-11-12' });
  assert.strictEqual(b.text, '# S\n\n## Decisions\n\n- D-001 y (source: user, 2026-11-12)\n\n## Other\nz\n');
});

test('supersede strikes the old line through, points to the new one, and appends it', () => {
  const r = ledger.supersede(SPEC, 'D-002', { text: 'Amounts are decimals', source: 'user', date: '2026-11-14' });
  assert.strictEqual(r.id, 'D-003'); assert.strictEqual(r.superseded, 'D-002');
  assert.ok(r.text.includes('- ~~D-002 Amounts are stored in cents (source: assumption, 2026-11-12)~~ → D-003\n- D-003 Amounts are decimals (source: user, 2026-11-14)\n'));
  assert.ok(r.text.includes('- D-001 Web app for the whole household (source: user, 2026-11-12)\n'), 'D-001 untouched');
  assert.deepStrictEqual(ledger.active(r.text).map((d) => d.id), ['D-001', 'D-003']);
  assert.throws(() => ledger.supersede(r.text, 'D-002', { text: 'again' }), /already superseded by D-003/);
  assert.throws(() => ledger.supersede(SPEC, 'D-099', { text: 'x' }), /No decision D-099/);
});

test('validation: text, source, date, and no marker injection', () => {
  assert.throws(() => ledger.append(SPEC, { text: '  ' }), /needs a text/);
  assert.throws(() => ledger.append(SPEC, { text: 'x', source: 'guess' }), /source is one of/);
  assert.throws(() => ledger.append(SPEC, { text: 'x', date: 'yesterday' }), /date/);
  assert.throws(() => ledger.append(SPEC, { text: 'x ~~y~~' }), /cannot contain/);
  const r = ledger.append(SPEC, { text: 'multi\n  line   text', date: '2026-11-12' });
  assert.ok(r.text.includes('- D-003 multi line text (source: user, 2026-11-12)\n'));
});

test('CRLF files stay CRLF, and a heading inside a code fence is not the section', () => {
  const crlf = SPEC.replace(/\n/g, '\r\n');
  const r = ledger.append(crlf, { text: 'x', date: '2026-11-12' });
  assert.ok(!/[^\r]\n/.test(r.text), 'no bare LF introduced');
  assert.ok(r.text.includes('(source: assumption, 2026-11-12)\r\n- D-003 x (source: user, 2026-11-12)\r\n'));
  const s = ledger.supersede(crlf, 'D-001', { text: 'y', date: '2026-11-12' });
  assert.ok(!/[^\r]\n/.test(s.text));
  const fenced = '# S\n\n```md\n## Decisions\n- D-009 fake (source: user, 2026-01-01)\n```\n';
  assert.strictEqual(ledger.parse(fenced).section, null);
  assert.strictEqual(ledger.nextId(fenced), 'D-001');
});
