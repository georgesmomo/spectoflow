'use strict';
// D96b — a step added to the run in progress, when the request really needs work no step covers (a research phase, say).
// Engine: a pure insert that rewires the needs and never touches the past. Service: config guards (dynamicSteps, maxAddedSteps), the capability / skill
// check, `--keep` into workflow.md, workflow sync keeps the step. CLI: `spectoflow flow add-step`, `next` says it once.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const engine = require('../lib/flow/engine');
const parse = require('../lib/flow/parse');
const cli = require('../lib/flow/cli');
const flow = require('../lib/flow');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const LINE = [
  '- [x] Brainstorm {cap:intake skill:clarify}',
  '- [x] Spec {cap:intake skill:write-spec}',
  '- [x] Develop {cap:implementation skill:implement}',
  '- [x] Review {cap:quality skill:code-review}',
].join('\n');
const GRAPH = [
  '- [x] Develop {cap:implementation skill:implement}',
  '- [x] Unit tests {cap:testing skill:write-tests needs:Develop}',
  '- [x] Integration tests {cap:testing skill:write-e2e-tests needs:Develop}',
  '- [x] Review {cap:quality skill:code-review needs:"Unit tests,Integration tests"}',
].join('\n');
const fresh = (text, opts = {}) => engine.create(parse.parseWorkflow(text).nodes, { runId: 'r1', driver: 'agent', request: 'x', facts: {}, ...opts }).state;
const doneOf = (s, id) => { let r = engine.begin(s, id); r = engine.complete(r.state, id, { ok: true, summary: 'ok' }); return r.state; };
const why = 'the request needs a real look at prior art';

// ---- the engine --------------------------------------------------------------------------------------------------------

test('addStep: by default right before the next step not started — the edges are rewired and the past is untouched', () => {
  let s = fresh(LINE);
  s = doneOf(s, 'brainstorm');
  const r = engine.addStep(s, { name: 'Research', reason: why, by: { agent: 'claude-code', label: 'Claude Code', model: 'm' } });
  assert.deepStrictEqual(r.state.order, ['brainstorm', 'research', 'spec', 'develop', 'review']);
  assert.deepStrictEqual(r.state.nodes.research.deps, ['brainstorm']);
  assert.deepStrictEqual(r.state.nodes.spec.deps, ['research'], 'what followed Brainstorm now follows Research');
  assert.deepStrictEqual(engine.next(r.state).ready.map((x) => x.id), ['research']);
  assert.strictEqual(r.state.nodes.brainstorm.state, 'done');
  assert.strictEqual(r.node.added.reason, why);
  assert.strictEqual(r.node.added.by.label, 'Claude Code');
  assert.ok(r.node.added.at);
  assert.deepStrictEqual(r.events.filter((e) => e.type === 'step-added').map((e) => [e.node, e.note, e.before]), [['research', why, 'Spec']]);
  assert.strictEqual(s.order.length, 4, 'the input state is untouched');
  // it runs like any step, and the run completes through it
  let t = doneOf(r.state, 'research');
  for (const id of ['spec', 'develop', 'review']) t = doneOf(t, id);
  assert.strictEqual(t.status, 'done');
});

test('addStep: --after and --before follow a step that names what it waits for', () => {
  const s = fresh(GRAPH);
  const after = engine.addStep(s, { name: 'Perf check', reason: why, after: 'Unit tests' });
  assert.deepStrictEqual(after.state.nodes['perf-check'].deps, ['unit-tests']);
  assert.deepStrictEqual(after.state.nodes.review.needs, ['perf-check', 'integration-tests'], 'Review waited for Unit tests: it waits for the new step');
  assert.deepStrictEqual(after.state.nodes['integration-tests'].needs, ['develop'], 'a step that did not wait for it is left alone');
  assert.deepStrictEqual(after.state.order, ['develop', 'unit-tests', 'perf-check', 'integration-tests', 'review']);
  const before = engine.addStep(s, { name: 'Threat model', reason: why, before: 'review' });
  assert.deepStrictEqual(before.state.nodes['threat-model'].needs, ['unit-tests', 'integration-tests']);
  assert.deepStrictEqual(before.state.nodes.review.needs, ['threat-model']);
  assert.deepStrictEqual(before.state.nodes.review.deps, ['threat-model']);
  const first = engine.addStep(s, { name: 'Research', reason: why, before: 'develop' });
  assert.deepStrictEqual(engine.next(first.state).ready.map((x) => x.id), ['research'], 'a step added before the first one starts the run');
  assert.deepStrictEqual(first.state.nodes.develop.deps, ['research']);
});

