'use strict';
// Governance when the agent drives the flow itself (`spectoflow next` / `done`, no dashboard runner — D88): a policy gate is not handed
// out and not the agent's to approve, a forbidden write or too many files refuses `done`, a spent budget refuses `next`.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const store = require('../lib/store');
const flow = require('../lib/flow');
const guard = require('../lib/flow/agent-guard');
const cli = require('../lib/flow/cli');
const runGuard = require('../lib/run-guard');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const block = (...lines) => '# Policy\n\n```policy\n' + lines.join('\n') + '\n```\n';
const WORKFLOW = '- [x] Plan {cap:planning skill:write-plan}\n- [x] Develop {cap:implementation skill:implement}\n- [x] Ship {cap:implementation skill:implement policy}\n';

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-agguard-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(BASE, '.spectoflow', 'memory.md'), '# Project memory\n\n## Project\n- Test: node ok.js\n');
  fs.writeFileSync(path.join(BASE, 'ok.js'), 'process.exit(0);');
  return BASE;
}
function project({ rules, workflow = WORKFLOW, mode = 'autopilot', cfg = {}, useGit = true } = {}) {
  const d = tmpDir('stf-agguard-');
  fs.cpSync(base(), d, { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  if (rules) fs.writeFileSync(path.join(d, '.spectoflow', 'policy.md'), block(...rules));
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode, ...cfg }, null, 2));
  if (useGit) {
    fs.writeFileSync(path.join(d, '.gitignore'), '.spectoflow/runtime.json\n.spectoflow/runs/\n.env\n');
    git(d, 'init', '-q', '-b', 'main'); git(d, 'config', 'user.email', 'a@b.c'); git(d, 'config', 'user.name', 'A');
    git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init');
  }
  return d;
}
async function sf(d, args, opts = {}) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l), ...opts });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const write = (d, rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), text); };

// ---- the policy gate --------------------------------------------------------------------------------------------------

test('next: a step behind a policy gate is not handed out — the user is asked, the exit is non-zero, the step waits (yolo included)', async () => {
  const d = project({ mode: 'yolo', workflow: '- [x] Ship {cap:implementation skill:implement policy}\n' });
  const r = await sf(d, ['next', '--request', 'ship it', '--json']);
  assert.strictEqual(r.code, 1);
  const j = r.json();
  assert.deepStrictEqual([j.ready, j.awaiting], [[], ['ship']]);
  assert.strictEqual(j.refused[0].code, 'policy-gate');
  assert.match(j.refused[0].question, /needs your approval/);
  assert.strictEqual(j.status, 'awaiting_approval');
  const t = await sf(d, ['next']);
  assert.match(t.out, /NOT handed out/);
  assert.match(t.out, /Tell the user, in these words/);
});

test('next: other steps are still handed out beside a gated one (exit 0), and the gated one is flagged', async () => {
  const d = project({ workflow: '- [x] Plan {cap:planning skill:write-plan}\n- [x] Docs {cap:implementation skill:implement needs:Plan}\n- [x] Ship {cap:implementation skill:implement policy needs:Plan}\n' });
  await sf(d, ['next', '--request', 'x']);
  await sf(d, ['done', 'plan', '--summary', 'p']);
  const r = await sf(d, ['next', '--json']);
  const j = r.json();
  assert.deepStrictEqual([j.ready, j.awaiting], [['docs'], ['ship']]);
  assert.strictEqual(r.code, 0, 'there is work to do, so the call succeeds; the gated step is flagged');
  assert.strictEqual(j.refused[0].step, 'ship');
  await sf(d, ['done', 'docs', '--summary', 'd']);
  assert.strictEqual((await sf(d, ['next', '--json'])).code, 1, 'now nothing else can proceed');
});

