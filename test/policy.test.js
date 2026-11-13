'use strict';
// Machine-checked policy (D87): the rules block of policy.md — parsing, matching, paths — and what the flow engine does with it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../lib/policy');
const expr = require('../lib/flow/expr');
const engine = require('../lib/flow/engine');
const { parseWorkflow } = require('../lib/flow/parse');
const { tmpDir } = require('./helpers/tmp');

const block = (...lines) => '# Policy\n\nprose the agent reads\n\n```policy\n' + lines.join('\n') + '\n```\n';
const rules = (...lines) => { const r = policy.parse(block(...lines)); assert.deepStrictEqual(r.errors, []); return r.rules; };

test('a policy.md with no ```policy block has no rules and no errors — prose-only keeps working as it did', () => {
  const prose = fs.readFileSync(path.join(__dirname, '..', 'templates', 'policy.md'), 'utf8').split('## Rules the engine checks')[0];
  assert.ok(prose.includes('Production deployment'), 'the prose part is what is left');
  assert.deepStrictEqual(policy.parse(prose), { rules: [], errors: [], warnings: [] });
  assert.deepStrictEqual(policy.parse(''), { rules: [], errors: [], warnings: [] });
  // a block of another language is not ours
  assert.deepStrictEqual(policy.parse('```js\n- gate on:x=1\n```').rules, []);
});

test('the shipped policy.md parses cleanly and carries the four default rules', () => {
  const r = policy.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', 'policy.md'), 'utf8'));
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.rules.map((x) => x.kind), ['gate', 'require', 'signoff', 'forbid']);
  assert.ok(r.rules[3].paths.includes('.github/workflows/**') && r.rules[3].paths.includes('.env'));
});

test('rules: kinds, keys, quoted values, comments, lists of paths', () => {
  const r = rules(
    '# a comment',
    '',
    '- gate    on:profile=deliver when:"target=vps|platform && mode!=manual" reason:"Remote delivery, no exceptions"',
    '- require on:cap=security when:touches=auth|payment|secrets',
    '- signoff on:cap=quality when:rigor=critical',
    '- forbid  path:".github/workflows/**",".env*"  reason:"people only" id:no-ci',
    '- forbid  path:secrets/',
    '- limit   files:40',
  );
  assert.deepStrictEqual(r.map((x) => x.kind), ['gate', 'require', 'signoff', 'forbid', 'forbid', 'limit']);
  assert.strictEqual(r[0].reason, 'Remote delivery, no exceptions');
  assert.strictEqual(r[0].when, 'target=vps|platform && mode!=manual');
  assert.deepStrictEqual(r[3].paths, ['.github/workflows/**', '.env*']);
  assert.strictEqual(r[3].id, 'no-ci');
  assert.strictEqual(r[5].max, 40);
  assert.deepStrictEqual(r.map((x) => x.line), [8, 9, 10, 11, 12, 13], 'line numbers of the file are kept');
});

test('a rule that cannot be read is an error with its line number — never silently dropped', () => {
  const text = block('- gate on:profile=deliver', '- bogus on:x=1', '- gate on:nope=1', '- gate when:size>=huge', 'gate no dash', '- require', '- forbid', '- forbid path:../x', '- limit files:0', '- limit files:abc', '- gate color:red', '- gate on:cap=security stray');
  const r = policy.parse(text);
  assert.strictEqual(r.rules.length, 1, 'only the first gate is good');
  const byLine = Object.fromEntries(r.errors.map((e) => [e.line, e.message]));
  assert.match(byLine[9], /"huge" is not a known size/, 'a value that is not known would make the rule silently false: refused');
  assert.match(byLine[7], /unknown rule "bogus"/);
  assert.match(byLine[8], /unknown fact "nope"/, 'a fact that does not exist would make the rule silently false: refused');
  assert.match(byLine[10], /starts with "- "/);
  assert.match(byLine[11], /require needs on:/);
  assert.match(byLine[12], /forbid needs path:/);
  assert.match(byLine[13], /must not contain "\.\."/);
  assert.match(byLine[14], /limit needs files:/);
  assert.match(byLine[15], /limit needs files:/);
  assert.match(byLine[16], /unknown key "color"/);
  assert.match(byLine[17], /cannot read "stray"/);
  assert.match(policy.problemsText(r), /line 7: unknown rule "bogus"/);
  assert.strictEqual(policy.problemsText({ errors: [] }), null);
});