test('addStep: nothing is started or finished behind the new step', () => {
  let s = fresh(LINE);
  s = doneOf(s, 'brainstorm');
  assert.throws(() => engine.addStep(s, { name: 'Late', reason: why, before: 'brainstorm' }), (e) => e.code === 'too-late' && /Brainstorm.*done/.test(e.message));
  const running = engine.begin(s, 'spec').state;
  assert.throws(() => engine.addStep(running, { name: 'Late', reason: why, before: 'spec' }), (e) => e.code === 'too-late');
  // after the step in flight is fine: it is the future
  const ok = engine.addStep(running, { name: 'Late', reason: why, after: 'spec' });
  assert.deepStrictEqual(ok.state.order, ['brainstorm', 'spec', 'late', 'develop', 'review']);
  assert.strictEqual(ok.state.nodes.spec.state, 'running');
  assert.deepStrictEqual(ok.state.nodes.develop.deps, ['late']);
});

test('addStep: refusals — a finished run, the limit, a step that exists, an unknown step, no reason, both positions', () => {
  const s = fresh(LINE);
  const code = (spec, st = s) => { try { engine.addStep(st, spec); } catch (e) { return e.code; } return null; };
  assert.strictEqual(code({ name: 'Research', reason: why }), null);
  assert.strictEqual(code({ name: 'Spec', reason: why }), 'step-exists');
  assert.strictEqual(code({ name: 'my spec!', reason: why, cap: 'intake', skill: 'write-spec' }), 'step-exists', 'same capability and skill as a step of the run');
  assert.strictEqual(code({ name: 'Research', reason: why, after: 'nope' }), 'no-such-step');
  assert.strictEqual(code({ name: 'Research', reason: why, before: 'nope' }), 'no-such-step');
  assert.strictEqual(code({ name: 'Research', reason: '' }), 'bad-step');
  assert.strictEqual(code({ name: 'Research', reason: 'because' }), 'bad-step');
  assert.strictEqual(code({ name: '!!!', reason: why }), 'bad-step');
  assert.strictEqual(code({ name: 'Research', reason: why, after: 'spec', before: 'develop' }), 'bad-step');
  assert.strictEqual(code({ name: 'Research', reason: why, max: 0 }), 'added-steps-limit');
  const one = engine.addStep(s, { name: 'Research', reason: why, max: 1 }).state;
  assert.strictEqual(code({ name: 'Another', reason: why, max: 1 }, one), 'added-steps-limit');
  assert.strictEqual(code({ name: 'Another', reason: why, max: 2 }, one), null);
  let end = s;
  for (const id of ['brainstorm', 'spec', 'develop', 'review']) end = doneOf(end, id);
  assert.strictEqual(code({ name: 'Research', reason: why }, end), 'run-finished');
  assert.strictEqual(code({ name: 'Research', reason: why }, engine.abort(s, 'stop').state), 'run-finished');
});

test('addStep: the policy the run started with applies to the new step (a gate holds it, in every mode)', () => {
  const parsed = require('../lib/policy').parse('```policy\n- gate on:step=research reason:"research needs a person"\n```');
  assert.deepStrictEqual(parsed.errors || [], []);
  const s = engine.begin(fresh(LINE, { policy: parsed.rules, mode: 'yolo' }), 'brainstorm').state;
  const r = engine.addStep(s, { name: 'Research', reason: why });
  assert.strictEqual(engine.gateOf(r.state, 'research'), 'policy');
  const b = engine.begin(engine.complete(r.state, 'brainstorm', { ok: true, summary: 'ok' }).state, 'research');
  assert.strictEqual(b.state.nodes.research.state, 'awaiting_approval');
  assert.strictEqual(b.awaiting, true);
});

