'use strict';
// The dashboard follows an agent into the git worktree it made for itself (D94): Claude Code in "auto mode" builds in
// `.claude/worktrees/<name>` while the dashboard reads the user's checkout and used to show nothing at all.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

process.env.SPECTOFLOW_HOME = tmpDir('stf-follow-home-');
const follow = require('../lib/follow');
const worktree = require('../lib/worktree');
const store = require('../lib/store');
const flow = require('../lib/flow');
const flowCli = require('../lib/flow/cli');
const followCli = require('../lib/follow-cli');
const { ops, OpError } = require('../lib/dashboard/ops');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const PLAN = '# Plan\n\n## Build\n\n- [ ] T-001 First thing @dev\n- [ ] T-002 Second thing @dev\n';
const later = (file, secs) => { const t = new Date(Date.now() + secs * 1000); fs.utimesSync(file, t, t); };

// A real project (`spectoflow init`, which makes its own first commit) and, optionally, a worktree the way Claude Code makes one.
function project({ worktreeName = 'work', branch = `worktree-${worktreeName}`, makeWorktree = true } = {}) {
  const top = fs.realpathSync(tmpDir('stf-follow-'));
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.email', 'dev@example.com'); git(top, 'config', 'user.name', 'Dev');
  fs.writeFileSync(path.join(top, 'package.json'), '{"scripts":{"test":"node --test"}}\n');
  const r = spawnSync(process.execPath, [BIN, 'init', top, '--agent=claude'], { encoding: 'utf8', env: { ...process.env } });
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  git(top, 'add', 'package.json'); git(top, 'commit', '-q', '-m', 'package.json');
  const out = { top };
  if (makeWorktree) {
    out.wt = path.join(top, '.claude', 'worktrees', worktreeName);
    git(top, 'worktree', 'add', '-q', '-b', branch, out.wt, 'HEAD');
    out.branch = branch;
  }
  return out;
}
// What the agent did in its worktree: a spec, a plan, some code, committed.
function work(wt, { commit = true } = {}) {
  fs.mkdirSync(path.join(wt, 'plans'), { recursive: true }); fs.mkdirSync(path.join(wt, 'specs'), { recursive: true }); fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'plans', 'app.md'), PLAN);
  fs.writeFileSync(path.join(wt, 'specs', 'app.md'), '# The app\n');
  fs.writeFileSync(path.join(wt, 'src', 'app.js'), 'module.exports = 1;\n');
  if (commit) { git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'build the app'); }
}
const tasksOf = (root) => store.readPlans(root).flatMap((p) => p.phases.flatMap((ph) => ph.tasks));
const browser = () => ({ emit: () => {}, browser: true });

test('the worktree an agent made for itself is followed: its plans, specs and run are what the dashboard reads', async () => {
  const { top, wt, branch } = project();
  work(wt);
  assert.deepStrictEqual(tasksOf(top), [], 'the checkout is empty — what the owner saw');
  const r = follow.resolve(top, { fresh: true });
  assert.ok(r.active, 'followed');
  assert.strictEqual(r.active.branch, branch);
  assert.strictEqual(fs.realpathSync(follow.viewRoot(top)), fs.realpathSync(wt));
  assert.strictEqual(r.active.ahead, 1);
  const p = await ops['project.read'](top);
  assert.strictEqual(p.plans[0].phases[0].tasks.length, 2, 'the tasks of the worktree');
  assert.deepStrictEqual(p.specs, ['app.md']);
  assert.strictEqual(p.followed.branch, branch);
  assert.strictEqual(p.followed.working, false);
  assert.strictEqual(p.followed.ahead, 1);
  assert.ok(p.config && p.projectName, 'config and name stay the project\'s own');
});

