'use strict';
// The `when:` condition language of workflow steps (lib/flow/expr.js): tiny, safe, never evaluates anything.
const { test } = require('node:test');
const assert = require('node:assert');
const expr = require('../lib/flow/expr');

const F = (o) => expr.normalizeFacts(o).facts;
const ev = (text, facts) => expr.evaluate(text, F(facts));

test('= and != on a single value; alternatives with |', () => {
  assert.strictEqual(ev('type=bugfix', { type: 'bugfix' }).value, true);
  assert.strictEqual(ev('type=bugfix', { type: 'feature' }).value, false);
  assert.strictEqual(ev('type!=bugfix', { type: 'feature' }).value, true);
  assert.strictEqual(ev('type=new|feature', { type: 'feature' }).value, true);
  assert.strictEqual(ev('type=new|feature', { type: 'docs' }).value, false);
  assert.strictEqual(ev('type!=new|feature', { type: 'docs' }).value, true, '!= with alternatives: none of them');
  assert.strictEqual(ev('target!=none', { target: 'vps' }).value, true);
  assert.strictEqual(ev('target!=none', {}).value, false, 'nothing is delivered unless said so');
});

test('ordered facts: size and rigor compare by their order, not alphabetically', () => {
  assert.strictEqual(ev('size>=standard', { size: 'major' }).value, true);
  assert.strictEqual(ev('size>=standard', { size: 'standard' }).value, true);
  assert.strictEqual(ev('size>=standard', { size: 'quick' }).value, false);
  assert.strictEqual(ev('size<major', { size: 'quick' }).value, true);
  assert.strictEqual(ev('size>quick', { size: 'quick' }).value, false);
  assert.strictEqual(ev('size<=quick', { size: 'quick' }).value, true);
  assert.strictEqual(ev('rigor>=product', { rigor: 'critical' }).value, true);
  assert.strictEqual(ev('rigor>=product', { rigor: 'prototype' }).value, false);
});

test('touches is a list: = means contains any, != means contains none', () => {
  assert.strictEqual(ev('touches=auth|payment|secrets', { touches: ['ui', 'payment'] }).value, true);
  assert.strictEqual(ev('touches=auth|payment|secrets', { touches: ['ui'] }).value, false);
  assert.strictEqual(ev('touches=auth', {}).value, false, 'nothing known: not touched');
  assert.strictEqual(ev('touches!=auth', { touches: ['ui'] }).value, true);
  assert.strictEqual(ev('touches!=auth', { touches: ['auth'] }).value, false);
  assert.strictEqual(ev('touches=auth', { touches: 'auth,db' }).value, true, 'a string list is read too');
});

test('&& binds tighter than ||; spaces are allowed around operators', () => {
  const f = { size: 'quick', type: 'new', touches: ['db'] };
  assert.strictEqual(ev('size>=standard&&type=new', f).value, false);
  assert.strictEqual(ev('size>=standard&&type=new||touches=db', f).value, true);
  assert.strictEqual(ev('size >= standard && type = new', f).value, false);
  assert.strictEqual(ev('size = quick || size = major', f).value, true);
  assert.strictEqual(ev('type=new&&touches=db&&size=quick', f).value, true);
});

test('mode accepts the autonomy names; facts are case-insensitive', () => {
  assert.strictEqual(ev('mode=autopilot', { mode: 'autonomous' }).value, true);
  assert.strictEqual(ev('mode=manual', { mode: 'guided' }).value, true);
  assert.strictEqual(ev('mode=semi', { mode: 'Assisted' }).value, true);
  assert.strictEqual(ev('SIZE=Major', { size: 'MAJOR' }).value, true);
});

test('an unknown fact: the condition is false and a warning says so (parse and evaluate)', () => {
  const p = expr.parse('colour=red');
  assert.strictEqual(p.ok, true);
  assert.ok(p.warnings.some((w) => /unknown fact "colour"/.test(w)));
  const r = ev('colour=red', {});
  assert.strictEqual(r.value, false);
  assert.strictEqual(ev('colour!=red', {}).value, false, 'also false for != — an unknown fact never matches');
  assert.strictEqual(ev('colour=red||size=standard', {}).value, true, 'the other branch still counts');
});

