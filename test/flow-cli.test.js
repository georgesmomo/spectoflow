'use strict';
// `spectoflow next` / `done` / `flow …`: an agent in its own session drives the workflow graph, no dashboard.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const flow = require('../lib/flow');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');

// A real init (so the agents, skills and the kit's own workflow.md are the real ones), with code and a test command.
// The init runs once; each test gets its own copy.
let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-flowcli-base-');
  fs.mkdirSync(path.join(BASE, 'src')); fs.writeFileSync(path.join(BASE, 'src', 'index.js'), '');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(BASE, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node tests.js\n');
  fs.writeFileSync(path.join(BASE, 'tests.js'), 'process.exit(0);');
  return BASE;
}
function project({ workflow, mode } = {}) {
  const d = tmpDir('stf-flowcli-');
  fs.cpSync(base(), d, { recursive: true });
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  if (mode) { const p = path.join(d, '.spectoflow', 'config.json'); const c = JSON.parse(fs.readFileSync(p, 'utf8')); c.mode = mode; fs.writeFileSync(p, JSON.stringify(c)); }
  return d;
}
// In-process: the CLI module is the same code the binary runs, without paying a node start-up per call.
const cli = require('../lib/flow/cli');
const { tmpDir } = require('./helpers/tmp');
async function sf(d, ...args) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
// The real binary, for what only it does (argument dispatch, help, exit codes).
function bin(d, ...args) {
  const r = spawnSync('node', [BIN, ...args], { cwd: d, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, json: () => JSON.parse(r.stdout) };
}
const next = (d, ...a) => sf(d, 'next', '--json', ...a);

test('next: no run and no request → how to start one; an unknown command prints the usage', async () => {
  const d = project();
  const r = (await sf(d, 'next'));
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /no run in progress — start one with spectoflow next "<what the user asked>"/);
  assert.match((await sf(d, 'flow', 'wat')).out, /Usage: spectoflow next/);
  assert.match((await sf(os.tmpdir(), 'next')).out, /No spectoflow project here/);
});

test('a quick bugfix: the structural steps are skipped with their reasons, the agent is told which step to do and where its skill is', async () => {
  const d = project({ mode: 'autopilot' });
  const r = (await next(d, '--request', 'fix the login redirect', '--facts', 'size=quick,type=bugfix'));
  assert.strictEqual(r.code, 0);
  const j = r.json();
  assert.deepStrictEqual(j.ready, ['develop']);
  assert.deepStrictEqual(j.awaiting, []);
  assert.strictEqual(j.status, 'running');
  assert.deepStrictEqual(j.run.facts, { size: 'quick', type: 'bugfix', touches: [], target: 'none', rigor: 'product', mode: 'autopilot' });
  assert.deepStrictEqual(j.announce.map((l) => l.split(' — ')[0]), ['Brainstorm', 'Analysis', 'Spec', 'Plan', 'Security review', 'Deliver']);
  assert.match(j.announce[2], /Spec — condition not met: size>=standard&&type!=bugfix\|\|type=new \(size quick, type bugfix\)/);
  const dev = j.run.steps.find((s) => s.id === 'develop');
  assert.deepStrictEqual([dev.agent, dev.agentFile, dev.skill, dev.skillFile, dev.state], ['developer', '.spectoflow/agents/developer.md', 'implement', '.spectoflow/skills/implement/SKILL.md', 'running']);
  // the text form tells the agent the same, and how to report
  const text = (await sf(d, 'next'));
  assert.match(text.out, /Step to do now:/);
  assert.match(text.out, /\[develop\] Develop — agent developer \(\.spectoflow\/agents\/developer\.md\) · skill \.spectoflow\/skills\/implement\/SKILL\.md/);
  assert.match(text.out, /spectoflow done develop --summary/);
  assert.doesNotMatch(text.out, /Skipped — tell the user/, 'announced once, at the start');
});

