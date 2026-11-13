'use strict';
// workflow.md as a graph (lib/flow/parse.js): the one-line steps gain optional annotation keys, and a file written
// before them still reads — and runs — as the same straight line.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseWorkflow, annotation, slug, layout, formatIssue } = require('../lib/flow/parse');
const engine = require('../lib/flow/engine');
const store = require('../lib/store');
const { tmpDir } = require('./helpers/tmp');

const parse = (...lines) => parseWorkflow(lines.join('\n'));
const byId = (r, id) => r.nodes.find((n) => n.id === id);

// The file the kit shipped before the graph existed (0.36): every line, as it was.
const OLD = `# Active workflow

- [x] Brainstorm {cap:intake skill:brainstorm}
- [x] Analysis {cap:analysis skill:analyze-requirements}
- [x] Spec {cap:intake skill:write-spec}
- [x] Plan {cap:planning skill:write-plan}
- [x] Develop {cap:implementation skill:implement}
- [x] Unit tests {cap:testing skill:write-tests}
- [ ] Integration tests (optional) {cap:testing skill:write-e2e-tests}
- [ ] End-to-end tests (optional) {cap:testing skill:write-e2e-tests}
- [x] Review {cap:quality skill:code-review}
`;

test('an old workflow.md reads unchanged: same steps, same order, no new constraint', () => {
  const r = parseWorkflow(OLD);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.deepStrictEqual(r.nodes.map((n) => [n.name, n.enabled, n.optional, n.cap, n.skill, n.policy]), [
    ['Brainstorm', true, false, 'intake', 'brainstorm', false], ['Analysis', true, false, 'analysis', 'analyze-requirements', false],
    ['Spec', true, false, 'intake', 'write-spec', false], ['Plan', true, false, 'planning', 'write-plan', false],
    ['Develop', true, false, 'implementation', 'implement', false], ['Unit tests', true, false, 'testing', 'write-tests', false],
    ['Integration tests', false, true, 'testing', 'write-e2e-tests', false], ['End-to-end tests', false, true, 'testing', 'write-e2e-tests', false],
    ['Review', true, false, 'quality', 'code-review', false],
  ]);
  for (const n of r.nodes) assert.deepStrictEqual([n.needs, n.when, n.required, n.gate, n.check, n.onReject, n.profile, n.max], [null, null, false, null, null, null, null, 3], n.name);
  assert.deepStrictEqual(r.nodes.map((n) => n.id), ['brainstorm', 'analysis', 'spec', 'plan', 'develop', 'unit-tests', 'integration-tests', 'end-to-end-tests', 'review']);
});

test('…and runs as the same straight line: each enabled step waits for the previous enabled one', () => {
  const r = parseWorkflow(OLD);
  const p = engine.plan(r.nodes, {}, { mode: 'autopilot' });
  assert.deepStrictEqual(p.active, ['brainstorm', 'analysis', 'spec', 'plan', 'develop', 'unit-tests', 'review']);
  assert.deepStrictEqual(p.deps, { brainstorm: [], analysis: ['brainstorm'], spec: ['analysis'], plan: ['spec'], develop: ['plan'], 'unit-tests': ['develop'], review: ['unit-tests'] });
  assert.deepStrictEqual(p.skipped.map((s) => [s.id, s.code]), [['integration-tests', 'disabled'], ['end-to-end-tests', 'disabled']]);
  assert.deepStrictEqual(Object.values(p.gates).filter(Boolean), [], 'no gate in autopilot');
});

test('every annotation key is read', () => {
  const r = parse(
    '- [x] Design {cap:design}',
    '- [x] Build {cap:implementation skill:implement}',
    '- [x] Check things (optional) {id:checks cap:testing skill:write-tests needs:Build,design when:size>=standard&&type!=docs required gate:user check:test on-reject:Build max:5 profile:build}',
  );
  assert.deepStrictEqual(r.errors, []);
  const n = byId(r, 'checks');
  assert.deepStrictEqual(
    { id: n.id, name: n.name, optional: n.optional, cap: n.cap, skill: n.skill, needs: n.needs, needsRaw: n.needsRaw, when: n.when, required: n.required, gate: n.gate, check: n.check, onReject: n.onReject, max: n.max, profile: n.profile, policy: n.policy, line: n.line },
    { id: 'checks', name: 'Check things', optional: true, cap: 'testing', skill: 'write-tests', needs: ['build', 'design'], needsRaw: ['Build', 'design'], when: 'size>=standard&&type!=docs', required: true, gate: 'user', check: 'test', onReject: 'build', max: 5, profile: 'build', policy: false, line: 3 });
});