test('load: a missing file is "no rules"; a file with a bad rule carries its errors', () => {
  const root = tmpDir('stf-policy-');
  assert.deepStrictEqual(policy.load(root), { exists: false, file: path.join(root, '.spectoflow', 'policy.md'), rules: [], errors: [], warnings: [] });
  fs.mkdirSync(path.join(root, '.spectoflow'));
  fs.writeFileSync(path.join(root, '.spectoflow', 'policy.md'), block('- gate on:cap=ops', '- nope'));
  const p = policy.load(root);
  assert.strictEqual(p.exists, true);
  assert.strictEqual(p.rules.length, 1);
  assert.strictEqual(p.errors.length, 1);
});

test('globs: gitignore-like — no slash = any depth, a slash anchors, ** crosses folders, trailing / = everything inside, case-insensitive', () => {
  const m = (p, g, rel) => policy.matchPath(p, g, rel);
  assert.ok(m('.env', ['.env*']) && m('config/.env.local', ['.env*']) && m('.ENV', ['.env*']));
  assert.ok(!m('src/environment.js', ['.env*']));
  assert.ok(m('.github/workflows/ci.yml', ['.github/workflows/**']) && m('.github/workflows/a/b.yml', ['.github/workflows/**']));
  assert.ok(!m('x/.github/workflows/ci.yml', ['.github/workflows/**']), 'a pattern with a slash is anchored');
  assert.ok(m('a/b/key.pem', ['*.pem']) && m('key.pem', ['**/*.pem']));
  assert.ok(m('secrets/prod.json', ['secrets/']) && !m('secretsx/prod.json', ['secrets/']));
  assert.ok(m('.spectoflow/policy.md', ['.spectoflow/policy.md']));
  assert.ok(m('apps/web/.env', ['/.env'], 'apps/web') && !m('apps/web/.env', ['/.env'], ''), 'read relative to the project when it sits in a sub-folder');
  assert.ok(m('a/b.js', ['a/?.js']) && !m('a/bc.js', ['a/?.js']));
  assert.ok(m('a.b+c(d).js', ['a.b+c(d).js']), 'regex characters in a pattern are literal');
});

test('forNode / unmet: `on` picks steps, `when` picks tasks', () => {
  const rs = rules(
    '- gate on:profile=deliver when:target=vps reason:"remote"',
    '- require on:cap=security when:touches=auth',
    '- signoff on:cap=quality when:rigor=critical',
  );
  const nodes = parseWorkflow([
    '- [x] Develop {cap:implementation}',
    '- [ ] Security review {cap:security skill:security-review}',
    '- [x] Review {cap:quality}',
    '- [x] Deliver {cap:operations skill:deploy profile:deliver}',
  ].join('\n')).nodes;
  const f = (o) => expr.normalizeFacts(o).facts;
  const hit = (n, o) => policy.forNode(rs, nodes.find((x) => x.name === n), f(o));
  assert.deepStrictEqual(hit('Deliver', { target: 'vps' }).gate, ['remote']);
  assert.deepStrictEqual(hit('Deliver', { target: 'local' }).gate, []);
  assert.deepStrictEqual(hit('Develop', { target: 'vps' }).gate, []);
  assert.strictEqual(hit('Security review', { touches: 'auth' }).require.length, 1);
  assert.strictEqual(hit('Security review', { touches: 'ui' }).require.length, 0);
  assert.strictEqual(hit('Review', { rigor: 'critical' }).signoff.length, 1);
  assert.strictEqual(policy.unmet(rs, nodes, f({ touches: 'auth' })).length, 0);
  const noSec = nodes.filter((n) => n.cap !== 'security');
  assert.match(policy.unmet(rs, noSec, f({ touches: 'auth' }))[0].message, /policy requires a step matching "cap=security".*but workflow\.md has none/);
  assert.strictEqual(policy.unmet(rs, noSec, f({ touches: 'ui' })).length, 0, 'only when the task condition holds');
});