test('a run in the worktree shows as the project\'s run, live; "working" is a run going on right now', async () => {
  const { top, wt } = project();
  work(wt);
  const started = flow.startRun(wt, { request: 'Build the app', driver: 'agent' });
  let p = await ops['project.read'](top);
  assert.strictEqual(p.flow.run.id, started.state.runId);
  assert.strictEqual(p.followed.working, true);
  assert.strictEqual(p.followed.run.status, 'running');
  flow.abort(wt, started.state.runId, 'done for the test');
  follow.forget(top);
  p = await ops['project.read'](top);
  assert.strictEqual(p.followed.working, false, 'a finished run is not "working"');
});

test('not followed: nothing new there, a merged and clean worktree, a task\'s own worktree (D79), the checkout\'s own newer work', () => {
  // nothing but the copy of the checkout
  const a = project(); assert.strictEqual(follow.resolve(a.top, { fresh: true }).active, null);
  // a task's worktree is spectoflow's own business
  const b = project({ worktreeName: 'T-001', branch: 'spectoflow/T-001' }); work(b.wt);
  assert.strictEqual(follow.resolve(b.top, { fresh: true }).active, null);
  // the user keeps working in their checkout: their newer plan wins
  const c = project(); work(c.wt);
  fs.mkdirSync(path.join(c.top, 'plans'), { recursive: true });
  fs.writeFileSync(path.join(c.top, 'plans', 'mine.md'), '# Mine\n\n## X\n- [ ] T-009 mine\n');
  later(path.join(c.top, 'plans', 'mine.md'), 120);
  assert.strictEqual(follow.resolve(c.top, { fresh: true }).active, null, 'the user\'s own, newer work is shown');
  // merged: nothing left to bring
  const d = project(); work(d.wt);
  assert.ok(follow.resolve(d.top, { fresh: true }).active);
  git(d.top, 'merge', '--no-ff', '-q', '-m', 'merge', d.branch);
  assert.strictEqual(follow.resolve(d.top, { fresh: true }).active, null, 'the work is in the checkout now');
});

test('Claude Code links the worktree\'s gitignored runs folder to the checkout\'s: the plans decide, and that link is not "work"', () => {
  const { top, wt } = project();
  work(wt);
  const runs = path.join(wt, '.spectoflow', 'runs');
  fs.mkdirSync(path.join(top, '.spectoflow', 'runs'), { recursive: true });
  fs.symlinkSync(path.join(top, '.spectoflow', 'runs'), runs);
  flow.startRun(top, { request: 'A run both sides see', driver: 'agent' });
  const r = follow.resolve(top, { fresh: true });
  assert.ok(r.active, 'followed by its plans although the runs are the same on both sides');
  assert.strictEqual(r.active.dirty, false, 'a linked runs folder and a .claude folder are not uncommitted work');
});

test('several worktrees: the one with the most recent activity', () => {
  const { top, wt } = project();
  work(wt);
  const second = path.join(top, '.claude', 'worktrees', 'other');
  git(top, 'worktree', 'add', '-q', '-b', 'worktree-other', second, 'HEAD');
  work(second);
  fs.writeFileSync(path.join(second, 'plans', 'app.md'), PLAN + '- [ ] T-003 third\n');
  later(path.join(second, 'plans', 'app.md'), 60);
  assert.strictEqual(follow.resolve(top, { fresh: true }).active.branch, 'worktree-other');
});

test('a project in a sub-folder of the repository is followed in the same sub-folder', () => {
  const top = fs.realpathSync(tmpDir('stf-follow-sub-'));
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'd@e.f'); git(top, 'config', 'user.name', 'D');
  const sub = path.join(top, 'apps', 'site'); fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'package.json'), '{}\n');
  const r = spawnSync(process.execPath, [BIN, 'init', sub, '--agent=claude'], { encoding: 'utf8', env: { ...process.env } });
  assert.strictEqual(r.status, 0, r.stderr);
  git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'all', '--allow-empty');
  const wt = path.join(top, '.claude', 'worktrees', 'w');
  git(top, 'worktree', 'add', '-q', '-b', 'worktree-w', wt, 'HEAD');
  work(path.join(wt, 'apps', 'site'));
  const a = follow.resolve(sub, { fresh: true }).active;
  assert.ok(a);
  assert.strictEqual(fs.realpathSync(a.cwd), fs.realpathSync(path.join(wt, 'apps', 'site')));
});

