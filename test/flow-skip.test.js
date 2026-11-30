'use strict';
// A real run (D89) ended with a step the user did not want (a Docker delivery for a personal tool) that nothing could close: the agent
// had to abort the whole run. `spectoflow flow skip <step>` turns ONE step down and the run goes on. And a new app is never "Quick":
// the kit's Spec and Plan run for any `type=new`, whatever size the agent guessed.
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
const WF = [
  '- [x] Build {cap:implementation skill:implement}',
  '- [x] Test {cap:testing skill:write-tests check:test required}',
  '- [x] Ship it {cap:operations skill:deploy}',
  '- [x] Announce {cap:operations skill:deploy needs:"Ship it"}',
].join('\n');
const nodes = () => parse.parseWorkflow(WF).nodes;
const fresh = () => engine.create(nodes(), { runId: 'r1', driver: 'agent', request: 'x', facts: {} }).state;
const doneOf = (s, id) => { let r = engine.begin(s, id); r = engine.complete(r.state, id, { ok: true, summary: 'ok' }); return r.state; };

test('skip: a step the user turned down is skipped with their words, and the run can finish without it', () => {
  let s = fresh();
  s = doneOf(s, 'build'); s = doneOf(s, 'test');
  const r = engine.skip(s, 'ship-it', 'the user wants no Docker');
  assert.strictEqual(r.state.nodes['ship-it'].state, 'skipped');
  assert.deepStrictEqual(r.state.nodes['ship-it'].skip, { code: 'declined', reason: 'the user wants no Docker' });
  assert.deepStrictEqual(r.events.map((e) => [e.type, e.node, e.note]), [['skipped', 'ship-it', 'the user wants no Docker']]);
  assert.notStrictEqual(r.state.status, 'cancelled', 'unlike declining a gate, the run is not cancelled');
  // what needed it looks through it, to what it needed
  assert.deepStrictEqual(r.state.nodes.announce.deps, ['test']);
  assert.deepStrictEqual(engine.next(r.state).ready.map((x) => x.id), ['announce']);
  const end = doneOf(r.state, 'announce');
  assert.strictEqual(end.status, 'done');
  assert.strictEqual(s.nodes['ship-it'].state, 'pending', 'the input state is untouched');
});

test('skip: a default reason, a running step, a step waiting at a gate or blocked', () => {
  let s = fresh();
  s = doneOf(s, 'build'); s = doneOf(s, 'test');
  s = engine.begin(s, 'ship-it').state;
  const r = engine.skip(s, 'ship-it');
  assert.strictEqual(r.state.nodes['ship-it'].skip.reason, "skipped at the user's request");
  const gated = parse.parseWorkflow('- [x] Build {cap:implementation skill:implement}\n- [x] Ship {cap:operations skill:deploy gate:user}').nodes;
  let g = engine.create(gated, { runId: 'r2', driver: 'agent', request: 'x', facts: {} }).state;
  g = doneOf(g, 'build');
  g = engine.begin(g, 'ship').state;
  assert.strictEqual(g.nodes.ship.state, 'awaiting_approval');
  const sk = engine.skip(g, 'ship', 'no');
  assert.strictEqual(sk.state.status, 'done', 'the only thing left was the step the user turned down');
});

test('skip: a required step, a finished step, an unknown step and a finished run are refused', () => {
  const s = fresh();
  assert.throws(() => engine.skip(s, 'test'), /required.*cannot be skipped/);
  const done = doneOf(s, 'build');
  assert.throws(() => engine.skip(done, 'build'), /is done/);
  assert.throws(() => engine.skip(s, 'nope'), /no step "nope"/);
  const forced = fresh();
  forced.nodes['ship-it'].forced = true; // on by a policy `require` rule
  assert.throws(() => engine.skip(forced, 'ship-it'), /required/);
});

function project() {
  const d = tmpDir('stf-skip-');
  const r = spawnSync('node', [BIN, 'init', d, '--agent=claude'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: tmpDir('stf-skip-home-'), NO_COLOR: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  return d;
}
async function sf(d, args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}

test('spectoflow flow skip <step>: the run goes on, the log says why, a required step is an error', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'a tool', '--facts', 'size=quick,type=bugfix,target=local']);
  const bad = await sf(d, ['flow', 'skip', 'unit-tests']);
  assert.strictEqual(bad.code, 1);
  assert.match(bad.out, /required.*cannot be skipped/);
  const r = await sf(d, ['flow', 'skip', 'deliver', '--note', 'a personal tool: npm start is enough']);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Deliver skipped for this run — a personal tool: npm start is enough/);
  const st = flow.view(d, flow.load(d, flow.active(d, 'agent').id)).steps.find((x) => x.id === 'deliver');
  assert.deepStrictEqual([st.state, st.skipCode, st.reason], ['skipped', 'declined', 'a personal tool: npm start is enough']);
  assert.ok(flow.runs.log(d, flow.active(d, 'agent').id, { limit: 50 }).some((e) => e.type === 'skipped' && e.node === 'deliver'));
  const none = await sf(d, ['flow', 'skip']);
  assert.strictEqual(none.code, 1);
  assert.match(none.out, /which step\?/);
  const j = (await sf(d, ['flow', 'skip', 'develop', '--json'])).json();
  assert.deepStrictEqual([j.step, j.state], ['develop', 'skipped']);
});

test('the kit: Spec and Plan run for a new app whatever size the agent guessed; a quick bugfix still skips them', async () => {
  const d = project();
  const quickNew = await sf(d, ['next', '--request', 'a time tracker', '--facts', 'size=quick,type=new', '--json']);
  const j = quickNew.json();
  assert.deepStrictEqual(j.ready, ['spec'], 'the spec is the first step of a new app, however small it looked');
  assert.ok(!j.announce.some((l) => /^Spec|^Plan/.test(l)));
  await sf(d, ['flow', 'abort']);
  const quickFix = (await sf(d, ['next', '--request', 'fix the total', '--facts', 'size=quick,type=bugfix', '--json'])).json();
  assert.ok(quickFix.announce.some((l) => /^Spec/.test(l)) && quickFix.announce.some((l) => /^Plan/.test(l)));
});

test('flow skip: a task still marked in progress is named, with the command to put it back (the delivery task stayed "in progress" after Deliver was skipped)', async () => {
  const d = project();
  fs.mkdirSync(path.join(d, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(d, 'plans', 'p.md'), '# Plan\n\n## Delivery\n\n- [ ] T-001 Deliver the app @devops %in_progress\n');
  await sf(d, ['next', '--request', 'a tool', '--facts', 'size=quick,type=bugfix,target=local']);
  const r = await sf(d, ['flow', 'skip', 'deliver']);
  assert.match(r.out, /T-001 is still marked in progress/);
  assert.match(r.out, /spectoflow task todo T-001/);
  const j = (await sf(d, ['flow', 'skip', 'develop', '--json'])).json();
  assert.deepStrictEqual(j.tasksInProgress, ['T-001']);
});