test('an unknown VALUE of a known fact only warns', () => {
  const p = expr.parse('size=huge');
  assert.strictEqual(p.ok, true);
  assert.ok(p.warnings.some((w) => /"huge" is not a known size/.test(w)));
  assert.strictEqual(ev('size=huge', { size: 'major' }).value, false);
});

test('syntax errors come back as errors, never exceptions', () => {
  for (const bad of ['', '   ', 'size', '=standard', 'size>=', 'size==standard', 'size>=standard&&', '&&size=quick', 'size>=a|b', 'type>=new', 'touches>auth', 'size=st andard', 'size=a$b', 'size="x"']) {
    const p = expr.parse(bad);
    assert.strictEqual(p.ok, false, `"${bad}" should not parse`);
    assert.ok(p.error && typeof p.error === 'string');
    const r = expr.evaluate(bad, F({}));
    assert.strictEqual(r.value, false);
    assert.ok(r.errors.length >= 1);
  }
});

test('garbage in is safe: no throw, no evaluation of anything', () => {
  globalThis.__pwned = 0;
  const hostile = [
    'process.exit(1)', 'require("fs")', '(()=>{globalThis.__pwned=1})()', 'size=standard;globalThis.__pwned=1', '${globalThis.__pwned=1}',
    '`x`', 'constructor=constructor', '__proto__=x', 'size=__proto__', 'a'.repeat(100000), '&&||&&||', '|||', '\u0000\u0001', null, undefined, 42, {}, [], () => 1, 'type=' + '|a'.repeat(5000),
    Array.from({ length: 60 }, () => 'size=quick').join('&&'),
  ];
  for (const h of hostile) {
    let r;
    assert.doesNotThrow(() => { r = expr.evaluate(h, F({})); }, String(h).slice(0, 30));
    assert.strictEqual(typeof r.value, 'boolean');
    assert.doesNotThrow(() => expr.parse(h));
  }
  assert.strictEqual(globalThis.__pwned, 0);
  delete globalThis.__pwned;
  // facts that are garbage too
  assert.doesNotThrow(() => expr.evaluate('size>=standard', { size: {}, touches: 5 }));
  assert.doesNotThrow(() => expr.evaluate('size>=standard', null));
  assert.strictEqual(expr.evaluate('size>=standard', null).value, false);
});

test('a condition longer than the cap, or with too many parts, is refused', () => {
  assert.strictEqual(expr.parse('type=' + 'a'.repeat(expr.MAX_LENGTH)).ok, false);
  assert.strictEqual(expr.parse(Array.from({ length: 21 }, () => 'size=quick').join('||')).ok, false);
  assert.strictEqual(expr.parse(Array.from({ length: 20 }, () => 'size=quick').join('||')).ok, true);
});

test('`used` lists the facts a condition looked at, to explain a skip', () => {
  const r = ev('touches=auth&&size>=standard', { touches: ['ui'], size: 'quick' });
  assert.strictEqual(r.value, false);
  assert.deepStrictEqual(r.used.map(expr.describeFact), ['touches ui', 'size quick']);
  assert.strictEqual(expr.describeFact({ fact: 'touches', value: [] }), 'touches none');
});

test('normalizeFacts: defaults, aliases, unknown keys reported, the CLI text form', () => {
  assert.deepStrictEqual(expr.normalizeFacts({}).facts, { size: 'standard', type: 'feature', touches: [], target: 'none', rigor: 'product', mode: 'semi' });
  const n = expr.normalizeFacts('size=quick,type=bugfix,touches=auth|payment,colour=red,mode=guided');
  assert.deepStrictEqual(n.facts, { size: 'quick', type: 'bugfix', touches: ['auth', 'payment'], target: 'none', rigor: 'product', mode: 'manual' });
  assert.deepStrictEqual(n.unknown, ['colour']);
  assert.deepStrictEqual(expr.parseFactsArg('touches=auth,payment,size=major'), { touches: 'auth|payment', size: 'major' }, 'a bare segment continues the list');
  assert.deepStrictEqual(expr.parseFactsArg(''), {});
  assert.deepStrictEqual(expr.normalizeFacts({ size: '' }).facts.size, 'standard', 'an empty value keeps the default');
});