test('edits made in the dashboard land where the work is: a status (with its history), a comment, memory, a file', async () => {
  const { top, wt } = project();
  work(wt);
  await ops['task.update'](top, { id: 'T-001', patch: { status: 'done' } }, { emit: () => {} });
  const t1 = tasksOf(wt).find((t) => t.id === 'T-001');
  assert.strictEqual(t1.status, 'done');
  assert.deepStrictEqual([t1.history[0].from, t1.history[0].to, t1.history[0].by], ['todo', 'done', 'me'], 'a click is written "@me"');
  assert.deepStrictEqual(tasksOf(top), [], 'the checkout is not touched');
  await ops['task.comment'](top, { id: 'T-002', text: 'looks good' }, { emit: () => {} });
  assert.deepStrictEqual(tasksOf(wt).find((t) => t.id === 'T-002').comments, ['@me: looks good']);
  await ops['memory.add'](top, { category: 'conventions', text: 'Use tabs' }, { emit: () => {} });
  assert.match(fs.readFileSync(path.join(wt, '.spectoflow', 'memory.md'), 'utf8'), /Use tabs/);
  const tree = await ops['files.tree'](top);
  assert.ok(JSON.stringify(tree).includes('app.js'), 'the Files tab shows the worktree\'s code');
});

test('bring the work in: a merge into the checkout\'s branch, the runs copied, the dashboard goes back to the checkout', async () => {
  const { top, wt, branch } = project();
  work(wt);
  fs.writeFileSync(path.join(wt, 'src', 'extra.js'), '// left uncommitted by the agent\n');
  const started = flow.startRun(wt, { request: 'Build', driver: 'agent' });
  flow.abort(wt, started.state.runId);
  follow.forget(top);
  const r = await ops['follow.bring'](top, { branch }, browser());
  assert.strictEqual(r.into, 'main');
  assert.ok(fs.existsSync(path.join(top, 'src', 'app.js')), 'the code is in the checkout');
  assert.ok(fs.existsSync(path.join(top, 'src', 'extra.js')), 'what the agent left uncommitted was saved first');
  assert.strictEqual(tasksOf(top).length, 2);
  assert.match(git(top, 'log', '-1', '--format=%s'), /^Merge worktree-work/);
  assert.ok(fs.existsSync(path.join(top, '.spectoflow', 'runs', started.state.runId, 'state.json')), 'the run is copied: gitignored, a merge never carries it');
  assert.strictEqual(git(top, 'status', '--porcelain', '--', '.', ':!.claude'), '', 'nothing left over in the checkout');
  const p = await ops['project.read'](top);
  assert.strictEqual(p.followed, null, 'merged: the checkout is shown again');
  assert.strictEqual(p.flow.run.id, started.state.runId);
});

test('bring the work in: refused while the agent works there, while the checkout has unsaved changes, with a stale branch, remotely, or from a script', async () => {
  const { top, wt, branch } = project();
  work(wt);
  const started = flow.startRun(wt, { request: 'Build', driver: 'agent' });
  await assert.rejects(ops['follow.bring'](top, { branch }, browser()), (e) => e instanceof OpError && e.status === 409 && /still working/.test(e.message));
  flow.abort(wt, started.state.runId); follow.forget(top);
  fs.writeFileSync(path.join(top, 'package.json'), '{"changed":true}\n');
  await assert.rejects(ops['follow.bring'](top, { branch }, browser()), (e) => e.status === 409 && /not saved yet \(package\.json\)/.test(e.message));
  git(top, 'checkout', '-q', '--', 'package.json');
  await assert.rejects(ops['follow.bring'](top, { branch: 'worktree-other' }, browser()), (e) => e.status === 409 && /changed since/.test(e.message));
  await assert.rejects(ops['follow.bring'](top, { branch }, { emit: () => {}, remote: true, browser: true }), (e) => e.status === 404);
  await assert.rejects(ops['follow.bring'](top, { branch }, { emit: () => {} }), (e) => e.status === 403, 'a script on the machine is not the page');
  assert.ok(!fs.existsSync(path.join(top, 'src', 'app.js')), 'nothing was merged by any of those');
});