test('done → next: the brief carries what the earlier steps reported; the run ends when the last step is done', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'fix the login redirect', '--facts', 'size=quick,type=bugfix'));
  const done1 = (await sf(d, 'done', 'develop', '--summary', 'Fixed the redirect in auth.js', '--artifact', 'src/index.js'));
  assert.strictEqual(done1.code, 0);
  assert.match(done1.out, /✓ Develop done/);
  assert.match(done1.out, /Next: spectoflow next/);
  const n = (await next(d)).json();
  assert.deepStrictEqual(n.ready, ['unit-tests']);
  assert.match(n.briefs['unit-tests'].done, /- Develop: Fixed the redirect in auth\.js \[src\/index\.js\]/);
  const t = (await sf(d, 'done', 'unit-tests', '--summary', 'added a regression test'));
  assert.strictEqual(t.code, 0);
  assert.match(t.out, /✓ Unit tests done \(verified: test — node tests\.js\)/);
  const rev = (await next(d)).json();
  assert.deepStrictEqual(rev.ready, ['review']);
  const last = (await sf(d, 'done', 'review', '--summary', 'looks right'));
  assert.strictEqual(last.code, 0);
  assert.match(last.out, /All steps are done — the run is complete/);
  const after = (await next(d)).json;
  assert.strictEqual((await sf(d, 'next')).code, 1, 'a finished run is not continued: a new request is needed');
  assert.ok(after);
});

test('check:test: the step is not done while the tests fail; the agent is told why and goes again', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'x', '--facts', 'size=quick,type=bugfix', '--from', 'unit-tests'));
  fs.writeFileSync(path.join(d, 'tests.js'), 'console.log("1 failing: login redirects wrongly"); process.exit(1);');
  const bad = (await sf(d, 'done', 'unit-tests', '--summary', 'tests written'));
  assert.strictEqual(bad.code, 1);
  assert.match(bad.out, /↺ Unit tests is not done — the check failed: "node tests\.js" exited 1 — 1 failing: login redirects wrongly/);
  assert.match(bad.out, /Loop 1\/3/);
  const again = (await next(d)).json();
  assert.deepStrictEqual(again.ready, ['unit-tests'], 'it goes again');
  assert.match(again.run.steps.find((s) => s.id === 'unit-tests').feedback, /check failed \(test\)/);
  fs.writeFileSync(path.join(d, 'tests.js'), 'process.exit(0);');
  assert.strictEqual((await sf(d, 'done', 'unit-tests', '--summary', 'fixed')).code, 0);
});

test('a negative verdict loops back to Develop (bounded); the 4th rejection blocks the run, resume gives a fresh budget', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'x', '--facts', 'size=quick'));
  for (let i = 1; i <= 3; i++) {
    assert.strictEqual((await sf(d, 'done', 'develop', '--summary', `attempt ${i}`)).code, 0);
    (await next(d));
    assert.strictEqual((await sf(d, 'done', 'unit-tests', '--summary', 'tests')).code, 0);
    (await next(d));
    const rej = (await sf(d, 'done', 'review', '--reject', `defect ${i}`));
    assert.strictEqual(rej.code, 0, rej.out);
    assert.match(rej.out, new RegExp(`Loop ${i}/3: back to Develop`));
    const n = (await next(d)).json();
    assert.deepStrictEqual(n.ready, ['develop']);
    assert.strictEqual(n.run.steps.find((s) => s.id === 'develop').feedback, `defect ${i}`);
  }
  (await sf(d, 'done', 'develop', '--summary', 'attempt 4')); (await next(d)); (await sf(d, 'done', 'unit-tests', '--summary', 't')); (await next(d));
  const blocked = (await sf(d, 'done', 'review', '--reject', 'defect 4'));
  assert.strictEqual(blocked.code, 1);
  assert.match(blocked.out, /Review is blocked — rejected 4 times \(max 3\) — defect 4/);
  const n = (await sf(d, 'next'));
  assert.strictEqual(n.code, 1);
  assert.match(n.out, /■ BLOCKED: Review — rejected 4 times/);
  assert.match(n.out, /spectoflow flow resume.*spectoflow flow abort/);
  const status = (await sf(d, 'flow', 'status', '--json')).json();
  assert.strictEqual(status.status, 'blocked');
  assert.strictEqual(status.steps.find((s) => s.id === 'review').loops, 4);
  // resume: fresh loop budget, done steps are not repeated (develop & tests are pending again only because the loop reset them)
  const res = (await sf(d, 'flow', 'resume', '--json'));
  assert.strictEqual(res.code, 0);
  const j = res.json();
  assert.strictEqual(j.status, 'running');
  assert.deepStrictEqual(j.ready, ['review']);
  assert.strictEqual(j.run.steps.find((s) => s.id === 'review').loops, 0);
});