test('violations: forbidden paths (rule + built-in policy file), the file limit, project-relative reading', () => {
  const rs = rules('- forbid path:".github/workflows/**",".env*" reason:"people only"', '- limit files:2', '- forbid path:vendor/ when:rigor=critical');
  const facts = expr.normalizeFacts({}).facts;
  const v = policy.violations(rs, facts, ['src/a.js', '.env', '.github/workflows/ci.yml', '.spectoflow/policy.md', 'vendor/x.js']);
  assert.deepStrictEqual(v.map((x) => [x.code, x.path]).sort(), [['forbidden-path', '.env'], ['forbidden-path', '.github/workflows/ci.yml'], ['forbidden-path', '.spectoflow/policy.md'], ['too-many-files', null]].sort());
  assert.match(v.find((x) => x.path === '.env').message, /\.env is forbidden for agent writes — people only \(policy\.md line \d+\)/);
  assert.ok(!v.some((x) => x.path === 'vendor/x.js'), 'a rule with a `when` that does not hold does not apply');
  const crit = policy.violations(rs, expr.normalizeFacts({ rigor: 'critical' }).facts, ['vendor/x.js']);
  assert.strictEqual(crit.length, 1);
  assert.deepStrictEqual(policy.violations(rs, facts, ['src/a.js', 'src/b.js']), []);
  assert.strictEqual(policy.violations([], facts, ['.spectoflow/policy.md']).length, 1, 'the policy file is protected even with no rules at all');
  assert.match(policy.summarize(v), /^policy: .*(\+\d+ more)?/);
  const mono = policy.violations(rs, facts, ['apps/web/.env'], { projectRel: 'apps/web' });
  assert.strictEqual(mono.length, 1);
});

test('promptNote: only when the project has rules of its own; says what is forbidden', () => {
  const facts = expr.normalizeFacts({}).facts;
  assert.strictEqual(policy.promptNote([], facts), '', 'the built-in protection is enforced without a word');
  const note = policy.promptNote(rules('- forbid path:".env*"', '- limit files:5'), facts);
  assert.match(note, /do not write .*\.env\*/);
  assert.match(note, /change at most 5 files/);
});

// ---- the engine --------------------------------------------------------------------------------------------------------------

const WF = [
  '- [x] Plan {cap:planning}',
  '- [x] Develop {cap:implementation}',
  '- [ ] Security review (optional) {cap:security skill:security-review needs:Develop when:touches=auth|payment|secrets}',
  '- [x] Review {cap:quality needs:"Develop,Security review" optional}',
  '- [x] Deliver {cap:operations skill:deploy profile:deliver when:target!=none}',
].join('\n');
const nodes = () => parseWorkflow(WF).nodes;

test('engine: a policy gate asks in every mode — yolo included (mode is not policy)', () => {
  const rs = rules('- gate on:profile=deliver when:target=vps reason:"remote delivery"');
  for (const mode of ['semi', 'autopilot', 'yolo']) {
    const { state } = engine.create(nodes(), { facts: { target: 'vps' }, mode, policy: rs });
    const d = state.nodes.deliver;
    assert.strictEqual(d.gateEff, 'policy', mode);
    assert.match(d.policyWhy.gate[0], /remote delivery/);
  }
  // without the rule, yolo asks nothing for Deliver (its own annotation has no gate here)
  const none = engine.create(nodes(), { facts: { target: 'vps' }, mode: 'yolo', policy: [] }).state;
  assert.strictEqual(none.nodes.deliver.gateEff, null);
  // the rule does not apply to a local delivery
  const local = engine.create(nodes(), { facts: { target: 'local' }, mode: 'yolo', policy: rs }).state;
  assert.strictEqual(local.nodes.deliver.gateEff, null);
});