test('flow approve of a policy gate needs a person at a terminal: an agent session is refused, the terminal answer is honoured', async () => {
  const d = project({ workflow: '- [x] Ship {cap:implementation skill:implement policy}\n' });
  await sf(d, ['next', '--request', 'x']);
  const noTerminal = await sf(d, ['flow', 'approve', 'ship'], { approve: async () => false });
  assert.strictEqual(noTerminal.code, 1);
  assert.match(noTerminal.out, /policy-approval/);
  assert.strictEqual(flow.load(d, flow.active(d, 'agent').id).nodes.ship.state, 'awaiting_approval', 'still waiting');
  // the real default: this test process has no terminal
  const real = await sf(d, ['flow', 'approve', 'ship']);
  assert.strictEqual(real.code, 1);
  assert.match(real.out, /needs the user's own approval/);
  // a person answers yes
  let asked = '';
  const yes = await sf(d, ['flow', 'approve', 'ship'], { approve: async (q) => { asked = q; return true; } });
  assert.strictEqual(yes.code, 0);
  assert.match(asked, /Approve "Ship"/);
  assert.strictEqual(flow.load(d, flow.active(d, 'agent').id).nodes.ship.state, 'running');
});

test('flow approve --deny needs no terminal (declining only stops the run); a user gate is still the agent\'s to relay', async () => {
  const d = project({ workflow: '- [x] Ship {cap:implementation skill:implement policy}\n' });
  await sf(d, ['next', '--request', 'x']);
  const deny = await sf(d, ['flow', 'approve', 'ship', '--deny']);
  assert.strictEqual(deny.code, 0);
  const e = project({ mode: 'manual', workflow: '- [x] Plan {cap:planning skill:write-plan gate:user}\n' });
  await sf(e, ['next', '--request', 'x']);
  const ok = await sf(e, ['flow', 'approve', 'plan'], { approve: async () => { throw new Error('a user gate must not ask the terminal'); } });
  assert.strictEqual(ok.code, 0);
});

test('a policy sign-off is the person\'s too', async () => {
  const d = project({ rules: ['- signoff on:cap=implementation reason:"a human signs it off"'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  const done = await sf(d, ['done', 'develop', '--summary', 'built']);
  assert.match(done.out, /waits for the user's sign-off/);
  const refused = await sf(d, ['flow', 'approve', 'develop'], { approve: async () => false });
  assert.strictEqual(refused.code, 1);
  assert.match(refused.out, /policy-approval/);
  const ok = await sf(d, ['flow', 'approve', 'develop'], { approve: async () => true });
  assert.strictEqual(ok.code, 0);
});

// ---- forbidden paths and the file limit at `done` ----------------------------------------------------------------------

test('done: a forbidden path written since `next` refuses the step; undoing the change lets it through', async () => {
  const d = project({ rules: ['- forbid path:"secrets/**",".env" reason:"people change these"'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  assert.ok(fs.existsSync(guard.fileOf(d, flow.active(d, 'agent').id, 'develop')), 'a snapshot is kept for the step');
  write(d, 'src/ok.js', 'fine');
  write(d, '.env', 'KEY=1');                       // gitignored: only the fingerprint walk sees it
  write(d, 'secrets/db.json', '{}');
  const r = await sf(d, ['done', 'develop', '--summary', 'built', '--json']);
  assert.strictEqual(r.code, 1);
  const j = r.json();
  assert.strictEqual(j.refused, 'policy');
  assert.deepStrictEqual(j.violations.map((v) => v.path).sort(), ['.env', 'secrets/db.json']);
  assert.strictEqual(flow.load(d, j.run).nodes.develop.state, 'running', 'the step stays running');
  assert.ok(flow.runs.log(d, j.run).some((e) => e.type === 'policy-refused'), 'and the refusal is in the run log');
  fs.rmSync(path.join(d, '.env')); fs.rmSync(path.join(d, 'secrets'), { recursive: true });
  const ok = await sf(d, ['done', 'develop', '--summary', 'built']);
  assert.strictEqual(ok.code, 0);
  assert.match(ok.out, /Develop done/);
  assert.ok(!fs.existsSync(guard.fileOf(d, j.run, 'develop')), 'the snapshot is removed once the step is done');
});

test('done: a forbidden file that was ALREADY modified before the step is not blamed on it', async () => {
  const d = project({ rules: ['- forbid path:".env"'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  write(d, '.env', 'old');
  await sf(d, ['next', '--request', 'x']);
  write(d, 'src/a.js');
  const ok = await sf(d, ['done', 'develop', '--summary', 'x']);
  assert.strictEqual(ok.code, 0, ok.out);
});

test('done: the policy file itself and the governance keys of config.json are protected (built in)', async () => {
  const d = project({ workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  fs.appendFileSync(path.join(d, '.spectoflow', 'policy.md'), '\n- limit files:9999\n');
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), budgets: { perDay: 1000 } }));
  const r = await sf(d, ['done', 'develop', '--json']);
  assert.strictEqual(r.code, 1);
  const codes = r.json().violations.map((v) => v.code);
  assert.ok(codes.includes('forbidden-path') && codes.includes('governance-config'), codes.join());
});

test('done: more files than `limit files:` allows refuses the step', async () => {
  const d = project({ rules: ['- limit files:3 reason:"small steps"'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  for (let i = 0; i < 5; i++) write(d, `src/f${i}.js`);
  const r = await sf(d, ['done', 'develop', '--json']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json().violations[0].code, 'too-many-files');
  for (let i = 0; i < 3; i++) fs.rmSync(path.join(d, `src/f${i}.js`));
  assert.strictEqual((await sf(d, ['done', 'develop'])).code, 0);
});

test('done: a step committed to git during the step is counted too (the base commit is recorded)', async () => {
  const d = project({ rules: ['- limit files:2'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  for (let i = 0; i < 4; i++) write(d, `src/c${i}.js`);
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'sneaky');
  const r = await sf(d, ['done', 'develop', '--json']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json().violations[0].code, 'too-many-files');
});

test('done: a step that was not started with `next` has no snapshot — said, never pretended', async () => {
  const d = project({ rules: ['- forbid path:".env"'], workflow: '- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  const id = flow.active(d, 'agent').id;
  fs.rmSync(guard.fileOf(d, id, 'develop'));
  write(d, '.env', 'x');
  const r = await sf(d, ['done', 'develop', '--json']);
  assert.strictEqual(r.code, 0, 'nothing can be compared with');
  assert.match(r.json().unchecked[0], /no snapshot/);
});

test('run-guard: a snapshot is plain data that another process can finish (round trip)', () => {
  const d = project({ rules: ['- forbid path:"x/**"', '- limit files:1'], workflow: '- [x] A {cap:implementation skill:implement}\n' });
  const rules = [...require('../lib/policy').load(d).rules];
  const g = runGuard.begin({ cwd: d, rules, facts: {} });
  const snap = JSON.parse(JSON.stringify(g.snapshot()));
  write(d, 'x/y.js'); write(d, 'z.js');
  const r = runGuard.begin({ cwd: d, rules, facts: {}, base: snap }).finish();
  assert.deepStrictEqual(r.violations.map((v) => v.code).sort(), ['forbidden-path', 'too-many-files']);
});

// ---- budgets ---------------------------------------------------------------------------------------------------------

test('next: a spent day budget refuses to hand out a step (budget-exceeded) — nothing starts, and it is logged on an existing run', async () => {
  const d = project({ cfg: { budgets: { perDay: 1 } }, workflow: '- [x] Plan {cap:planning skill:write-plan}\n- [x] Develop {cap:implementation skill:implement}\n' });
  const first = await sf(d, ['next', '--request', 'x', '--json']);
  assert.strictEqual(first.code, 0);
  store.updateRuntime(d, (rt) => { rt.usage = { byDay: { [new Date().toISOString().slice(0, 10)]: { runs: 1, costRuns: 1, costUsd: 1.5, inputTokens: 10 } } }; return rt; });
  const r = await sf(d, ['next', '--json']);
  assert.strictEqual(r.code, 1);
  const j = r.json();
  assert.strictEqual(j.refused, 'budget-exceeded');
  assert.match(j.message, /daily budget reached/);
  assert.ok(flow.runs.log(d, flow.active(d, 'agent').id).some((e) => e.type === 'budget-exceeded'));
  // no run in progress: a new request is refused before any run is created
  flow.abort(d, flow.active(d, 'agent').id);
  const before = flow.runs.list(d).length;
  const again = await sf(d, ['next', '--request', 'another', '--json']);
  assert.strictEqual(again.code, 1);
  assert.strictEqual(flow.runs.list(d).length, before);
});

test('next: the per-task budget counts what was recorded for that task only', async () => {
  const d = project({ cfg: { budgets: { perTask: 0.5 } } });
  store.updateRuntime(d, (rt) => { rt.usage = { byTask: { 'T-001': { runs: 1, costRuns: 1, costUsd: 0.9 } } }; return rt; });
  fs.writeFileSync(path.join(d, 'plans.md'), '');
  const other = await sf(d, ['next', '--request', 'unrelated', '--json']);
  assert.strictEqual(other.code, 0, 'a request with no task is not charged to T-001');
  flow.abort(d, flow.active(d, 'agent').id);
  assert.strictEqual(guard.budgetBlock(d, { task: 'T-001' }).code, 'budget-exceeded');
  assert.strictEqual(guard.budgetBlock(d, { task: 'T-002' }), null);
});

test('done --tokens/--usd records what the agent reports as the agent-session agent (counted by the budgets)', async () => {
  const d = project({ cfg: { budgets: { perDay: 2 } }, workflow: '- [x] Plan {cap:planning skill:write-plan}\n- [x] Develop {cap:implementation skill:implement}\n' });
  await sf(d, ['next', '--request', 'x']);
  await sf(d, ['done', 'plan', '--summary', 'p', '--usd', '2.5', '--tokens', '12000']);
  const u = store.readRuntime(d).usage;
  assert.strictEqual(u.byAgent['agent-session'].costUsd, 2.5);
  assert.strictEqual(u.byAgent['agent-session'].inputTokens, 12000);
  const r = await sf(d, ['next', '--json']);
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.json().refused, 'budget-exceeded');
});

test('no budget, no policy rules of its own: next and done behave as before (nothing refused)', async () => {
  const d = project({ useGit: false, workflow: '- [x] Plan {cap:planning skill:write-plan}\n' });
  assert.strictEqual((await sf(d, ['next', '--request', 'x'])).code, 0);
  write(d, 'anything.js');
  assert.strictEqual((await sf(d, ['done', 'plan', '--summary', 'ok'])).code, 0);
});