test('a gate: the step waits for the user; done refuses until `flow approve`; --deny cancels the run', async () => {
  const d = project({ mode: 'semi' });
  const n = (await next(d, '--request', 'a new billing feature', '--facts', 'size=major,type=new', '--from', 'plan')).json();
  assert.deepStrictEqual([n.ready, n.awaiting], [[], ['plan']], 'Plan is gate:user in semi mode');
  const text = (await sf(d, 'next'));
  assert.match(text.out, /Waiting for the user:/);
  assert.match(text.out, /gate: the user validates before this step starts\. Ask them; if they agree run: spectoflow flow approve plan/);
  const refused = (await sf(d, 'done', 'plan', '--summary', 'x'));
  assert.strictEqual(refused.code, 1);
  assert.match(refused.out, /waits for the user's approval .* spectoflow flow approve plan/);
  const ok = (await sf(d, 'flow', 'approve', 'plan'));
  assert.strictEqual(ok.code, 0);
  assert.match(ok.out, /approved — Plan may run/);
  assert.strictEqual((await sf(d, 'done', 'plan', '--summary', 'planned')).code, 0);

  const e = project({ mode: 'semi' });
  (await next(e, '--request', 'x', '--facts', 'size=major', '--from', 'plan'));
  const no = (await sf(e, 'flow', 'approve', 'plan', '--deny'));
  assert.match(no.out, /declined — the run is cancelled/);
  assert.strictEqual((await sf(e, 'flow', 'status', '--json')).json().status, 'cancelled');
});

test('a gate: yolo does not ask for a user gate; a policy gate asks in every mode', async () => {
  const y = project({ mode: 'yolo', workflow: '- [x] Plan {cap:planning skill:write-plan gate:user}\n- [x] Ship {cap:implementation skill:implement policy}\n' });
  const a = (await next(y, '--request', 'x')).json();
  assert.deepStrictEqual([a.ready, a.awaiting], [['plan'], []], 'no user gate in yolo');
  (await sf(y, 'done', 'plan', '--summary', 'p'));
  const b = (await next(y)).json();
  assert.deepStrictEqual([b.ready, b.awaiting], [[], ['ship']], 'but the policy gate still asks');
  assert.match((await sf(y, 'next')).out, /gate: policy gate — explicit approval is needed in every mode/);
});

test('independent steps are listed together; the join waits for all of them', async () => {
  const d = project({ mode: 'autopilot', workflow: [
    '- [x] Develop {cap:implementation skill:implement}',
    '- [x] Unit tests {cap:testing skill:write-tests needs:Develop}',
    '- [x] Docs {cap:implementation skill:implement needs:Develop}',
    '- [x] Review {cap:quality skill:code-review needs:"Unit tests,Docs"}', ''].join('\n') });
  (await next(d, '--request', 'x')); (await sf(d, 'done', 'develop'));
  const n = (await next(d)).json();
  assert.deepStrictEqual(n.ready, ['unit-tests', 'docs']);
  assert.match((await sf(d, 'next')).out, /Steps to do now \(independent: any order, or in parallel\):/);
  (await sf(d, 'done', 'docs'));
  assert.deepStrictEqual((await next(d)).json().ready, ['unit-tests'], 'Review still waits');
  (await sf(d, 'done', 'unit-tests'));
  assert.deepStrictEqual((await next(d)).json().ready, ['review']);
});

test('new facts on a run in progress re-plan the steps that have not started', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'x', '--facts', 'size=quick', '--from', 'develop'));
  (await sf(d, 'done', 'develop', '--summary', 'd'));
  const before = (await sf(d, 'flow', 'status', '--json')).json();
  assert.strictEqual(before.steps.find((s) => s.id === 'security-review').state, 'skipped');
  const n = (await next(d, '--facts', 'touches=auth')).json();
  assert.strictEqual(n.run.steps.find((s) => s.id === 'security-review').state, 'awaiting_approval', 'touching auth switches the security review on — behind its policy gate');
  assert.deepStrictEqual([n.ready, n.awaiting], [['unit-tests'], ['security-review']]);
});

