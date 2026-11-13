'use strict';
// Policy at work on real (stub) agent runs (D87): what a run writes is checked against the rules, a forbidden write fails the run
// or the step, a policy gate / sign-off is asked in yolo too, and a branch that breaks the policy is never merged.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const orch = require('../lib/dashboard/orchestrator');
const isolation = require('../lib/dashboard/isolation');
const { ops } = require('../lib/dashboard/ops');
const { startRun } = require('../lib/dashboard/runner');
const runGuard = require('../lib/run-guard');
const policy = require('../lib/policy');
const expr = require('../lib/flow/expr');
const deliverCli = require('../lib/deliver-cli');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const AGENT = path.resolve(__dirname, 'fixtures', 'write-agent.js').split(path.sep).join('/');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const block = (...lines) => '# Policy\n\n```policy\n' + lines.join('\n') + '\n```\n';
const sh = (v) => { if (v === undefined) delete process.env.STF_WRITE; else process.env.STF_WRITE = v; };

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-polrun-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(BASE, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node ok.js\n');
  fs.writeFileSync(path.join(BASE, 'ok.js'), 'process.exit(0);');
  return BASE;
}
function project({ workflow, mode = 'autopilot', cfg = {}, rules, useGit = false } = {}) {
  const d = tmpDir('stf-polrun-');
  fs.cpSync(base(), d, { recursive: true });
  if (workflow) fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  if (rules) fs.writeFileSync(path.join(d, '.spectoflow', 'policy.md'), block(...rules));
  const cp = path.join(d, '.spectoflow', 'config.json');
  const c = JSON.parse(fs.readFileSync(cp, 'utf8'));
  fs.writeFileSync(cp, JSON.stringify({ ...c, mode, agent: 'claude', runners: { claude: `node ${AGENT}` }, sandbox: 'off', ...cfg }, null, 2));
  allowRunners(d);
  if (useGit) {
    fs.writeFileSync(path.join(d, '.gitignore'), '.spectoflow/runtime.json\n.spectoflow/runs/\n.env\n');
    git(d, 'init', '-q', '-b', 'main'); git(d, 'config', 'user.email', 'a@b.c'); git(d, 'config', 'user.name', 'A');
    git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  }
  return d;
}
const runToEnd = (root, o) => new Promise((resolve) => {
  const events = [];
  const r = startRun(root, o, (e) => { events.push(e); if (e.type === 'run-end') resolve({ r, events, end: e }); });
  if (r.error) resolve({ r, events, end: null });
});
const lastRun = (root) => store.readRuntime(root).agents.at(-1);
const noEmit = () => {};
const approve = () => Promise.resolve({ decision: 'approve' });

test('a run that writes a forbidden path fails — even though the agent exited 0 — and says which', async () => {
  const d = project({ rules: ['- forbid path:".github/workflows/**",".env*" reason:"people only"'] });
  sh('src/ok.js,.env,.github/workflows/ci.yml');
  try {
    const { events, end } = await runToEnd(d, { prompt: 'do it', agent: 'claude' });
    const run = lastRun(d);
    assert.strictEqual(run.status, 'failed');
    assert.deepStrictEqual(run.policy.map((v) => [v.code, v.path]).sort(), [['forbidden-path', '.env'], ['forbidden-path', '.github/workflows/ci.yml']]);
    assert.ok(end.policy && end.policy.length === 2, 'the run-end event carries it');
    const msg = store.readRuntime(d).messages.find((m) => m.role === 'policy');
    assert.match(msg.text, /⛔ policy: \.env is forbidden for agent writes — people only/);
    assert.ok(events.some((e) => e.type === 'message' && e.message.role === 'policy'));
  } finally { sh(undefined); }
});