test('policy and gate:policy are the same thing; a security step is gated by the engine, not by the file', () => {
  const r = parse('- [x] A {cap:x policy}', '- [x] B {cap:x gate:policy}', '- [x] C {cap:security}');
  assert.deepStrictEqual(r.nodes.map((n) => [n.policy, n.gate]), [[true, 'policy'], [true, 'policy'], [false, null]]);
  const p = engine.plan(r.nodes, {}, { mode: 'yolo' });
  assert.deepStrictEqual(p.gates, { a: 'policy', b: 'policy', c: 'policy' }, 'a policy gate holds in every mode, yolo included');
});

test('quoted values keep their spaces; needs resolve by id, by name, case-insensitively', () => {
  const r = parse('- [x] Unit tests {cap:testing}', '- [x] End-to-end tests {cap:testing}', '- [x] Review {cap:quality needs:"Unit tests,end-to-end TESTS"}', '- [x] Ship {cap:x needs:review,unit-tests}');
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(byId(r, 'review').needs, ['unit-tests', 'end-to-end-tests']);
  assert.deepStrictEqual(byId(r, 'ship').needs, ['review', 'unit-tests']);
  assert.deepStrictEqual(annotation('when:"size >= standard && type = new" cap:x').ann, { when: 'size >= standard && type = new', cap: 'x' });
  assert.deepStrictEqual(annotation('policy cap:a cap:b').ann, { policy: true, cap: 'a' }, 'first one wins, as before');
});

test('a `when` with spaces works when quoted, and is validated', () => {
  const r = parse('- [x] A {cap:x when:"size >= standard && type = new"}');
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.nodes[0].when, 'size >= standard && type = new');
});

test('unknown keys only warn (an old file with stray words still loads)', () => {
  const r = parse('- [x] A {cap:x skill:y frobnicate shiny:yes}');
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.warnings.length, 2);
  assert.ok(r.warnings.every((w) => w.line === 1 && /unknown annotation/.test(w.message)));
  assert.strictEqual(r.nodes[0].cap, 'x');
});

test('errors carry the line number of the step', () => {
  const r = parse('# title', '', '- [x] A {cap:x}', 'some prose', '- [x] B {cap:x needs:Nowhere gate:maybe check:magic max:0 profile:root when:size>>2}', '- [x] C {cap:x on-reject:Ghost}');
  const msgs = r.errors.map((e) => [e.line, e.step, e.message]);
  assert.ok(msgs.every(([l]) => l === 5 || l === 6));
  assert.ok(msgs.some(([l, s, m]) => l === 5 && s === 'B' && /needs "Nowhere": no such step/.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 5 && /gate must be user or policy, not "maybe"/.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 5 && /check must be test, health, artifact, not "magic"/.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 5 && /max must be a whole number from 1 to 20/.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 5 && /profile must be read, build, deliver/.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 5 && /^when: /.test(m)));
  assert.ok(msgs.some(([l, , m]) => l === 6 && /on-reject "Ghost": no such step/.test(m)));
  assert.strictEqual(formatIssue(r.errors[0]), `line ${r.errors[0].line} (${r.errors[0].step}): ${r.errors[0].message}`);
});

test('duplicate ids are an error (two steps named alike need an explicit id:)', () => {
  const r = parse('- [x] Tests {cap:testing}', '- [x] Tests {cap:testing}');
  assert.strictEqual(r.errors.length, 1);
  assert.deepStrictEqual([r.errors[0].line, /duplicate step id "tests" \(also line 1\)/.test(r.errors[0].message)], [2, true]);
  assert.deepStrictEqual(parse('- [x] Tests {cap:testing}', '- [x] Tests {cap:testing id:more-tests}').errors, []);
});

test('cycles are errors; an on-reject loop back is not a cycle', () => {
  const cyc = parse('- [x] A {cap:x needs:B}', '- [x] B {cap:x needs:A}');
  assert.strictEqual(cyc.errors.length, 1);
  assert.match(cyc.errors[0].message, /dependency cycle: a → b → a|dependency cycle: b → a → b/);
  assert.match(cyc.errors[0].message, /use on-reject for a loop back/);
  assert.match(parse('- [x] A {cap:x needs:A}').errors[0].message, /cannot need itself/);
  const longer = parse('- [x] A {cap:x needs:C}', '- [x] B {cap:x}', '- [x] C {cap:x needs:B}');
  assert.ok(longer.errors.some((e) => /dependency cycle/.test(e.message)));
  // the declared loop is fine
  const loop = parse('- [x] Build {cap:x}', '- [x] Review {cap:x on-reject:Build max:2}');
  assert.deepStrictEqual(loop.errors, []);
  assert.strictEqual(byId(loop, 'review').onReject, 'build');
  assert.strictEqual(byId(loop, 'review').max, 2);
});

