'use strict';
// The machine's side of a team repository (D86), with the real git binary and a local bare repository standing in for GitHub:
// clone, fast-forward, and push a task's branch as ONE commit authored by the app with the member as co-author — never over
// commits spectoflow did not push.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const teamRepo = require('../lib/team-repo');
const worktree = require('../lib/worktree');
const repoAuth = require('../lib/repo-auth');
const { tmpDir } = require('./helpers/tmp');

const SECRET = 'ghs_FAKEinstallTokenFAKEinstallToken0123456789';
const ID = { GIT_AUTHOR_NAME: 'seed', GIT_AUTHOR_EMAIL: 'seed@example.com', GIT_COMMITTER_NAME: 'seed', GIT_COMMITTER_EMAIL: 'seed@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ID } }).trim();
const tmp = (n) => tmpDir(`stf-teamrepo-${n}-`);

function makeOrigin() {
  const base = tmp('origin');
  const bare = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  const seed = path.join(base, 'seed');
  execFileSync('git', ['clone', '-q', bare, seed], { stdio: 'pipe' });
  git(seed, 'checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'README.md'), '# app\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'first');
  git(seed, 'push', '-q', 'origin', 'main');
  const auth = repoAuth.normalizeRepoAuth({
    provider: 'github', host: 'github.com', cloneUrl: 'https://github.com/acme/widgets.git', defaultBranch: 'main', username: 'x-access-token', secret: SECRET,
    identity: { name: 'spectoflow[bot]', email: '777+spectoflow[bot]@users.noreply.github.com' }, coAuthor: { name: 'alice', email: 'alice@example.com' },
  });
  // The clone URL is a local path here (the real one is https and goes through the header): same code path, no network.
  return { base, bare, seed, auth: { ...auth, cloneUrl: bare } };
}
function commitInWorktree(wt, file, content, msg = 'agent work') {
  fs.writeFileSync(path.join(wt, file), content);
  execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=agent@local', 'add', '-A'], { cwd: wt });
  execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=agent@local', 'commit', '-q', '-m', msg], { cwd: wt });
}
const setHome = () => { process.env.SPECTOFLOW_HOME = tmp('home'); };

test('clone: the repository lands in the folder, nothing secret is left in its configuration; a non-empty folder is refused', async () => {
  const o = makeOrigin();
  const dir = path.join(tmp('clone'), 'widgets');
  const r = await teamRepo.cloneRepo({ dir, auth: o.auth });
  assert.strictEqual(r.branch, 'main');
  assert.ok(fs.existsSync(path.join(dir, 'README.md')));
  assert.ok(!fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8').includes(SECRET));
  await assert.rejects(teamRepo.cloneRepo({ dir, auth: o.auth }), (e) => e instanceof teamRepo.RepoError && e.status === 409);
});

test('what git says is scrubbed: a failing clone never carries the credential in its message', async () => {
  const dir = path.join(tmp('clone'), 'x');
  const auth = { ...makeOrigin().auth, cloneUrl: `/nonexistent/${SECRET}` };
  await assert.rejects(teamRepo.cloneRepo({ dir, auth }), (e) => { assert.ok(e instanceof teamRepo.RepoError); assert.ok(!e.message.includes(SECRET), e.message); assert.match(e.message, /git clone failed/); return true; });
});

test('sync fast-forwards the working tree to the remote branch; on another branch it only fetches; nothing new changes nothing', async () => {
  const o = makeOrigin();
  const dir = path.join(tmp('clone'), 'w');
  await teamRepo.cloneRepo({ dir, auth: o.auth });
  assert.strictEqual((await teamRepo.syncRepo({ dir, auth: o.auth })).updated, false);
  fs.writeFileSync(path.join(o.seed, 'NEW.md'), 'new\n'); git(o.seed, 'add', '-A'); git(o.seed, 'commit', '-q', '-m', 'second'); git(o.seed, 'push', '-q', 'origin', 'main');
  const r = await teamRepo.syncRepo({ dir, auth: o.auth });
  assert.strictEqual(r.updated, true);
  assert.ok(fs.existsSync(path.join(dir, 'NEW.md')));
  assert.strictEqual(r.after, git(o.seed, 'rev-parse', 'HEAD'));
  git(dir, 'checkout', '-q', '-b', 'elsewhere');
  fs.writeFileSync(path.join(o.seed, 'THIRD.md'), 'x\n'); git(o.seed, 'add', '-A'); git(o.seed, 'commit', '-q', '-m', 'third'); git(o.seed, 'push', '-q', 'origin', 'main');
  const moved = await teamRepo.syncRepo({ dir, auth: o.auth, branch: 'main' });
  assert.strictEqual(moved.updated, false);
  assert.match(moved.note, /fetched, not moved/);
  assert.ok(!fs.existsSync(path.join(dir, 'THIRD.md')), 'the checked-out branch was not touched');
  await assert.rejects(teamRepo.syncRepo({ dir, auth: o.auth, branch: '--upload-pack=x' }), (e) => e.status === 400);
});

test('a task becomes ONE commit authored by the app with the member as co-author, pushed to spectoflow/<id> only; a re-push replaces only its own work', async () => {
  setHome();
  const o = makeOrigin();
  const root = path.join(tmp('clone'), 'proj');
  await teamRepo.cloneRepo({ dir: root, auth: o.auth });
  const made = worktree.create(root, 'T-001');
  commitInWorktree(made.path, 'a.txt', 'a\n', 'step 1');
  commitInWorktree(made.path, 'b.txt', 'b\n', 'step 2');
  const message = repoAuth.commitMessage({ title: 'T-001: Add a and b', body: 'Task T-001.', coAuthor: o.auth.coAuthor });
  const main0 = git(root, 'rev-parse', 'main');

  const r1 = await teamRepo.pushTask({ root, taskId: 'T-001', base: made.base, message, auth: o.auth });
  assert.strictEqual(r1.branch, 'spectoflow/T-001');
  assert.strictEqual(r1.files, 2);
  assert.strictEqual(r1.replaced, false);
  // At the remote: one commit on top of where the task started, by the app, with the trailer; the tree is the agent's.
  assert.strictEqual(git(o.bare, 'rev-parse', 'spectoflow/T-001'), r1.sha);
  assert.strictEqual(git(o.bare, 'rev-list', '--count', `${made.base}..spectoflow/T-001`), '1');
  const [an, ae, cn, ce, body] = git(o.bare, 'log', '-1', '--format=%an%x1f%ae%x1f%cn%x1f%ce%x1f%B', 'spectoflow/T-001').split('\x1f');
  assert.deepStrictEqual([an, ae, cn, ce], ['spectoflow[bot]', '777+spectoflow[bot]@users.noreply.github.com', 'spectoflow[bot]', '777+spectoflow[bot]@users.noreply.github.com']);
  assert.ok(body.startsWith('T-001: Add a and b\n\nTask T-001.\n\nCo-authored-by: alice <alice@example.com>'));
  assert.strictEqual(git(o.bare, 'show', 'spectoflow/T-001:a.txt'), 'a'); assert.strictEqual(git(o.bare, 'show', 'spectoflow/T-001:b.txt'), 'b');
  // Nothing else moved: main (remote and local) is where it was; only that one branch exists beyond it.
  assert.strictEqual(git(o.bare, 'rev-parse', 'main'), main0);
  assert.strictEqual(git(root, 'rev-parse', 'main'), main0);
  assert.deepStrictEqual(git(o.bare, 'for-each-ref', '--format=%(refname)').split('\n').sort(), ['refs/heads/main', 'refs/heads/spectoflow/T-001']);
  assert.strictEqual(git(root, 'rev-parse', 'spectoflow/T-001'), r1.sha, 'the local task branch is the squashed commit');
  assert.ok(!git(root, 'config', '--get-regexp', 'remote').includes(SECRET));

  // The same push again: nothing to do.
  assert.strictEqual((await teamRepo.pushTask({ root, taskId: 'T-001', base: made.base, message, auth: o.auth, lastPushed: r1.sha })).sha, r1.sha);

  // Feedback: more work, pushed again — the app's own earlier push is replaced.
  commitInWorktree(made.path, 'c.txt', 'c\n', 'after review');
  const r2 = await teamRepo.pushTask({ root, taskId: 'T-001', base: made.base, message, auth: o.auth, lastPushed: r1.sha });
  assert.strictEqual(r2.replaced, true);
  assert.notStrictEqual(r2.sha, r1.sha);
  assert.strictEqual(git(o.bare, 'rev-parse', 'spectoflow/T-001'), r2.sha);
  assert.strictEqual(git(o.bare, 'rev-list', '--count', `${made.base}..spectoflow/T-001`), '1', 'still one commit');
  assert.strictEqual(git(o.bare, 'show', 'spectoflow/T-001:c.txt'), 'c');

  // Someone else pushes to the branch (a reviewer's fix): spectoflow refuses to overwrite it and puts its own branch back.
  const other = path.join(tmp('other'), 'o');
  execFileSync('git', ['clone', '-q', '-b', 'spectoflow/T-001', o.bare, other], { stdio: 'pipe' });
  fs.writeFileSync(path.join(other, 'review.txt'), 'fix\n'); git(other, 'add', '-A'); git(other, 'commit', '-q', '-m', 'reviewer fix'); git(other, 'push', '-q', 'origin', 'spectoflow/T-001');
  const theirs = git(o.bare, 'rev-parse', 'spectoflow/T-001');
  commitInWorktree(made.path, 'd.txt', 'd\n', 'more');
  const tipBefore = git(root, 'rev-parse', 'spectoflow/T-001');
  await assert.rejects(teamRepo.pushTask({ root, taskId: 'T-001', base: made.base, message, auth: o.auth, lastPushed: r2.sha }), (e) => e.status === 409 && /already exists in the repository with commits spectoflow did not push/.test(e.message));
  assert.strictEqual(git(o.bare, 'rev-parse', 'spectoflow/T-001'), theirs, 'the reviewer\'s commit is intact');
  assert.strictEqual(git(root, 'rev-parse', 'spectoflow/T-001'), tipBefore, 'the local branch is as it was');
  // …and a branch that exists with no record of our push is treated the same way.
  await assert.rejects(teamRepo.pushTask({ root, taskId: 'T-001', base: made.base, message, auth: o.auth }), (e) => e.status === 409);
});

test('a task that changed nothing pushes nothing; a bad id is refused; an unknown task is a 404', async () => {
  setHome();
  const o = makeOrigin();
  const root = path.join(tmp('clone'), 'proj');
  await teamRepo.cloneRepo({ dir: root, auth: o.auth });
  const made = worktree.create(root, 'T-002');
  const r = await teamRepo.pushTask({ root, taskId: 'T-002', base: made.base, message: 'x\n', auth: o.auth });
  assert.strictEqual(r.empty, true);
  assert.deepStrictEqual(git(o.bare, 'for-each-ref', '--format=%(refname)').split('\n'), ['refs/heads/main']);
  await assert.rejects(teamRepo.pushTask({ root, taskId: '../evil', base: made.base, message: 'x\n', auth: o.auth }), (e) => e.status === 400);
  await assert.rejects(teamRepo.pushTask({ root, taskId: 'T-404', base: made.base, message: 'x\n', auth: o.auth }), (e) => e.status === 404);
});

test('a failing push puts the branch back and says why, without the credential', async () => {
  setHome();
  const o = makeOrigin();
  const root = path.join(tmp('clone'), 'proj');
  await teamRepo.cloneRepo({ dir: root, auth: o.auth });
  const made = worktree.create(root, 'T-003');
  commitInWorktree(made.path, 'x.txt', 'x\n');
  const tip = git(root, 'rev-parse', 'spectoflow/T-003');
  const broken = { ...o.auth, cloneUrl: path.join(o.base, 'gone', SECRET) };
  await assert.rejects(teamRepo.pushTask({ root, taskId: 'T-003', base: made.base, message: 'm\n', auth: broken }), (e) => { assert.ok(!e.message.includes(SECRET), e.message); return true; });
  assert.strictEqual(git(root, 'rev-parse', 'spectoflow/T-003'), tip, 'the task branch is as the agent left it');
});