test('syncWorkflow and replan leave an added step alone (it is not in workflow.md)', () => {
  let s = fresh(LINE);
  s = engine.addStep(s, { name: 'Research', reason: why }).state;
  const nodes = parse.parseWorkflow(LINE.replace('- [x] Review', '- [ ] Review')).nodes;
  const sy = engine.syncWorkflow(s, nodes);
  assert.strictEqual(sy.state.nodes.research.state, 'pending');
  assert.ok(sy.state.order.includes('research'));
  assert.strictEqual(sy.state.nodes.review.state, 'skipped', 'the file change was followed');
  const rp = engine.replan(s, { size: 'major' }, { nodes });
  assert.ok(rp.state.order.includes('research') && rp.state.nodes.research.state === 'pending');
});

// ---- the service and the CLI -------------------------------------------------------------------------------------------

function project(config = {}, workflow) {
  const d = tmpDir('stf-addstep-');
  const r = spawnSync('node', [BIN, 'init', d, '--agent=claude'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: tmpDir('stf-addstep-home-'), NO_COLOR: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), ...config }, null, 2) + '\n');
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  return d;
}
async function sf(d, args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const FACTS = ['--facts', 'size=standard,type=feature'];

test('flow add-step: refused with no run, with no reason, and with a clear code in --json', async () => {
  const d = project();
  const none = await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--json']);
  assert.strictEqual(none.code, 1);
  assert.deepStrictEqual([none.json().ok, none.json().refused], [false, 'no-run']);
  await sf(d, ['next', 'a feature', ...FACTS]);
  const noReason = await sf(d, ['flow', 'add-step', 'Research', '--json']);
  assert.strictEqual(noReason.code, 1);
  assert.strictEqual(noReason.json().refused, 'bad-step');
  const noName = await sf(d, ['flow', 'add-step', '--reason', why]);
  assert.strictEqual(noName.code, 1);
  assert.match(noName.out, /which step\?/);
});

test('flow add-step: a free step is added, `next` hands it out and says it to the user ONCE, the run completes through it', async () => {
  const d = project();
  const first = (await sf(d, ['next', 'a CSV export for invoices', ...FACTS, '--json'])).json();
  const runId = first.run.runId;
  assert.deepStrictEqual(first.ready, ['brainstorm']);
  assert.ok(!first.addedSteps);
  const r = await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--by', 'claude-code', '--model', 'sonnet', '--json']);
  assert.strictEqual(r.code, 0, r.out);
  const j = r.json();
  assert.deepStrictEqual([j.ok, j.step, j.name, j.before], [true, 'research', 'Research', 'spec']);
  assert.match(j.say, /I added a step to this run: Research — the request needs a real look at prior art\./);
  assert.ok(flow.runs.log(d, runId, { limit: 50 }).some((e) => e.type === 'step-added' && e.node === 'research' && e.note === why));
  // Brainstorm is in flight: Research waits for it
  await sf(d, ['done', 'brainstorm', '--summary', 'brief ok']);
  const n1 = (await sf(d, ['next', '--json'])).json();
  assert.deepStrictEqual(n1.ready, ['research']);
  assert.strictEqual(n1.addedSteps.length, 1);
  assert.strictEqual(n1.addedSteps[0].step, 'research');
  assert.match(n1.addedSteps[0].say, /I added a step/);
  const step = n1.run.steps.find((x) => x.id === 'research');
  assert.strictEqual(step.added.reason, why);
  assert.strictEqual(step.agent, null);
  assert.ok(!step.unresolved, 'a free step has no persona to resolve, and that is not an error');
  const text = (await sf(d, ['next'])).out;
  assert.ok(!/A step was added to this run/.test(text), 'said once');
  // the first plain-text `next` after adding says it
  const d2 = project();
  await sf(d2, ['next', 'a CSV export', ...FACTS]);
  await sf(d2, ['flow', 'add-step', 'Research', '--reason', why]);
  const t1 = (await sf(d2, ['next'])).out;
  assert.match(t1, /A step was added to this run — tell the user/);
  assert.match(t1, /I added a step to this run: Research/);
  await sf(d2, ['done', 'brainstorm', '--summary', 'ok']);
  const t2 = (await sf(d2, ['next'])).out;
  assert.ok(!/A step was added to this run/.test(t2), 'said once');
  assert.match(t2, /free step: no persona, no skill/);
  assert.match(t2, /added to this run( by [A-Za-z ]+)?: the request needs/);
  // it completes like any other
  await sf(d, ['done', 'research', '--summary', 'looked at three libraries']);
  const view = flow.view(d, flow.load(d, runId));
  assert.strictEqual(view.steps.find((x) => x.id === 'research').state, 'done');
});

test('flow add-step: a kit capability and skill resolve to a persona; an unknown one is refused with the list', async () => {
  const d = project();
  await sf(d, ['next', 'a feature', ...FACTS]);
  const bad = await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--cap', 'astrology', '--json']);
  assert.strictEqual(bad.code, 1);
  assert.strictEqual(bad.json().refused, 'unknown-capability');
  assert.match(bad.json().reason, /known: .*intake/);
  const badSkill = await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--skill', 'no-such-skill', '--json']);
  assert.strictEqual(badSkill.json().refused, 'unknown-skill');
  const ok = await sf(d, ['flow', 'add-step', 'Requirements study', '--reason', why, '--cap', 'intake', '--skill', 'clarify', '--json']);
  assert.strictEqual(ok.code, 1, 'the run has Brainstorm with the same capability and skill: enable it, do not add another');
  assert.strictEqual(ok.json().refused, 'step-exists');
  const fine = await sf(d, ['flow', 'add-step', 'Docs pass', '--reason', why, '--cap', 'intake', '--skill', 'write-spec', '--after', 'brainstorm', '--json']);
  assert.strictEqual(fine.json().refused, 'step-exists', 'Spec has write-spec');
  const free = await sf(d, ['flow', 'add-step', 'Docs pass', '--reason', why, '--cap', 'planning', '--json']);
  assert.strictEqual(free.code, 0, free.out);
  const next = (await sf(d, ['next', '--json'])).json();
  const st = next.run.steps.find((x) => x.id === 'docs-pass');
  assert.ok(st.agent, 'its capability gives it a persona');
});

test('config guards: dynamicSteps false refuses; maxAddedSteps caps; both can be raised by the owner', async () => {
  const off = project({ dynamicSteps: false });
  await sf(off, ['next', 'a feature', ...FACTS]);
  const r = await sf(off, ['flow', 'add-step', 'Research', '--reason', why, '--json']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json().refused, 'dynamic-steps-off');
  const capped = project({ maxAddedSteps: 1 });
  await sf(capped, ['next', 'a feature', ...FACTS]);
  assert.strictEqual((await sf(capped, ['flow', 'add-step', 'Research', '--reason', why])).code, 0);
  const second = await sf(capped, ['flow', 'add-step', 'Prototype', '--reason', why, '--json']);
  assert.strictEqual(second.json().refused, 'added-steps-limit');
  assert.deepStrictEqual(flow.dynamicSettings(project({ maxAddedSteps: 99 })), { enabled: true, max: 2 }, 'out of range = the default');
  assert.deepStrictEqual(flow.dynamicSettings(project({ maxAddedSteps: 0 })), { enabled: true, max: 0 });
  assert.deepStrictEqual(flow.dynamicSettings(project()), { enabled: true, max: 2 });
  const zero = project({ maxAddedSteps: 0 });
  await sf(zero, ['next', 'a feature', ...FACTS]);
  assert.strictEqual((await sf(zero, ['flow', 'add-step', 'Research', '--reason', why, '--json'])).json().refused, 'added-steps-limit');
});

test('--keep writes one line into workflow.md, in place; without it workflow.md is untouched; a run started later has the step', async () => {
  const d = project();
  const wf = path.join(d, '.spectoflow', 'workflow.md');
  const before = fs.readFileSync(wf, 'utf8');
  await sf(d, ['next', 'a feature', ...FACTS]);
  await sf(d, ['flow', 'add-step', 'Research', '--reason', why]);
  assert.strictEqual(fs.readFileSync(wf, 'utf8'), before, 'without --keep the step lives in this run only');
  await sf(d, ['flow', 'abort']);
  await sf(d, ['next', 'a feature', ...FACTS]);
  assert.ok(!flow.load(d, flow.active(d, 'agent').id).order.includes('research'));
  const k = await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--keep', '--json']);
  assert.strictEqual(k.code, 0, k.out);
  assert.strictEqual(k.json().kept, true);
  const after = fs.readFileSync(wf, 'utf8');
  assert.strictEqual(after.split('\n').length, before.split('\n').length + 1);
  const g = parse.parseWorkflow(after);
  assert.deepStrictEqual(g.errors, []);
  const names = g.nodes.map((n) => n.name);
  assert.deepStrictEqual([names.indexOf('Research') > names.indexOf('Brainstorm'), names.indexOf('Research') < names.indexOf('Spec')], [true, true], 'in place: before the step that follows it');
  assert.match(after, /- \[x\] Research \(optional\)\n/);
  // the run keeps ONE Research (sync does not duplicate it), and a new run has it from the file
  await sf(d, ['next']);
  assert.strictEqual(flow.load(d, flow.active(d, 'agent').id).order.filter((x) => x === 'research').length, 1);
  await sf(d, ['flow', 'abort']);
  const fresh2 = (await sf(d, ['next', 'another feature', ...FACTS, '--json'])).json();
  assert.ok(fresh2.run.steps.some((x) => x.id === 'research' && !x.added), 'a step of the file, not an added one');
});

test('--keep next to a step that names what it waits for: the file is rewired like the run, and still reads back valid', async () => {
  const d = project({}, GRAPH + '\n');
  const wf = path.join(d, '.spectoflow', 'workflow.md');
  await sf(d, ['next', 'a feature', ...FACTS]);
  const r = await sf(d, ['flow', 'add-step', 'Threat model', '--reason', why, '--before', 'review', '--keep', '--json']);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(r.json().kept, true);
  const g = parse.parseWorkflow(fs.readFileSync(wf, 'utf8'));
  assert.deepStrictEqual(g.errors, []);
  const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.deepStrictEqual(byId['threat-model'].needs, ['unit-tests', 'integration-tests']);
  assert.deepStrictEqual(byId.review.needs, ['threat-model']);
  const st = flow.load(d, flow.active(d, 'agent').id);
  assert.deepStrictEqual(st.nodes.review.needs, ['threat-model'], 'the run and the file agree');
});

test('--keep is skipped (and said) when the step is already in workflow.md or the file is broken', () => {
  const d = project({}, LINE + '\n');
  flow.startRun(d, { request: 'x', facts: 'size=standard,type=feature' });
  const rec = flow.active(d, 'agent');
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), LINE + '\n- [x] Broken {needs:Nowhere}\n');
  const r = flow.addStep(d, rec.id, { name: 'Research', reason: why, keep: true });
  assert.strictEqual(r.kept.kept, false);
  assert.match(r.kept.why, /problems/);
});

