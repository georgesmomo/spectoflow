'use strict';
// `spectoflow init` leaves a repository with one commit of its own files (D91): a fresh `git init` with no commit cannot host a worktree.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const initLib = require('../lib/init');
const worktree = require('../lib/worktree');

const KIT = path.resolve(__dirname, '..');
const TPL = path.join(KIT, 'templates');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const DEFAULTS = { mode: 'semi', language: 'en', agent: 'claude', design: 'console' };

// Identity comes from the environment: a test never reads the developer's own git config.
const ENV_ID = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com' };
const ENV_NOID = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
function withEnv(env, fn) {
  const keys = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ENV_ID } });
const gitTry = (cwd, ...args) => { try { return git(cwd, ...args); } catch { return null; } };
const init = (target, extra = {}) => initLib.runInit({ target, templatesDir: TPL, version: '9.9.9', agentsArg: 'claude', defaults: DEFAULTS, commit: true, ...extra });
const tracked = (d) => git(d, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').filter(Boolean);

test('git init in an empty folder, no commit yet: init makes the one commit, and a worktree can be made', () => {
  const d = tmpDir('stf-ig-');
  git(d, 'init', '-q');
  assert.strictEqual(gitTry(d, 'rev-parse', '--verify', 'HEAD'), null, 'precondition: no commit');
  const r = withEnv(ENV_ID, () => init(d));
  assert.strictEqual(r.git.committed, true);
  assert.strictEqual(r.git.initialized, false, 'the repository was already there');
  assert.strictEqual(git(d, 'rev-list', '--count', 'HEAD').trim(), '1');
  const files = tracked(d);
  assert.ok(files.includes('.spectoflow/SPECTOFLOW.md') && files.includes('.spectoflow/workflow.md') && files.includes('CLAUDE.md') && files.includes('.gitignore'));
  assert.ok(!files.some((f) => f.startsWith('.spectoflow/runs') || f === '.spectoflow/runtime.json'), 'volatile state is not committed');
  assert.strictEqual(git(d, 'status', '--porcelain').trim(), '', 'a clean tree after init');
  assert.ok(r.notes.some((n) => /initial commit/.test(n)), 'init says it');
  // What failed for the owner: a worktree of the fresh project.
  const wt = worktree.create(d, 'T-001');
  assert.ok(wt && fs.existsSync(wt.path || wt.dir || d), 'a worktree can now be created');
});

test('no repository at all: init creates one and commits; --no-commit (commit:false) leaves the folder alone', () => {
  const d = tmpDir('stf-ig-');
  const r = withEnv(ENV_ID, () => init(d));
  assert.strictEqual(r.git.initialized, true);
  assert.strictEqual(r.git.committed, true);
  assert.ok(fs.existsSync(path.join(d, '.git')));
  const off = tmpDir('stf-ig-');
  const r2 = withEnv(ENV_ID, () => init(off, { commit: false }));
  assert.strictEqual(r2.git, null);
  assert.ok(!fs.existsSync(path.join(off, '.git')), 'no repository created');
});

test('the real CLI commits by default and honours --no-commit', () => {
  const d = tmpDir('stf-ig-');
  const home = tmpDir('stf-ig-home-');
  const env = { ...process.env, ...ENV_ID, SPECTOFLOW_HOME: home };
  const r = spawnSync(process.execPath, [BIN, 'init', d, '--agent=claude'], { env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /initial commit/);
  assert.strictEqual(git(d, 'rev-list', '--count', 'HEAD').trim(), '1');
  const d2 = tmpDir('stf-ig-');
  const r2 = spawnSync(process.execPath, [BIN, 'init', d2, '--agent=claude', '--no-commit'], { env, encoding: 'utf8' });
  assert.strictEqual(r2.status, 0, r2.stderr);
  assert.doesNotMatch(r2.stdout, /initial commit/);
  assert.ok(!fs.existsSync(path.join(d2, '.git')));
});

test('a repository that already has commits is never touched', () => {
  const d = tmpDir('stf-ig-');
  git(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'a.txt'), 'mine\n');
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'mine');
  const head = git(d, 'rev-parse', 'HEAD');
  const r = withEnv(ENV_ID, () => init(d));
  assert.strictEqual(r.git.committed, false);
  assert.strictEqual(git(d, 'rev-parse', 'HEAD'), head, 'HEAD did not move');
  assert.ok(git(d, 'status', '--porcelain').includes('.spectoflow'), 'the files are there, uncommitted: the user commits them');
});