test('--task: the plan task gives the request and the size; a different task cannot join a run in progress', async () => {
  const d = project({ mode: 'autopilot' });
  fs.mkdirSync(path.join(d, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(d, 'plans', 'p.md'), '## Phase\n- [ ] T-001 Fix the typo ~quick\n- [ ] T-002 Rework billing ~major\n');
  const j = (await next(d, '--task', 'T-001')).json();
  assert.strictEqual(j.run.task, 'T-001');
  assert.strictEqual(j.run.request, 'Fix the typo');
  assert.strictEqual(j.run.facts.size, 'quick');
  const other = (await sf(d, 'next', '--task', 'T-002'));
  assert.strictEqual(other.code, 1);
  assert.match(other.out, /a run for task T-001 is in progress/);
  assert.match((await sf(d, 'flow', 'abort')).out, /cancelled/);
  assert.strictEqual((await next(d, '--task', 'T-002')).json().run.facts.size, 'major');
  await sf(d, 'flow', 'abort');
  assert.match((await sf(d, 'next', '--task', 'T-404')).out, /task T-404 not found/);
});

test('flow status and log read the run; abort ends it; a dashboard run is not stolen', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'x', '--facts', 'size=quick'));
  const st = (await sf(d, 'flow', 'status'));
  assert.match(st.out, /▶ develop\s+running/);
  assert.match(st.out, /↷ brainstorm\s+skipped\s+condition not met/);
  const log = (await sf(d, 'flow', 'log'));
  assert.match(log.out, /created\s+\d+ step\(s\) active/);
  assert.match(log.out, /started\s+develop/);
  assert.match((await sf(d, 'flow', 'abort')).out, /cancelled/);
  assert.strictEqual((await sf(d, 'flow', 'abort')).code, 1, 'nothing left to abort');

  const e = project({ mode: 'autopilot' });
  const dash = flow.startRun(e, { request: 'from the dashboard', driver: 'dashboard' });
  const clash = (await sf(e, 'next', '--request', 'mine'));
  assert.strictEqual(clash.code, 1);
  assert.match(clash.out, /the dashboard is running a flow/);
  assert.ok(dash);
});

test('resume continues an interrupted run where it stopped, without repeating what is done', async () => {
  const d = project({ mode: 'autopilot' });
  (await next(d, '--request', 'x', '--facts', 'size=quick'));
  (await sf(d, 'done', 'develop', '--summary', 'd'));
  (await next(d));
  const rec = flow.active(d, 'agent');
  flow.interrupt(d, rec.id, 'laptop closed');
  assert.match((await sf(d, 'next')).out, /The run is interrupted/);
  const res = (await sf(d, 'flow', 'resume', '--json')).json();
  assert.deepStrictEqual(res.ready, ['unit-tests']);
  assert.strictEqual(res.run.steps.find((s) => s.id === 'develop').state, 'done');
  assert.strictEqual(res.run.steps.find((s) => s.id === 'develop').attempts, 1);
});