test('engine: begin on a policy-gated step waits, and says why', () => {
  const rs = rules('- gate on:profile=deliver reason:"remote delivery"');
  let s = engine.create(nodes(), { facts: { target: 'vps' }, mode: 'yolo', policy: rs }).state;
  for (const id of ['plan', 'develop', 'review']) { s = engine.begin(s, id).state; s = engine.complete(s, id, { ok: true, summary: 'x' }).state; }
  const b = engine.begin(s, 'deliver');
  assert.strictEqual(b.awaiting, true);
  assert.strictEqual(b.state.nodes.deliver.state, 'awaiting_approval');
  assert.match(b.state.nodes.deliver.reason, /^policy gate: remote delivery/);
});

test('engine: `require` runs a step that is switched off, and its `when` cannot skip it', () => {
  const rs = rules('- require on:cap=security when:touches=auth reason:"sensitive area"');
  const off = engine.create(nodes(), { facts: { touches: 'ui' }, policy: rs }).state;
  assert.strictEqual(off.nodes['security-review'].state, 'skipped', 'condition not met: skipped as before (and it is switched off)');
  const on = engine.create(nodes(), { facts: { touches: 'auth' }, policy: rs }).state;
  const sec = on.nodes['security-review'];
  assert.notStrictEqual(sec.state, 'skipped');
  assert.strictEqual(sec.forced, true, 'switched off in workflow.md, on by policy');
  assert.strictEqual(sec.mustRun, true);
  assert.strictEqual(sec.gateEff, 'policy', 'and a security step is a policy gate by itself');
  // a step enabled with a `when` that is not met is kept by `require`'s own condition only: here the rule says the same thing
  const nodes2 = parseWorkflow(WF.replace('- [ ] Security review (optional)', '- [x] Security review (optional)')).nodes;
  const strictOff = engine.create(nodes2, { facts: { touches: 'payment' }, policy: rules('- require on:cap=security when:touches=payment') }).state;
  assert.notStrictEqual(strictOff.nodes['security-review'].state, 'skipped');
});

test('engine: a `require` rule that picks no step leaves the run `unmet` in the state', () => {
  const rs = rules('- require on:cap=security when:touches=auth');
  const noSec = parseWorkflow(WF.split('\n').filter((l) => !/Security review/.test(l)).join('\n')).nodes;
  const s = engine.create(noSec, { facts: { touches: 'auth' }, policy: rs }).state;
  assert.strictEqual(s.policy.unmet.length, 1);
  assert.match(s.policy.unmet[0].message, /workflow\.md has none/);
  assert.strictEqual(engine.create(noSec, { facts: { touches: 'ui' }, policy: rs }).state.policy.unmet.length, 0);
});