test('a non-empty folder: only init\'s own files are committed, never the user\'s', () => {
  const d = tmpDir('stf-ig-');
  git(d, 'init', '-q');
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'app.js'), 'console.log(1)\n');
  fs.writeFileSync(path.join(d, 'AGENTS.md'), '# my own rules\n');
  fs.writeFileSync(path.join(d, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), '# my claude file\n');
  const r = withEnv(ENV_ID, () => init(d));
  assert.strictEqual(r.git.committed, true);
  const files = tracked(d);
  assert.ok(files.includes('.spectoflow/config.json'));
  for (const mine of ['src/app.js', 'AGENTS.md', '.gitignore', 'CLAUDE.md.tomerge']) assert.ok(!files.includes(mine), `${mine} is the user's: not committed`);
  const st = git(d, 'status', '--porcelain', '-uall');
  assert.ok(st.includes('src/app.js') && st.includes('AGENTS.md'), 'the user\'s files are still pending, untouched');
});

test('files the user already staged: nothing is committed, a note says why', () => {
  const d = tmpDir('stf-ig-');
  git(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'wip.txt'), 'x\n');
  git(d, 'add', 'wip.txt');
  const r = withEnv(ENV_ID, () => init(d));
  assert.strictEqual(r.git.committed, false);
  assert.strictEqual(gitTry(d, 'rev-parse', '--verify', 'HEAD'), null);
  assert.ok(r.notes.some((n) => /already staged/.test(n)));
});

test('no git identity: still committed, as spectoflow, with a clear note (no crash)', () => {
  const d = tmpDir('stf-ig-');
  git(d, 'init', '-q');
  const r = withEnv(ENV_NOID, () => init(d));
  assert.strictEqual(r.git.committed, true);
  assert.match(git(d, 'log', '-1', '--format=%an <%ae>'), /spectoflow <spectoflow@localhost>/);
  assert.ok(r.notes.some((n) => /no user\.name/.test(n)));
});

test('inside another repository (a sub-folder): no nested repository, no commit', () => {
  const top = tmpDir('stf-ig-');
  git(top, 'init', '-q');
  const sub = path.join(top, 'apps', 'web');
  const r = withEnv(ENV_ID, () => init(sub));
  assert.strictEqual(r.git.committed, false);
  assert.ok(!fs.existsSync(path.join(sub, '.git')));
});

// ---- D100c: what a Playwright run writes is git-ignored by init and update -----------------------------------------------------------
test('the project .gitignore carries test-results/ and playwright-report/ — from init, and added by update to a project that lacks them', () => {
  const d = tmpDir('stf-ign-');
  const r = spawnSync('node', [BIN, 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const gi = path.join(d, '.gitignore');
  const lines = () => fs.readFileSync(gi, 'utf8').split('\n');
  for (const l of ['.spectoflow/runs/', 'test-results/', 'playwright-report/']) assert.ok(lines().includes(l), `init: ${l}`);
  // a project from before: the new lines are missing, the user's own are kept
  fs.writeFileSync(gi, 'node_modules\n.spectoflow/runtime.json\n.spectoflow/runs/\n.claude/worktrees/\n');
  const u = spawnSync('node', [BIN, 'update'], { cwd: d, encoding: 'utf8' });
  assert.strictEqual(u.status, 0, u.stderr);
  assert.deepStrictEqual(lines().filter(Boolean), ['node_modules', '.spectoflow/runtime.json', '.spectoflow/runs/', '.claude/worktrees/', 'test-results/', 'playwright-report/']);
  spawnSync('node', [BIN, 'update'], { cwd: d, encoding: 'utf8' });
  assert.strictEqual(lines().filter((l) => l === 'test-results/').length, 1, 'once');
});
