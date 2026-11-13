'use strict';
// The structured-question protocol (lib/ask.js): one JSON line on an agent's output, bounded and normalised, and an answer
// built only from option ids and words.
const { test } = require('node:test');
const assert = require('node:assert');
const ask = require('../lib/ask');

const line = (o) => '::spectoflow ask ' + JSON.stringify(o);

test('a well-formed ask line becomes a clean question: options numbered, the recommended one first', () => {
  const r = ask.parseAskLine(line({ id: 'Currency', question: 'One currency or several?', options: [
    { label: 'EUR only', description: 'simplest' }, { label: 'EUR and USD', recommended: true }, 'Anything else' ], multi: false, allowOther: true, ledger: 'Currency handling', spec: 'specs/budget.md', role: 'intake' }));
  assert.ok(r.ask);
  assert.strictEqual(r.ask.id, 'currency');
  assert.strictEqual(r.ask.question, 'One currency or several?');
  assert.deepStrictEqual(r.ask.options.map((o) => o.label), ['EUR and USD', 'EUR only', 'Anything else'], 'recommended first, the rest in the agent\'s order');
  assert.deepStrictEqual(r.ask.options.map((o) => o.id), ['o2', 'o1', 'o3'], 'ids are the agent\'s positions, stable');
  assert.strictEqual(r.ask.options[0].recommended, true);
  assert.strictEqual(r.ask.options[1].description, 'simplest');
  assert.strictEqual(r.ask.multi, false);
  assert.strictEqual(r.ask.allowOther, true);
  assert.strictEqual(r.ask.ledger, 'Currency handling');
  assert.strictEqual(r.ask.spec, 'specs/budget.md');
  assert.strictEqual(r.ask.role, 'intake');
});

test('the decoration agents put around a line is tolerated; anything that is not an ask line is left alone', () => {
  const q = JSON.stringify({ question: 'Web or mobile?' });
  for (const l of [`::spectoflow ask ${q}`, `  ::spectoflow ask ${q}  `, `> ::spectoflow ask ${q}`, `- ::spectoflow ask ${q}`, '`::spectoflow ask ' + q + '`', `**::spectoflow ask ${q}**`.replace(/\*\*$/, '')]) {
    assert.strictEqual(ask.parseAskLine(l).ask.question, 'Web or mobile?', l);
  }
  for (const l of ['::spectoflow role=intake kind=question msg=Web or mobile?', 'plain text', '', '::spectoflow asking {}', 'see ::spectoflow ask {"question":"x"}']) assert.strictEqual(ask.parseAskLine(l), null, l);
});

test('a broken ask line is an error, never a half question', () => {
  assert.ok(ask.parseAskLine('::spectoflow ask {"question": "unterminated').error);
  assert.ok(ask.parseAskLine('::spectoflow ask what now?').error);
  assert.ok(ask.parseAskLine('::spectoflow ask {"options":[{"label":"a"}]}').error, 'no question');
  assert.ok(ask.parseAskLine('::spectoflow ask {"question":"   "}').error);
  assert.ok(ask.parseAskLine('::spectoflow ask [1,2]').error);
});

test('everything is bounded: control characters, long text, too many options, duplicates, several recommended', () => {
  const r = ask.normalizeAsk({
    id: '../../etc/passwd', question: 'Q\u0000\u001b[31m' + 'x'.repeat(2000),
    options: Array.from({ length: 20 }, (_, i) => ({ label: i % 2 ? `Option ${i}` : `option ${i - 1}`, description: 'd'.repeat(1000), recommended: true })),
    role: 'In Take!', spec: 's'.repeat(500), ledger: 'l'.repeat(500),
  });
  assert.ok(r.question.length <= 600 && !/[\u0000\u001b]/.test(r.question));
  assert.ok(r.options.length <= 8);
  assert.ok(r.options.every((o) => o.label.length <= 80 && (o.description || '').length <= 240));
  assert.strictEqual(new Set(r.options.map((o) => o.label.toLowerCase())).size, r.options.length, 'no duplicate labels');
  assert.strictEqual(r.options.filter((o) => o.recommended).length, 1, 'one recommended answer for a single choice');
  assert.match(r.id, /^[a-z0-9-]{1,40}$/);
  assert.strictEqual(r.role, 'in-take');
  assert.ok(r.spec.length <= 200 && r.ledger.length <= 120);
});

test('multi keeps every recommended option; a question without options can only be answered in words', () => {
  const m = ask.normalizeAsk({ question: 'Which features?', multi: true, options: [{ label: 'a' }, { label: 'b', recommended: true }, { label: 'c', recommended: true }] });
  assert.strictEqual(m.multi, true);
  assert.deepStrictEqual(m.options.map((o) => o.label), ['b', 'c', 'a']);
  const one = ask.normalizeAsk({ question: 'x', multi: true, options: [{ label: 'only' }] });
  assert.strictEqual(one.multi, false, 'multi needs at least two options');
  const free = ask.normalizeAsk({ question: 'Name?', allowOther: false });
  assert.deepStrictEqual(free.options, []);
  assert.strictEqual(free.allowOther, true, 'with nothing to pick, the words are the answer');
  const closed = ask.normalizeAsk({ question: 'Pick', options: ['a', 'b'], allowOther: false });
  assert.strictEqual(closed.allowOther, false);
});