test('engine: `signoff` holds a finished step until the user signs it off — in every mode — and a decline cancels', () => {
  const rs = rules('- signoff on:cap=quality reason:"a person signs the review off"');
  for (const mode of ['semi', 'yolo']) {
    let s = engine.create(nodes(), { facts: {}, mode, policy: rs }).state;
    for (const id of ['plan', 'develop']) { s = engine.begin(s, id).state; s = engine.complete(s, id, { ok: true, summary: 'x' }).state; }
    s = engine.begin(s, 'review').state;
    const c = engine.complete(s, 'review', { ok: true, summary: 'looks fine', artifacts: ['a.md'] });
    const n = c.state.nodes.review;
    assert.strictEqual(n.state, 'awaiting_approval', mode);
    assert.strictEqual(n.stage, 'signoff');
    assert.match(n.reason, /^waiting for your sign-off: a person signs the review off/);
    assert.strictEqual(n.summary, 'looks fine', 'what it reported is kept for the person who signs');
    assert.strictEqual(c.state.status, 'awaiting_approval');
    assert.ok(c.events.some((e) => e.type === 'awaiting_approval' && e.stage === 'signoff'));
    assert.strictEqual(engine.next(c.state).ready.length, 0, 'nothing downstream starts before the sign-off');
    // the sign-off
    const ok = engine.approve(c.state, 'review', 'approve', 'agreed');
    assert.strictEqual(ok.state.nodes.review.state, 'done');
    assert.strictEqual(ok.state.nodes.review.signedOff, true);
    assert.deepStrictEqual(ok.events.map((e) => e.type), ['approved', 'done']);
    assert.strictEqual(ok.state.status, 'done', 'Security review and Deliver are skipped for these facts: the sign-off was the last thing');
    // a decline
    const no = engine.approve(c.state, 'review', 'cancel');
    assert.strictEqual(no.state.status, 'cancelled');
    assert.strictEqual(no.state.nodes.review.skip.reason, 'sign-off declined');
  }
});

test('engine: a step sent back after a sign-off needs a new sign-off; an interrupted run keeps waiting for it', () => {
  const rs = rules('- signoff on:cap=quality');
  let s = engine.create(nodes(), { facts: {}, policy: rs }).state;
  for (const id of ['plan', 'develop']) { s = engine.begin(s, id).state; s = engine.complete(s, id, { ok: true }).state; }
  s = engine.begin(s, 'review').state;
  s = engine.complete(s, 'review', { ok: true }).state;
  // the run is interrupted while the sign-off is pending: nothing was running, so nothing is lost or re-run
  const i = engine.interrupt(s, 'restart').state;
  assert.strictEqual(i.nodes.review.state, 'awaiting_approval');
  const r = engine.resume(i).state;
  assert.strictEqual(r.nodes.review.state, 'awaiting_approval');
  assert.strictEqual(r.status, 'awaiting_approval');
  assert.strictEqual(engine.approve(r, 'review').state.nodes.review.state, 'done');
});

test('engine: the rules live in the run state — editing policy.md mid-run does not relax this run, and a replan keeps them', () => {
  const rs = rules('- gate on:profile=deliver reason:"remote"');
  const { state } = engine.create(nodes(), { facts: { target: 'vps' }, mode: 'yolo', policy: rs });
  assert.strictEqual(state.policy.rules.length, 1);
  const re = engine.replan(state, { target: 'local' });
  assert.strictEqual(re.state.nodes.deliver.gateEff, 'policy', 'the rule has no `when`: still a gate after the facts changed');
  const re2 = engine.replan(state, { touches: ['auth'] });
  assert.strictEqual(re2.state.policy.rules.length, 1);
});

test('deliverGate: which gate rules ask before `spectoflow deliver` goes to an environment', () => {
  const root = tmpDir('stf-policy-del-');
  fs.mkdirSync(path.join(root, '.spectoflow'));
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'yolo' }));
  assert.deepStrictEqual(policy.deliverGate(root, { name: 'vps', type: 'ssh' }), [], 'no policy, nothing to ask');
  fs.writeFileSync(path.join(root, '.spectoflow', 'policy.md'), block('- gate on:profile=deliver when:target=vps reason:"remote servers need a person"'));
  assert.deepStrictEqual(policy.deliverGate(root, { name: 'vps', type: 'ssh' }), ['remote servers need a person'], 'asked in yolo too');
  assert.deepStrictEqual(policy.deliverGate(root, { name: 'local', type: 'compose' }), []);
  fs.writeFileSync(path.join(root, '.spectoflow', 'policy.md'), block('- nonsense'));
  assert.deepStrictEqual(policy.deliverGate(root, { name: 'vps', type: 'ssh' }), [], 'an unreadable policy refuses runs elsewhere; it does not invent gates here');
});