test('a run that writes only what is allowed is untouched; files that were already there are not blamed on it', async () => {
  const d = project({ rules: ['- forbid path:".env*"'] });
  fs.writeFileSync(path.join(d, '.env'), 'SECRET=1\n'); // the person's own, there before the run
  sh('src/ok.js');
  try {
    await runToEnd(d, { prompt: 'do it', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'done');
    assert.strictEqual(lastRun(d).policy, undefined);
    // rewritten by the run, even with a different text: blamed
    sh('.env');
    await runToEnd(d, { prompt: 'do it again', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'failed');
    assert.strictEqual(fs.readFileSync(path.join(d, '.env'), 'utf8'), 'written by the agent\n');
  } finally { sh(undefined); }
});

test('the policy file itself is protected, with or without rules: an agent cannot relax the rules that bind it', async () => {
  const d = project({ rules: ['- limit files:99'] });
  sh('.spectoflow/policy.md');
  try {
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'failed');
    assert.deepStrictEqual(lastRun(d).policy.map((v) => v.path), ['.spectoflow/policy.md']);
  } finally { sh(undefined); }
});

test('limit files: a run that changes more files than the policy allows fails (git projects)', async () => {
  const d = project({ rules: ['- limit files:2 reason:"small changes"'], useGit: true });
  sh('a.txt,b.txt');
  try {
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'done', 'two files are within the limit');
    sh('c.txt,d.txt,e.txt');
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    const run = lastRun(d);
    assert.strictEqual(run.status, 'failed');
    assert.match(run.policy[0].message, /the run changed 3 files, the policy allows 2 — small changes/);
  } finally { sh(undefined); }
});

test('an agent changing its own limits in config.json (budgets, sandbox…) is a violation; other keys are its to change', async () => {
  const d = project();
  process.env.STF_CONFIG_EDIT = JSON.stringify({ budgets: { perRun: 999 }, workflowReview: 'done' });
  try {
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    const run = lastRun(d);
    assert.strictEqual(run.status, 'failed');
    assert.strictEqual(run.policy[0].code, 'governance-config');
    assert.match(run.policy[0].message, /budgets changed/);
    assert.doesNotMatch(run.policy[0].message, /workflowReview/);
    process.env.STF_CONFIG_EDIT = JSON.stringify({ workflowReview: 'done again' });
    await runToEnd(d, { prompt: 'x', agent: 'claude' });
    assert.strictEqual(lastRun(d).status, 'done');
  } finally { delete process.env.STF_CONFIG_EDIT; }
});

test('a policy that cannot be read refuses the run (startRun, the flow, the orchestrator) with the line number', async () => {
  const d = project({ rules: ['- gate on:profile=deliver', '- sudo make me a sandwich'] });
  const r = startRun(d, { prompt: 'x', agent: 'claude' }, noEmit);
  assert.match(r.error, /\.spectoflow\/policy\.md has problems/);
  assert.match(r.error, /line 5: unknown rule "sudo"/);
  assert.strictEqual(r.policyProblems.length, 1);
  assert.throws(() => flow.startRun(d, { request: 'x' }), (e) => e instanceof flow.FlowError && /line 5: unknown rule "sudo"/.test(e.message));
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'autopilot', runStep: () => Promise.resolve(0), confirm: approve }, noEmit);
  assert.strictEqual(o.status, 'failed');
  assert.match(o.error, /policy\.md has problems/);
});

test('a `require` rule with no step to run is refused at the start, naming the rule', () => {
  const wf = '- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review}\n';
  const d = project({ workflow: wf, rules: ['- require on:cap=security when:touches=auth reason:"sensitive area"'] });
  assert.throws(() => flow.startRun(d, { request: 'login', facts: 'touches=auth' }), (e) => e instanceof flow.FlowError && e.status === 409 && /policy refuses this run/.test(e.message) && /cap=security/.test(e.message));
  assert.ok(flow.startRun(d, { request: 'a typo', facts: 'touches=ui' }).state, 'not when the condition does not hold');
});