test('a broken workflow.md refuses the run and says which line', async () => {
  const d = project({ workflow: '- [x] A {cap:x}\n- [x] B {cap:y needs:Ghost}\n' });
  const r = (await sf(d, 'next', '--request', 'x'));
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /workflow\.md has problems:\n\s+line 2 \(B\): needs "Ghost": no such step/);
  assert.match((await sf(project({ workflow: '# nothing enabled\n- [ ] A {cap:x}\n' }), 'next', '--request', 'x')).out, /no step is enabled/);
});

test('through the real binary: help, and a next → done round trip with its exit codes', () => {
  const d = project({ mode: 'autopilot' });
  for (const c of ['next', 'done', 'flow']) assert.match(bin(d, c, '--help').out, new RegExp(`spectoflow ${c}`));
  assert.match(bin(d, 'help').out, /Flow/);
  assert.strictEqual(bin(d, 'next').code, 1, 'no request, no run');
  const n = bin(d, 'next', '--json', '--request', 'fix it', '--facts', 'size=quick,type=bugfix');
  assert.strictEqual(n.code, 0);
  assert.deepStrictEqual(n.json().ready, ['develop']);
  const done = bin(d, 'done', 'develop', '--summary', 'fixed', '--artifact', 'src/index.js');
  assert.strictEqual(done.code, 0);
  assert.match(done.out, /✓ Develop done/);
  assert.strictEqual(bin(d, 'done', 'review').code, 1, 'review waits for the tests: the engine refuses');
  assert.match(bin(d, 'flow', 'status').out, /✓ develop\s+done/);
});

// ---- a workflow with no annotation at all (written before `{cap:… skill:…}` existed) -------------------------------------

test('a bare step the kit knows ("- [x] Brainstorm") runs as the kit\'s step of that name; a step with its own cap, or a custom one, is left alone', () => {
  const resolve = require('../lib/flow/resolve');
  const d = project({ mode: 'autopilot' });
  const at = (step) => resolve.locate(d, step);
  assert.deepStrictEqual([at({ name: 'Brainstorm' }).agent, at({ name: 'Brainstorm' }).skill], ['product-manager', 'clarify']);
  assert.deepStrictEqual([at({ name: 'Unit tests' }).skill, at({ name: 'Security review (optional)'.replace(' (optional)', '') }).skill], ['write-tests', 'security-review']);
  assert.match(at({ name: 'Deploy to staging' }).error, /no capability annotation/, 'a custom step has nothing to be mapped to');
  assert.match(at({ name: 'Brainstorm', cap: 'nonexistent' }).error, /no agent for capability "nonexistent"/, 'its own cap is never second-guessed');
});

test('the bare-step table is the shipped workflow\'s own: every step of templates/workflow.md maps to the capability and skill it declares', () => {
  const { KIT_STEPS } = require('../lib/flow/resolve');
  const { parseWorkflow } = require('../lib/flow/parse');
  const shipped = parseWorkflow(fs.readFileSync(path.join(__dirname, '..', 'templates', 'workflow.md'), 'utf8'));
  assert.deepStrictEqual(shipped.errors, []);
  for (const n of shipped.nodes) assert.deepStrictEqual(KIT_STEPS[n.id], [n.cap, n.skill], n.name);
  assert.strictEqual(Object.keys(KIT_STEPS).length, shipped.nodes.length);
});

test('a bare workflow runs through `spectoflow next`: each step the kit knows has its persona and its skill', async () => {
  const d = project({ mode: 'autopilot' });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), '# Active workflow\n\n- [x] Brainstorm\n- [x] Analysis\n- [x] Spec\n- [x] Plan\n- [x] Develop\n- [x] Unit tests\n- [ ] Integration tests (optional)\n- [x] Review\n');
  const j = (await next(d, '--request', 'add a login')).json();
  const first = j.run.steps.find((s) => s.id === 'brainstorm');
  assert.deepStrictEqual([first.agent, first.skill, first.skillFile, first.unresolved], ['product-manager', 'clarify', '.spectoflow/skills/clarify/SKILL.md', undefined]);
  assert.ok(!/no capability annotation/.test(JSON.stringify(j)));
});