test('on-reject must name a step this one depends on', () => {
  const r = parse('- [x] A {cap:x on-reject:B}', '- [x] B {cap:x}');
  assert.ok(r.errors.some((e) => e.line === 1 && /must be a step this one depends on/.test(e.message)));
  const side = parse('- [x] A {cap:x}', '- [x] B {cap:x needs:A}', '- [x] C {cap:x needs:A on-reject:B}');
  assert.ok(side.errors.some((e) => e.line === 3 && /must be a step this one depends on/.test(e.message)), 'a sibling is not upstream');
  assert.deepStrictEqual(parse('- [x] A {cap:x on-reject:A}').errors, [], 'retrying itself is allowed');
});

test('layout: a level per step, deepest dependency + 1; disabled steps keep their place', () => {
  const r = parse('- [x] A {cap:x}', '- [x] B {cap:x needs:A}', '- [ ] C {cap:x needs:A}', '- [x] D {cap:x needs:B,C}', '- [x] E {cap:x}');
  assert.deepStrictEqual(layout(r.nodes), { a: 0, b: 1, c: 1, d: 2, e: 3 });
});

test('slug: accents, case, symbols', () => {
  assert.strictEqual(slug('Unit tests'), 'unit-tests');
  assert.strictEqual(slug('Développement & Ré-vision!'), 'developpement-re-vision');
  assert.strictEqual(slug('  '), '');
  assert.strictEqual(parse('- [x] 🚀 {cap:x}').nodes[0].id, 'step-1', 'a name with no letters gets a positional id');
});

test('CRLF files and non-step lines are tolerated', () => {
  const r = parseWorkflow('# x\r\n\r\n- [x] A {cap:x}\r\n- [ ] B (optional) {cap:y}\r\n');
  assert.deepStrictEqual(r.nodes.map((n) => [n.name, n.enabled, n.optional]), [['A', true, false], ['B', false, true]]);
  assert.deepStrictEqual(parseWorkflow('').nodes, []);
  assert.deepStrictEqual(parseWorkflow(null).nodes, []);
});

test('store.readWorkflow / readWorkflowGraph: same steps, plus the graph; a broken file still lists its steps', () => {
  const d = tmpDir('stf-flowparse-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), '- [x] A {cap:x needs:Nope}\n- [x] B {cap:y when:size>=standard}\n');
  const steps = store.readWorkflow(d);
  assert.deepStrictEqual(steps.map((s) => s.name), ['A', 'B']);
  assert.strictEqual(steps[1].when, 'size>=standard');
  const g = store.readWorkflowGraph(d);
  assert.strictEqual(g.errors.length, 1);
  assert.strictEqual(g.errors[0].line, 1);
  assert.deepStrictEqual(store.readWorkflow(path.join(d, 'missing')), []);
});

test('the kit template parses clean and shows the intended graph', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'templates', 'workflow.md'), 'utf8');
  const r = parseWorkflow(text);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.deepStrictEqual(r.nodes.map((n) => n.id), ['brainstorm', 'analysis', 'spec', 'plan', 'develop', 'unit-tests', 'integration-tests', 'end-to-end-tests', 'security-review', 'review', 'deliver']);
  const n = (id) => byId(r, id);
  assert.strictEqual(n('plan').gate, 'user', 'the brief is validated before planning');
  assert.deepStrictEqual([n('unit-tests').check, n('unit-tests').required, n('unit-tests').needs], ['test', true, ['develop']]);
  assert.deepStrictEqual([n('review').onReject, n('review').max], ['develop', 3]);
  assert.deepStrictEqual(n('review').needs, ['unit-tests', 'integration-tests', 'end-to-end-tests', 'security-review']);
  assert.strictEqual(n('security-review').when, 'touches=auth|payment|secrets');
  assert.deepStrictEqual([n('deliver').enabled, n('deliver').cap, n('deliver').skill, n('deliver').when, n('deliver').gate, n('deliver').check, n('deliver').profile],
    [false, 'operations', 'deploy', 'target!=none', 'policy', 'health', 'deliver']);
});