test('the orchestrator: a step whose run broke the policy FAILS with the policy as its reason', async () => {
  const wf = '- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review}\n';
  const d = project({ workflow: wf, rules: ['- forbid path:".env"'] });
  sh('.env');
  try {
    const o = await orch.runOrchestration({ root: d, request: 'do it', mode: 'autopilot', runStep: orch.defaultRunStep, confirm: approve }, noEmit);
    assert.strictEqual(o.status, 'failed');
    const st = flow.load(d, o.runId);
    assert.strictEqual(st.nodes.develop.state, 'failed');
    assert.match(st.nodes.develop.reason, /^policy: \.env is forbidden for agent writes/);
    assert.strictEqual(st.nodes.review.state, 'pending', 'nothing after it ran');
    assert.ok(store.readRuntime(d).messages.some((m) => /⛔ Develop stopped by policy/.test(m.text)));
  } finally { sh(undefined); }
});

test('the orchestrator: a policy gate asks in yolo — and a person says no, the step does not run', async () => {
  const wf = '- [x] Develop {cap:implementation skill:implement}\n- [x] Ship {cap:operations skill:deploy needs:Develop profile:deliver when:target!=none}\n';
  const d = project({ workflow: wf, mode: 'yolo', rules: ['- gate on:profile=deliver when:target=vps reason:"remote delivery"'] });
  const ran = [], asked = [];
  const runStep = ({ step }) => { ran.push(step.name); return Promise.resolve(0); };
  const confirm = (step, reason) => { asked.push([step.name, reason.policy]); return Promise.resolve({ decision: 'cancel' }); };
  const o = await orch.runOrchestration({ root: d, request: 'ship it', mode: 'yolo', facts: { target: 'vps' }, runStep, confirm }, noEmit);
  assert.deepStrictEqual(asked, [['Ship', true]], 'even yolo asked');
  assert.deepStrictEqual(ran, ['Develop']);
  assert.strictEqual(o.status, 'cancelled');
  assert.ok(store.readRuntime(d).messages.some((m) => /Approve step "Ship".*policy gate: remote delivery/.test(m.text)));
  // a local delivery: the rule does not apply, yolo asks nothing
  const d2 = project({ workflow: wf, mode: 'yolo', rules: ['- gate on:profile=deliver when:target=vps'] });
  const asked2 = [];
  const o2 = await orch.runOrchestration({ root: d2, request: 'ship it', mode: 'yolo', facts: { target: 'local' }, runStep: () => Promise.resolve(0), confirm: (s) => { asked2.push(s.name); return approve(); } }, noEmit);
  assert.deepStrictEqual(asked2, []);
  assert.strictEqual(o2.status, 'done');
});

test('the orchestrator: a sign-off is asked after the step, in yolo too; approving finishes the run, declining cancels it', async () => {
  const wf = '- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review needs:Develop}\n';
  const rules = ['- signoff on:cap=quality reason:"a person signs the review off"'];
  const d = project({ workflow: wf, mode: 'yolo', rules });
  const order = [];
  const runStep = ({ step }) => { order.push('ran ' + step.name); return Promise.resolve({ code: 0, summary: step.name + ' ok' }); };
  const confirm = (step, reason) => { order.push(`asked ${step.name} policy=${reason.policy}`); return approve(); };
  const o = await orch.runOrchestration({ root: d, request: 'x', mode: 'yolo', runStep, confirm }, noEmit);
  assert.deepStrictEqual(order, ['ran Develop', 'ran Review', 'asked Review policy=true'], 'the question comes AFTER the step ran');
  assert.strictEqual(o.status, 'done');
  assert.ok(store.readRuntime(d).messages.some((m) => /Sign off "Review" — policy: a person signs the review off\?/.test(m.text)));
  const st = flow.load(d, o.runId);
  assert.strictEqual(st.nodes.review.signedOff, true);

  const d2 = project({ workflow: wf, mode: 'yolo', rules });
  const o2 = await orch.runOrchestration({ root: d2, request: 'x', mode: 'yolo', runStep, confirm: () => Promise.resolve({ decision: 'cancel' }) }, noEmit);
  assert.strictEqual(o2.status, 'cancelled');
});