test('plainAsk makes a free-text question of a plain final "?" line', () => {
  const p = ask.plainAsk('Which database should it use?', 'spec-1');
  assert.deepStrictEqual(p.options, []);
  assert.strictEqual(p.allowOther, true);
  assert.match(p.id, /^plain-spec-1$/);
});

test('an answer is built from option ids and words — a made-up id, two picks on a single choice, or words where none are allowed are refused', () => {
  const a = ask.normalizeAsk({ question: 'DB?', options: [{ label: 'SQLite' }, { label: 'Postgres', recommended: true }], ledger: 'Database' });
  assert.deepStrictEqual(ask.answerFrom(a, { selected: ['o1'] }), { text: 'SQLite', labels: ['SQLite'], other: '', decided: false });
  assert.strictEqual(ask.answerFrom(a, { other: 'MariaDB, I already run it' }).text, 'MariaDB, I already run it');
  assert.strictEqual(ask.answerFrom(a, { selected: 'o2' }).text, 'Postgres', 'a lone id as a string works');
  assert.throws(() => ask.answerFrom(a, { selected: ['o9'] }), /Unknown option/);
  assert.throws(() => ask.answerFrom(a, { selected: ['o1', 'o2'] }), /Pick one/);
  assert.throws(() => ask.answerFrom(a, {}), /Pick an option or write an answer/);
  assert.throws(() => ask.answerFrom(a, { selected: [], other: '   ' }), /Pick an option/);
  const closed = ask.normalizeAsk({ question: 'DB?', options: ['a', 'b'], allowOther: false });
  assert.throws(() => ask.answerFrom(closed, { other: 'c' }), /only takes one of the options/);
  const m = ask.normalizeAsk({ question: 'F?', multi: true, options: ['a', 'b', 'c'] });
  assert.strictEqual(ask.answerFrom(m, { selected: ['o1', 'o3'], other: 'and d' }).text, 'a; c; and d');
  assert.strictEqual(ask.answerFrom(a, { decide: true }).decided, true);
  assert.match(ask.answerFrom(a, { decide: true }).text, /You decide/);
  assert.ok(ask.answerFrom(a, { other: 'x'.repeat(5000) }).text.length <= 2000);
});

test('the ledger text: "<topic>: <answer>", the question as the topic when the agent said true, nothing when the agent was left to decide', () => {
  const a = ask.normalizeAsk({ question: 'Which database should it use?', options: ['SQLite', 'Postgres'], ledger: 'Database' });
  assert.strictEqual(ask.decisionText(a, ask.answerFrom(a, { selected: ['o2'] })), 'Database: Postgres');
  const t = ask.normalizeAsk({ question: 'Which database should it use?', options: ['SQLite'], ledger: true });
  assert.strictEqual(ask.decisionText(t, ask.answerFrom(t, { selected: ['o1'] })), 'Which database should it use: SQLite');
  assert.strictEqual(ask.decisionText(a, ask.answerFrom(a, { decide: true })), null);
  const none = ask.normalizeAsk({ question: 'x?', options: ['a'] });
  assert.strictEqual(ask.decisionText(none, ask.answerFrom(none, { selected: ['o1'] })), null);
});

test('normalising twice changes nothing (the question passes through the runner, the orchestrator and the engine)', () => {
  const once = ask.normalizeAsk({ question: 'DB?', options: [{ label: 'SQLite' }, { label: 'Postgres', recommended: true }, { label: 'Other' }], ledger: 'Database' });
  assert.deepStrictEqual(once.options.map((o) => o.id), ['o2', 'o1', 'o3']);
  assert.deepStrictEqual(ask.normalizeAsk(once), once);
  assert.deepStrictEqual(ask.normalizeAsk(ask.normalizeAsk(once)), once);
});

test('the brain and the clarify skill teach the line — and the example in the skill is a line the parser accepts', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const brain = fs.readFileSync(path.join(__dirname, '..', 'templates', 'SPECTOFLOW.md'), 'utf8');
  const skill = fs.readFileSync(path.join(__dirname, '..', 'templates', 'skills', 'clarify', 'SKILL.md'), 'utf8');
  assert.ok(Buffer.byteLength(brain) <= 12000, 'the brain stays under its cap');
  assert.match(brain, /::spectoflow ask \{/);
  assert.match(brain, /dashboard writes the `ledger` decision itself/);
  const example = skill.split('\n').find((l) => /^\s*::spectoflow ask \{/.test(l));
  assert.ok(example, 'the skill shows the line');
  const r = ask.parseAskLine(example);
  assert.ok(r.ask, JSON.stringify(r));
  assert.strictEqual(r.ask.options[0].recommended, true);
  assert.strictEqual(r.ask.ledger, 'Currency handling');
  assert.match(skill, /do not write it yourself/);
});

test('the note every dashboard-started agent gets names the line, the JSON fields and the ledger', () => {
  assert.match(ask.PROTOCOL_NOTE, /::spectoflow ask \{/);
  for (const w of ['question', 'options', 'recommended', 'multi', 'allowOther', 'ledger', 'single-line']) assert.ok(ask.PROTOCOL_NOTE.includes(w), w);
});
