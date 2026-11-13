'use strict';
// A team runner hosts a repository for the server (D86): clone it with the credential the server sent, make it a project, give it
// the owner's remote-runs opt-in WITHOUT that ever reaching git, publish it. A member's own hub refuses all of it.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

const tmp = (n) => tmpDir(`stf-runner-${n}-`);
const HOME = tmp('home');
const GITCONFIG = path.join(tmp('gitcfg'), 'config');
const SECRET = 'ghs_FAKEinstallTokenFAKEinstallToken0123456789';
const URL_OF = 'https://git.example.test/acme/widgets.git';
const saved = {};
const ID = { GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@example.com', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ID } }).trim();

before(() => {
  for (const k of ['SPECTOFLOW_HOME', 'SPECTOFLOW_RUNNER', 'GIT_CONFIG_GLOBAL']) saved[k] = process.env[k];
  process.env.SPECTOFLOW_HOME = HOME;
  process.env.GIT_CONFIG_GLOBAL = GITCONFIG;
});
after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

// A bare repository the "https://git.example.test/…" URL is rewritten to (git's own url.insteadOf), so the clone goes through the
// real code path without a network.
function origin({ tracked }) {
  const base = tmp('origin');
  const bare = path.join(base, 'o.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  const seed = path.join(base, 's');
  execFileSync('git', ['clone', '-q', bare, seed], { stdio: 'pipe' });
  git(seed, 'checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'README.md'), '# widgets\n');
  if (tracked) { fs.mkdirSync(path.join(seed, '.spectoflow')); fs.writeFileSync(path.join(seed, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude' }, null, 2) + '\n'); }
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'first'); git(seed, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(GITCONFIG, `[url "${bare}"]\n\tinsteadOf = ${URL_OF}\n`);
  return { bare };
}
const wire = (over = {}) => ({
  provider: 'github', host: 'git.example.test', cloneUrl: URL_OF, defaultBranch: 'main', username: 'x-access-token', secret: SECRET,
  identity: { name: 'spectoflow[bot]', email: '1+spectoflow[bot]@users.noreply.github.com' }, ...over,
});
const args = (over = {}) => ({ repo: { provider: 'github', fullName: 'acme/widgets' }, auth: wire(), ...over });
const deps = () => ({ templatesDir: path.resolve(__dirname, '..', 'templates'), version: require('../package.json').version });
const runnerHost = () => require('../lib/runner-host');
const reset = () => { fs.rmSync(path.join(HOME, 'repos'), { recursive: true, force: true }); fs.rmSync(path.join(HOME, 'dashboard'), { recursive: true, force: true }); };

test('a machine that is not a runner refuses to host anything', async () => {
  delete process.env.SPECTOFLOW_RUNNER;
  await assert.rejects(runnerHost().provision(args(), deps()), (e) => e.status === 403 && /not a team runner/.test(e.message));
  assert.ok(!fs.existsSync(path.join(HOME, 'repos')), 'nothing was cloned');
});

test('a runner refuses a credential or a repository name that is not exactly the expected shape', async () => {
  process.env.SPECTOFLOW_RUNNER = '1';
  reset();
  for (const [why, a] of [
    ['http clone url', args({ auth: wire({ cloneUrl: 'http://git.example.test/acme/widgets.git' }) })],
    ['credentials in the url', args({ auth: wire({ cloneUrl: 'https://u:p@git.example.test/acme/widgets.git' }) })],
    ['no credential', { repo: { provider: 'github', fullName: 'acme/widgets' } }],
    ['another provider than the credential', args({ repo: { provider: 'gitlab', fullName: 'acme/widgets' } })],
    ['a name that climbs out', args({ repo: { provider: 'github', fullName: '../../etc' } })],
    ['a single segment', args({ repo: { provider: 'github', fullName: 'widgets' } })],
    ['a segment with a space', args({ repo: { provider: 'github', fullName: 'acme/wid gets' } })],
  ]) await assert.rejects(runnerHost().provision(a, deps()), (e) => e.status === 400, why);
  assert.ok(!fs.existsSync(path.join(HOME, 'repos')), 'nothing was cloned');
});

test('provisioning clones, initialises, opts in to remote runs without git ever seeing it, registers and publishes — and is idempotent', async () => {
  process.env.SPECTOFLOW_RUNNER = '1';
  reset();
  origin({ tracked: false });
  const r = await runnerHost().provision(args(), deps());
  const dir = path.join(HOME, 'repos', 'github', 'acme', 'widgets');
  assert.deepStrictEqual([r.cloned, r.initialized, r.path, r.branch], [true, true, dir, 'main']);
  assert.ok(fs.existsSync(path.join(dir, 'README.md')));
  assert.ok(fs.existsSync(path.join(dir, '.spectoflow', 'SPECTOFLOW.md')), 'the framework was installed (the repository had none)');
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.remoteRuns, true, 'the owner\'s opt-in, given by deploying a runner');
  // It cannot travel: the file is excluded, so no commit, push or `git add -A` can carry it.
  assert.match(git(dir, 'check-ignore', '-v', '.spectoflow/config.json'), /info\/exclude/);
  assert.ok(!fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8').includes(SECRET));
  assert.strictEqual(git(dir, 'rev-list', '--count', 'HEAD'), '1', 'no commit was made');
  const workspace = require('../lib/workspace');
  const registry = require('../lib/registry');
  const entry = registry.listProjects().find((p) => p.id === r.localId);
  assert.ok(entry && entry.path === dir);
  assert.strictEqual(workspace.isPublished(r.localId), true);
  // Again (the workspace volume survived a restart): no second clone, the same project.
  const again = await runnerHost().provision(args(), deps());
  assert.deepStrictEqual([again.cloned, again.initialized, again.localId], [false, false, r.localId]);
});

test('a repository that already carries its own .spectoflow/config.json: remoteRuns is set locally and kept out of git with skip-worktree', async () => {
  process.env.SPECTOFLOW_RUNNER = '1';
  reset();
  origin({ tracked: true });
  const r = await runnerHost().provision(args(), deps());
  assert.strictEqual(r.initialized, false);
  const dir = r.path;
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'config.json'), 'utf8')).remoteRuns, true);
  assert.match(git(dir, 'ls-files', '-v', '.spectoflow/config.json'), /^S /, 'skip-worktree');
  assert.strictEqual(git(dir, 'status', '--porcelain'), '', 'git sees no change: the opt-in cannot be committed by accident');
  // Even an add-everything-and-commit (what the isolated-work flow does inside a worktree) leaves it out.
  fs.writeFileSync(path.join(dir, 'x.txt'), 'x\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x');
  assert.ok(!git(dir, 'show', '--stat', '--format=', 'HEAD').includes('config.json'));
});