test('resume after a sign-off was pending: asks again and finishes', async () => {
  const wf = '- [x] Develop {cap:implementation skill:implement}\n- [x] Review {cap:quality skill:code-review needs:Develop}\n';
  const d = project({ workflow: wf, mode: 'autopilot', rules: ['- signoff on:cap=quality'] });
  // Build the state the dashboard would have left: Develop done, Review finished and waiting for the sign-off, run interrupted.
  const started = flow.startRun(d, { request: 'x', driver: 'dashboard' });
  const id = started.state.runId;
  flow.begin(d, id, 'develop'); await flow.finish(d, id, 'develop', { ok: true, summary: 'ok' });
  flow.begin(d, id, 'review'); await flow.finish(d, id, 'review', { ok: true, summary: 'fine' });
  assert.strictEqual(flow.load(d, id).nodes.review.state, 'awaiting_approval');
  flow.interrupt(d, id, 'restart');
  store.updateRuntime(d, (rt) => { rt.orchestration = { id, runId: id, status: 'interrupted', steps: [] }; });
  const ran = [], asked = [];
  const o = await orch.runOrchestration({ root: d, resume: true, mode: 'autopilot', runStep: ({ step }) => { ran.push(step.name); return Promise.resolve(0); }, confirm: (s) => { asked.push(s.name); return approve(); } }, noEmit);
  assert.deepStrictEqual(ran, [], 'nothing ran again');
  assert.deepStrictEqual(asked, ['Review']);
  assert.strictEqual(o.status, 'done');
});

// ---- isolated work: the branch's own diff is the last line of defence ---------------------------------------------------------

function repoWithPlan(rules) {
  const top = fs.realpathSync(tmpDir('stf-polwt-'));
  fs.mkdirSync(path.join(top, '.spectoflow'), { recursive: true });
  fs.mkdirSync(path.join(top, 'plans'));
  fs.writeFileSync(path.join(top, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi', sandbox: 'off', runners: { claude: `node ${AGENT}` } }) + '\n');
  if (rules) fs.writeFileSync(path.join(top, '.spectoflow', 'policy.md'), block(...rules));
  fs.writeFileSync(path.join(top, '.gitignore'), '.spectoflow/runtime.json\n.spectoflow/runs/\n');
  fs.writeFileSync(path.join(top, 'plans', 'plan.md'), '# Plan\n\n## Build\n- [ ] T-001 Add the feature\n');
  fs.writeFileSync(path.join(top, 'README.md'), 'hello\n');
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'd@e.f'); git(top, 'config', 'user.name', 'D');
  git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'init');
  allowRunners(top);
  return top;
}
const wtState = (root, id) => (store.readRuntime(root).worktrees || {})[id];
function startAndWait(root, id) {
  return new Promise((resolve, reject) => {
    const ctx = { emit: (e) => { if (e.type === 'change' && wtState(root, id) && wtState(root, id).status !== 'running') resolve(wtState(root, id)); } };
    ops['worktree.start'](root, { id }, ctx).catch(reject);
  });
}

test('isolated work that breaks the policy: the run is failed, the diff says why, and merge / pull request are refused', async () => {
  const top = repoWithPlan(['- forbid path:".github/workflows/**" reason:"CI is changed by people"']);
  sh('feature.txt,.github/workflows/ci.yml');
  try {
    const s = await startAndWait(top, 'T-001');
    assert.strictEqual(s.status, 'failed');
    assert.match(s.error, /^policy: \.github\/workflows\/ci\.yml is forbidden for agent writes — CI is changed by people/);
    const d = await ops['worktree.diff'](top, { id: 'T-001' }, { emit: noEmit });
    assert.ok(d.files.some((f) => f.path === '.github/workflows/ci.yml'));
    assert.strictEqual(d.policy.violations.length, 1);
    assert.match(d.policy.message, /ci\.yml is forbidden/);
    await assert.rejects(() => ops['worktree.merge'](top, { id: 'T-001' }, { emit: noEmit }), (e) => e.status === 409 && /policy: \.github\/workflows\/ci\.yml is forbidden/.test(e.message));
    await assert.rejects(() => ops['worktree.pr'](top, { id: 'T-001' }, { emit: noEmit }), (e) => e.status === 409 && /policy:/.test(e.message));
    assert.strictEqual(git(top, 'rev-parse', '--verify', '--quiet', 'refs/heads/spectoflow/T-001').length > 0, true, 'the branch is still there');
    assert.ok(!fs.existsSync(path.join(top, 'feature.txt')), 'and nothing reached the working tree');
  } finally { sh(undefined); }
});