test('the run view, the overview and the orchestration carry `added` for the dashboard', async () => {
  const d = project();
  await sf(d, ['next', 'a feature', ...FACTS]);
  await sf(d, ['flow', 'add-step', 'Research', '--reason', why, '--by', 'claude-code']);
  const rec = flow.active(d, 'agent');
  const st = flow.load(d, rec.id);
  const ov = flow.overview(d).run;
  assert.ok(ov.order.includes('research'));
  assert.strictEqual(ov.nodes.research.added.reason, why);
  assert.strictEqual(ov.nodes.research.added.by.label, 'Claude Code');
  assert.strictEqual(ov.nodes.brainstorm.added, undefined);
  assert.strictEqual(flow.orchestration(st).steps.find((x) => x.id === 'research').added, true);
  assert.ok(ov.log.some((e) => e.type === 'step-added' && e.node === 'research'));
});

test('the governance keys of config.json include the two new ones: an agent cannot raise its own limit', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'run-guard.js'), 'utf8');
  assert.match(src, /'dynamicSteps'/);
  assert.match(src, /'maxAddedSteps'/);
});

// ---- the dashboard ------------------------------------------------------------------------------------------------------

const vm = require('node:vm');
const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const readPub = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const dict = (() => { const ctx = {}; vm.createContext(ctx); vm.runInContext(readPub('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx); return ctx.I18N; })();
const KEYS = ['wf.added', 'wf.addedTip', 'sd.addedWhy', 'sd.addedBy', 'sd.addedNote', 'sd.freeStep'];

test('the added-step strings exist once per language, with the same {placeholders}, and French keeps its accents', () => {
  const src = readPub('i18n.js');
  for (const k of KEYS) {
    assert.strictEqual((src.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} defined once per language`);
    for (const l of ['en', 'fr', 'es', 'de', 'pt', 'it']) {
      assert.ok(typeof dict[l][k] === 'string' && dict[l][k].length, `${l}.${k}`);
      assert.strictEqual([...dict[l][k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).join(), [...dict.en[k].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).join());
    }
  }
  assert.match(dict.fr['sd.addedNote'], /n’existe que dans ce run/);
  assert.match(dict.fr['wf.addedTip'], /Ajoutée pendant ce run — elle n’est pas/);
  for (const f of ['flow-view.js', 'app.js']) for (const m of readPub(f).matchAll(/\bt\('((?:wf\.added|wf\.addedTip|sd\.added\w*|sd\.freeStep))'/g)) assert.ok(m[1] in dict.en, m[1]);
});

test('the Board strip shows an added step where the run has it, with its badge; the run plan and the drawer carry the reason', () => {
  const ctx = { module: { exports: {} }, setInterval() {}, document: { documentElement: {} }, window: {}, Notification: undefined, SpectoStats: {} };
  ctx.P = { workflow: [{ id: 'brainstorm', name: 'Brainstorm', enabled: true }, { id: 'spec', name: 'Spec', enabled: true }, { id: 'develop', name: 'Develop', enabled: true }] };
  vm.createContext(ctx);
  vm.runInContext(readPub('flow-view.js'), ctx);
  const { fvStripSteps } = ctx.module.exports;
  assert.deepStrictEqual(fvStripSteps(null).map((s) => s.id), ['brainstorm', 'spec', 'develop']);
  const run = { order: ['brainstorm', 'research', 'spec', 'develop', 'checklist'], nodes: { brainstorm: { name: 'Brainstorm' }, research: { name: 'Research', added: { reason: 'prior art' } }, spec: { name: 'Spec' }, develop: { name: 'Develop' }, checklist: { name: 'Checklist', added: { reason: 'r' } } } };
  const out = fvStripSteps(run);
  assert.deepStrictEqual(out.map((s) => s.id), ['brainstorm', 'research', 'spec', 'develop', 'checklist']);
  assert.deepStrictEqual(out.filter((s) => s.added).map((s) => s.name), ['Research', 'Checklist']);
  assert.strictEqual(ctx.P.workflow.length, 3, 'the workflow list itself is not changed');
  const fv = readPub('flow-view.js'), app = readPub('app.js');
  assert.match(fv, /t\('wf\.added'\)/);
  assert.match(fv, /t\('sd\.addedWhy'\)/);
  assert.match(fv, /rn\.added\.reason/);
  assert.match(app, /fvStripSteps\(run\)/);
  assert.match(app, /t\('wf\.added'\)/);
});