test('a conflict aborts the merge and changes nothing', async () => {
  const { top, wt, branch } = project();
  fs.writeFileSync(path.join(top, 'shared.txt'), 'one\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'shared');
  git(wt, 'merge', '-q', 'main');
  work(wt);
  fs.writeFileSync(path.join(wt, 'shared.txt'), 'from the worktree\n'); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'wt edit');
  fs.writeFileSync(path.join(top, 'shared.txt'), 'from the checkout\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'checkout edit');
  const before = git(top, 'rev-parse', 'HEAD');
  await assert.rejects(ops['follow.bring'](top, { branch }, browser()), (e) => e.status === 409 && /nothing was changed/.test(e.message));
  assert.strictEqual(git(top, 'rev-parse', 'HEAD'), before);
  assert.strictEqual(git(top, 'status', '--porcelain', '--', '.', ':!.claude'), '');
  assert.strictEqual(fs.readFileSync(path.join(top, 'shared.txt'), 'utf8'), 'from the checkout\n');
});

test('spectoflow next, run in a linked worktree, says so and how to bring the work back; in the checkout it says nothing', async () => {
  const { top, wt, branch } = project();
  const run = async (cwd, args) => { const lines = []; const code = await flowCli.main(args, { cwd, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };
  const inWt = await run(wt, ['next', '--request', 'Build it', '--facts', 'size=quick,type=bugfix', '--by', 'claude-code', '--model', 'claude-sonnet-5-5']);
  assert.match(inWt.out, /git worktree/);
  assert.match(inWt.out, /isolated copy of your project/);
  assert.match(inWt.out, new RegExp(branch));
  assert.match(inWt.out, /spectoflow bring/);
  const j = JSON.parse((await run(wt, ['next', '--json'])).out);
  assert.strictEqual(j.worktree.branch, branch);
  assert.strictEqual(j.worktree.bring, 'spectoflow bring');
  assert.deepStrictEqual([j.by.agent, j.by.label, j.by.model], ['claude-code', 'Claude Code', 'claude-sonnet-5-5']);
  const inTop = await run(top, ['next', '--request', 'Build it', '--facts', 'size=quick,type=bugfix']);
  assert.ok(!/git worktree/.test(inTop.out));
});

test('spectoflow bring, run from the worktree: the agent brings its own work back (and says what happened)', () => {
  const { top, wt } = project();
  work(wt);
  const lines = [];
  const code = followCli.main([], { cwd: wt, out: (l) => lines.push(l) });
  assert.strictEqual(code, 0, lines.join('\n'));
  assert.match(lines.join('\n'), /is merged into main/);
  assert.ok(fs.existsSync(path.join(top, 'src', 'app.js')));
  const again = []; // nothing left to merge is still a success of git, not an error
  followCli.main(['--json'], { cwd: wt, out: (l) => again.push(l) });
  assert.strictEqual(JSON.parse(again.join('\n')).ok, true);
  // from a checkout with nothing to bring: a clear message and exit 1
  const lone = project({ makeWorktree: false }); const msg = [];
  assert.strictEqual(followCli.main([], { cwd: lone.top, out: (l) => msg.push(l) }), 1);
  assert.match(msg.join('\n'), /no work to bring/);
});

test('spectoflow bring refuses while the user\'s checkout has unsaved changes', () => {
  const { top, wt } = project();
  work(wt);
  fs.writeFileSync(path.join(top, 'package.json'), '{"x":1}\n');
  const lines = [];
  assert.strictEqual(followCli.main([], { cwd: wt, out: (l) => lines.push(l) }), 1);
  assert.match(lines.join('\n'), /not saved yet/);
  assert.ok(!fs.existsSync(path.join(top, 'src', 'app.js')));
});

test('the brain tells the agent, the real binary has `bring`, the hub lists projects by the followed work', () => {
  const brain = fs.readFileSync(path.join(__dirname, '..', 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.match(brain, /git worktree/);
  assert.match(brain, /spectoflow bring/);
  assert.match(brain, /--by <agent id> --model <model id>/);
  assert.ok(Buffer.byteLength(brain) <= 12000, `the brain is ${Buffer.byteLength(brain)} bytes`);
  const r = spawnSync(process.execPath, [BIN, 'help'], { encoding: 'utf8' });
  assert.match(r.stdout, /bring/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard', 'hub-server.js'), 'utf8'), /follow\.viewRoot\(root\)/);
});

test('worktree.listAll reads git worktree list --porcelain: main first, branch names short, locked flagged', () => {
  const { top, wt, branch } = project();
  const all = worktree.listAll(top);
  assert.strictEqual(all.length, 2);
  assert.strictEqual(all[0].main, true);
  assert.strictEqual(all[0].branch, 'main');
  assert.strictEqual(fs.realpathSync(all[1].path), fs.realpathSync(wt));
  assert.strictEqual(all[1].branch, branch);
  git(top, 'worktree', 'lock', wt);
  assert.strictEqual(worktree.listAll(top)[1].locked, true);
  git(top, 'worktree', 'unlock', wt);
});

// D96c — the dashboard leaves its preferences uncommitted in the checkout's config.json; the agent's branch changed the same file.
const cfgPath = (root) => path.join(root, '.spectoflow', 'config.json');
const readCfg = (root) => JSON.parse(fs.readFileSync(cfgPath(root), 'utf8'));
function editCfg(root, fn) { const c = readCfg(root); fn(c); fs.writeFileSync(cfgPath(root), JSON.stringify(c, null, 2) + '\n'); }
function branchConfig(wt, fn) { work(wt); editCfg(wt, fn); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'config on the branch'); }

test('bring the work in with the checkout\'s config.json changed by the dashboard and by the branch: both kept, the person\'s keys win, still uncommitted', async () => {
  const { top, wt, branch } = project();
  branchConfig(wt, (c) => { c.profile = 'standard'; c.modules = ['devops']; c.language = 'fr'; });
  follow.forget(top);
  editCfg(top, (c) => { c.mode = 'autopilot'; c.language = 'de'; });   // the dashboard: mode, and the same key `language` as the branch
  const r = await ops['follow.bring'](top, { branch }, browser());
  assert.strictEqual(r.into, 'main');
  const merged = readCfg(top);
  assert.strictEqual(merged.mode, 'autopilot', 'the person\'s setting');
  assert.strictEqual(merged.profile, 'standard', 'the branch\'s keys came in');
  assert.deepStrictEqual(merged.modules, ['devops']);
  assert.strictEqual(merged.language, 'de', 'same key on both sides: the checkout wins');
  assert.ok(fs.readFileSync(cfgPath(top), 'utf8').endsWith('}\n'));
  assert.strictEqual(git(top, 'status', '--porcelain', '--', '.spectoflow/config.json'), 'M .spectoflow/config.json', 'left uncommitted like before');
  assert.strictEqual(JSON.parse(git(top, 'show', 'HEAD:.spectoflow/config.json')).language, 'fr', 'the commit itself carries the branch\'s value');
  assert.ok(fs.existsSync(path.join(top, 'src', 'app.js')));
});

test('a key the checkout removed stays removed after the bring', async () => {
  const { top, wt, branch } = project();
  branchConfig(wt, (c) => { c.profile = 'standard'; });
  follow.forget(top);
  const had = Object.keys(readCfg(top)).find((k) => k !== 'profile');
  editCfg(top, (c) => { delete c[had]; });
  await ops['follow.bring'](top, { branch }, browser());
  assert.ok(!(had in readCfg(top)));
  assert.strictEqual(readCfg(top).profile, 'standard');
});

test('a merge that fails for another reason puts the person\'s config.json back byte for byte', async () => {
  const { top, wt, branch } = project();
  fs.writeFileSync(path.join(top, 'shared.txt'), 'one\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'shared');
  git(wt, 'merge', '-q', 'main');
  work(wt);
  editCfg(wt, (c) => { c.profile = 'standard'; });
  fs.writeFileSync(path.join(wt, 'shared.txt'), 'from the worktree\n'); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'wt edit');
  fs.writeFileSync(path.join(top, 'shared.txt'), 'from the checkout\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'checkout edit');
  follow.forget(top);
  fs.writeFileSync(cfgPath(top), '{\n    "mode":   "autopilot",\n  "language": "en"\n}');   // odd formatting, no trailing newline
  const before = fs.readFileSync(cfgPath(top));
  const head = git(top, 'rev-parse', 'HEAD');
  await assert.rejects(ops['follow.bring'](top, { branch }, browser()), (e) => e.status === 409 && /nothing was changed/.test(e.message));
  assert.ok(fs.readFileSync(cfgPath(top)).equals(before), 'byte for byte');
  assert.strictEqual(git(top, 'rev-parse', 'HEAD'), head);
  assert.strictEqual(git(top, 'status', '--porcelain', '--', '.', ':!.claude'), 'M .spectoflow/config.json');
});

test('a config.json that cannot be read, changed on both sides: a clear message, not git\'s', async () => {
  const { top, wt, branch } = project();
  branchConfig(wt, (c) => { c.profile = 'standard'; });
  follow.forget(top);
  fs.writeFileSync(cfgPath(top), '{ "mode": "autopilot", \n');
  const before = fs.readFileSync(cfgPath(top));
  await assert.rejects(ops['follow.bring'](top, { branch }, browser()), (e) => e.status === 409 && /settings file \.spectoflow\/config\.json has changes that are not saved and could not be read/.test(e.message) && !/Git said/.test(e.message));
  assert.ok(fs.readFileSync(cfgPath(top)).equals(before));
});

test('git\'s "would be overwritten by merge" for another file becomes plain words listing the files, git\'s text kept in detail', () => {
  const { top, wt } = project();
  fs.writeFileSync(path.join(top, 'notes.txt'), 'one\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'notes');
  git(wt, 'merge', '-q', 'main');
  fs.writeFileSync(path.join(wt, 'notes.txt'), 'two\n'); git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'notes on the branch');
  fs.writeFileSync(path.join(top, 'notes.txt'), 'unsaved\n');
  assert.throws(() => worktree.mergeBranch(top, 'worktree-work', 'm'), (e) => e instanceof worktree.GitError && e.status === 409 && /notes\.txt/.test(e.message) && /not saved yet/.test(e.message) && !/Git said/.test(e.message) && typeof e.detail === 'string' && e.detail.length > 0 && e.files[0] === 'notes.txt');
  assert.strictEqual(fs.readFileSync(path.join(top, 'notes.txt'), 'utf8'), 'unsaved\n');
});

test('spectoflow bring, run from the worktree, keeps the checkout\'s settings too', () => {
  const { top, wt } = project();
  branchConfig(wt, (c) => { c.profile = 'standard'; });
  follow.forget(top);
  editCfg(top, (c) => { c.mode = 'autopilot'; });
  const r = spawnSync(process.execPath, [BIN, 'bring'], { cwd: wt, encoding: 'utf8', env: { ...process.env } });
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  assert.strictEqual(readCfg(top).mode, 'autopilot');
  assert.strictEqual(readCfg(top).profile, 'standard');
});