test('isolated work that respects the policy merges as usual', async () => {
  const top = repoWithPlan(['- forbid path:".github/workflows/**"']);
  sh('feature.txt');
  try {
    const s = await startAndWait(top, 'T-001');
    assert.strictEqual(s.status, 'ready');
    const d = await ops['worktree.diff'](top, { id: 'T-001' }, { emit: noEmit });
    assert.deepStrictEqual(d.policy, { violations: [], message: null });
    await ops['worktree.merge'](top, { id: 'T-001' }, { emit: noEmit });
    assert.ok(fs.existsSync(path.join(top, 'feature.txt')));
  } finally { sh(undefined); }
});

test('branchViolations: forbidden paths and a changed governance key are found on the real diff', () => {
  const top = repoWithPlan(['- forbid path:".env.production"']);
  git(top, 'checkout', '-q', '-b', 'work');
  fs.writeFileSync(path.join(top, '.env.production'), 'x');
  const cp = path.join(top, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), budgets: { perDay: 9999 }, workflowReview: 'done' }));
  git(top, 'add', '-A', '-f'); git(top, 'commit', '-q', '-m', 'work');
  const pol = policy.load(top);
  const r = runGuard.branchViolations({ repoRoot: top, branch: 'work', base: 'main', rules: pol.rules, facts: expr.normalizeFacts({}).facts });
  assert.deepStrictEqual(r.violations.map((v) => v.code).sort(), ['forbidden-path', 'governance-config']);
  assert.match(r.violations.find((v) => v.code === 'governance-config').message, /budgets changed/);
  assert.deepStrictEqual(runGuard.branchViolations({ repoRoot: top, branch: 'main', base: 'main', rules: pol.rules, facts: expr.normalizeFacts({}).facts }).violations, []);
});

// ---- spectoflow deliver ----------------------------------------------------------------------------------------------------

test('spectoflow deliver to an ssh environment: a policy gate needs a person — an agent with no terminal is refused, yolo or not', async () => {
  const d = project({ mode: 'yolo', rules: ['- gate on:profile=deliver when:target=vps reason:"remote servers need a person"'] });
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), environments: { prod: { type: 'ssh', host: 'app.example.com', user: 'deploy', path: '/srv/app' } } }));
  const lines = [], questions = [];
  const run = (approveFn) => deliverCli.main(['deliver', '--env=prod'], { cwd: d, out: (l) => lines.push(l), deliverOpts: { approve: approveFn, exec: async () => ({ code: 1, output: 'stub' }) } });
  const code = await run(async (q) => { questions.push(q); return false; });
  assert.strictEqual(code, 1);
  assert.match(questions[0], /Deliver to prod \(ssh\)\? Policy asks: remote servers need a person/);
  assert.match(lines.join('\n'), /policy-approval.*policy: delivering to prod needs the user's approval/);
  // the same command when the person says yes goes on to deliver (the stubbed exec fails it, which is not the policy's business)
  lines.length = 0;
  await run(async () => true);
  assert.doesNotMatch(lines.join('\n'), /policy-approval/);
  // json output carries the code
  lines.length = 0;
  const c = await deliverCli.main(['deliver', '--env=prod', '--json'], { cwd: d, out: (l) => lines.push(l), deliverOpts: { approve: async () => false } });
  assert.strictEqual(c, 1);
  assert.strictEqual(JSON.parse(lines.join('\n')).code, 'policy-approval');
  // with no gate rule nothing is asked
  fs.writeFileSync(path.join(d, '.spectoflow', 'policy.md'), block('- limit files:5'));
  const q2 = [];
  await deliverCli.main(['deliver', '--env=prod'], { cwd: d, out: () => {}, deliverOpts: { approve: async (q) => { q2.push(q); return false; }, exec: async () => ({ code: 1, output: '' }) } });
  assert.deepStrictEqual(q2, []);
});
