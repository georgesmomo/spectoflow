'use strict';
// Creating the GitHub / GitLab repository and pushing (D100a), with real git, a real bare repository standing in for the forge, and a fake gh / glab
// that record what they were asked: private by default, never a force push, never a second remote, uncommitted work stops it unless the person
// asked for a commit, secrets are never committed for the person.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const repo = require('../lib/repo-publish');
const { fakeForge, gitProject, remoteFor, git, IDENT } = require('./helpers/fake-forge');
const { tmpDir } = require('./helpers/tmp');

const forge = fakeForge();
const opts = (extra = {}) => ({ env: forge.env(extra) });
const refused = async (p, code) => { try { await p; } catch (e) { assert.ok(e instanceof repo.RepoError, String(e && e.stack)); assert.strictEqual(e.code, code, e.message); return e; } assert.fail(`expected ${code}`); };

// ---- status -----------------------------------------------------------------------------------------------------------------
test('status: a fresh repository, its dirty files, its remote (credentials removed) and what is not pushed', async () => {
  const root = gitProject({ commit: false, files: {} });
  let s = await repo.status(root, opts());
  assert.deepStrictEqual({ r: s.isRepo, c: s.hasCommit, b: s.branch, n: s.dirty.count, o: s.origin, name: s.defaultName, sync: s.sync.state }, { r: true, c: false, b: 'main', n: 0, o: null, name: 'my-app', sync: 'none' });
  assert.strictEqual(s.suggestedMessage, 'chore: initial commit');

  const full = gitProject({ files: { 'a.js': '1', 'b.js': '2' } });
  fs.writeFileSync(path.join(full, 'a.js'), 'changed'); fs.writeFileSync(path.join(full, 'new.js'), 'n'); fs.writeFileSync(path.join(full, '.env'), 'SECRET=1');
  s = await repo.status(full, opts());
  assert.strictEqual(s.dirty.count, 3);
  assert.deepStrictEqual(s.dirty.files.map((f) => f.path).sort(), ['.env', 'a.js', 'new.js']);
  assert.deepStrictEqual(s.secretFiles, ['.env']);
  assert.strictEqual(s.suggestedMessage, 'chore: save work in progress (3 files)');

  git(full, ['remote', 'add', 'origin', 'https://octo:ghp_SECRETTOKEN12345678@github.com/octocat/app.git']);
  s = await repo.status(full, opts());
  assert.strictEqual(s.origin.url, 'https://github.com/octocat/app.git', 'the token is not shown');
  assert.strictEqual(s.origin.web, 'https://github.com/octocat/app');
  assert.strictEqual(s.origin.provider, 'github');
  assert.ok(!JSON.stringify(s).includes('SECRETTOKEN'));
  assert.strictEqual(s.sync.state, 'never', 'the branch was never pushed');
});

test('cleanRemote: https, ssh and scp forms, GitLab self-managed, a file URL has no web page', () => {
  assert.deepStrictEqual(repo.cleanRemote('git@github.com:octocat/app.git'), { url: 'git@github.com:octocat/app.git', web: 'https://github.com/octocat/app', host: 'github.com' });
  assert.strictEqual(repo.cleanRemote('ssh://git@gitlab.example.com:2222/team/app.git').web, 'https://gitlab.example.com/team/app');
  assert.strictEqual(repo.cleanRemote('https://user:pw@gitlab.com/g/app').url, 'https://gitlab.com/g/app');
  assert.strictEqual(repo.cleanRemote('file:///srv/x.git').web, null);
  assert.strictEqual(repo.providerOfHost('gitlab.example.com'), 'gitlab');
  assert.strictEqual(repo.providerOfHost('git.example.com'), 'other');
});

test('looksSecret: .env and keys yes, .env.example and ordinary files no', () => {
  for (const f of ['.env', '.env.local', 'config/.env.production', 'server.pem', 'id_rsa', 'deploy.key', 'credentials.json']) assert.ok(repo.looksSecret(f), f);
  for (const f of ['.env.example', '.env.sample', 'README.md', 'src/keyboard.js', 'id_rsa.pub']) assert.ok(!repo.looksSecret(f), f);
});

// ---- create: refusals ---------------------------------------------------------------------------------------------------------
test('create refuses what must not happen, before running gh or glab', async () => {
  forge.reset();
  assert.strictEqual((await refused(repo.create(gitProject(), { provider: 'bitbucket' }, opts()), 'bad-provider')).status, 400);
  assert.strictEqual((await refused(repo.create(gitProject(), { provider: 'github', name: 'bad name; rm -rf' }, opts()), 'bad-name')).status, 400);
  await refused(repo.create(gitProject(), { provider: 'github', name: 'x.git' }, opts()), 'bad-name');
  await refused(repo.create(gitProject(), { provider: 'github', visibility: 'internal' }, opts()), 'bad-visibility');

  // not a repository / inside another one
  const bare = tmpDir('stf-notrepo-');
  await refused(repo.create(bare, { provider: 'github' }, opts()), 'not-a-repo');
  const outer = gitProject(); const inner = path.join(outer, 'sub'); fs.mkdirSync(inner);
  await refused(repo.create(inner, { provider: 'github' }, opts()), 'nested-repo');

  // a remote already there: never a second one
  const has = gitProject(); git(has, ['remote', 'add', 'origin', 'https://github.com/o/x.git']);
  const e = await refused(repo.create(has, { provider: 'github' }, opts()), 'has-remote');
  assert.strictEqual(e.url, 'https://github.com/o/x.git');

  // nothing committed yet and nothing to commit
  await refused(repo.create(gitProject({ commit: false, files: {} }), { provider: 'github' }, opts()), 'no-commit');
  // detached HEAD
  const det = gitProject(); git(det, ['checkout', '-q', '--detach']);
  await refused(repo.create(det, { provider: 'github' }, opts()), 'detached');
  assert.deepStrictEqual(forge.calls(), [], 'none of these reached the forge tools');
});

test('uncommitted work stops the publish — and says which files and what message it would use', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, 'work.js'), 'x');
  const e = await refused(repo.create(root, { provider: 'github' }, opts()), 'dirty');
  assert.strictEqual(e.count, 1); assert.deepStrictEqual(e.files.map((f) => f.path), ['work.js']);
  assert.strictEqual(e.suggestedMessage, 'chore: update work.js');
  assert.match(git(root, ['status', '--porcelain']), /work\.js/, 'nothing was committed');
});

test('with a commit asked for, files that look like secrets are refused outright — nothing is committed', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, '.env'), 'TOKEN=abc'); fs.writeFileSync(path.join(root, 'ok.js'), '1');
  const e = await refused(repo.create(root, { provider: 'github', commit: true }, opts()), 'secret-files');
  assert.deepStrictEqual(e.files, ['.env']);
  assert.strictEqual(git(root, ['rev-list', '--count', 'HEAD']).trim(), '1', 'still the first commit only');
});

test('a bad commit message is a 400; a message with a line break is refused', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, 'w.js'), '1');
  for (const m of ['a\nb', 'x'.repeat(201), '\u0007bell']) assert.strictEqual((await refused(repo.create(root, { provider: 'github', commit: true, message: m }, opts()), 'bad-message')).status, 400);
});

test('signed out or tool missing: said before anything is created', async () => {
  const root = gitProject();
  forge.reset();
  const e = await refused(repo.create(root, { provider: 'github' }, opts({ FAKE_FORGE_AUTH: 'none' })), 'not-connected');
  assert.match(e.message, /Connections tab/);
  const calls = forge.calls().map((c) => c.args.join(' '));
  assert.ok(!calls.some((c) => c.startsWith('repo create')), 'no repository was created');
  const onlyGit = tmpDir('stf-only-git-'); fs.symlinkSync(require('../lib/which').find('git'), path.join(onlyGit, 'git'));
  await refused(repo.create(root, { provider: 'github' }, { env: { ...process.env, PATH: onlyGit } }), 'tool-missing');
});

// ---- create: the plan ------------------------------------------------------------------------------------------------------------
test('dry run: the exact commands, private by default, public only when asked, nothing run', async () => {
  const root = gitProject(); forge.reset();
  let r = await repo.create(root, { provider: 'github', dryRun: true }, opts());
  assert.deepStrictEqual(r.plan, ['gh repo create my-app --private --source . --remote origin --push']);
  assert.strictEqual(r.visibility, 'private'); assert.strictEqual(r.commit, null);
  r = await repo.create(root, { provider: 'github', name: 'octo/site', visibility: 'public', dryRun: true }, opts());
  assert.deepStrictEqual(r.plan, ['gh repo create octo/site --public --source . --remote origin --push']);
  r = await repo.create(root, { provider: 'gitlab', dryRun: true }, opts());
  assert.deepStrictEqual(r.plan, ['glab repo create my-app --private', 'git push --set-upstream origin HEAD']);
  fs.writeFileSync(path.join(root, 'w.js'), '1');
  r = await repo.create(root, { provider: 'github', commit: true, message: 'feat: my message', dryRun: true }, opts());
  assert.deepStrictEqual(r.plan, ['git add -A', 'git commit -m "feat: my message"', 'gh repo create my-app --private --source . --remote origin --push']);
  assert.deepStrictEqual(r.commit, { message: 'feat: my message', files: 1 });
  assert.deepStrictEqual(forge.calls(), []);
  for (const l of r.plan) assert.ok(!/--force|\s-f(\s|$)|--mirror|--delete/.test(l), l);
});

// ---- create: for real (fake gh, real git, a bare repository as the forge) --------------------------------------------------------
test('GitHub: commit first, create private, push the branch — the work really lands in the bare repository', async () => {
  const root = gitProject(); forge.reset();
  const bare = remoteFor(root, 'https://github.com/octocat/my-app.git');
  fs.writeFileSync(path.join(root, 'feature.js'), 'console.log(1)');
  const r = await repo.create(root, { provider: 'github', commit: true, message: 'feat: add the feature' }, opts());
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.web, 'https://github.com/octocat/my-app');
  assert.strictEqual(r.url, 'https://github.com/octocat/my-app.git');
  assert.strictEqual(r.sync.state, 'up-to-date');
  assert.strictEqual(git(root, ['log', '-1', '--format=%s']).trim(), 'feat: add the feature');
  assert.strictEqual(git(bare, ['log', '-1', '--format=%s', 'main']).trim(), 'feat: add the feature', 'pushed');
  const create = forge.calls().find((c) => c.args[0] === 'repo');
  assert.deepStrictEqual(create.args, ['repo', 'create', 'my-app', '--private', '--source', '.', '--remote', 'origin', '--push']);
  assert.strictEqual(fs.realpathSync(create.cwd), fs.realpathSync(root));
  for (const c of forge.calls()) assert.ok(!c.args.some((a) => /force|^-f$/.test(a)), 'no force anywhere');
  // a second create is refused: there is a remote now
  await refused(repo.create(root, { provider: 'github' }, opts()), 'has-remote');
});

test('GitLab: glab creates (and here does not add the remote): the address it printed becomes origin, then a plain push', async () => {
  const root = gitProject(); forge.reset();
  const bare = remoteFor(root, 'https://gitlab.com/tanuki/my-app.git');
  const r = await repo.create(root, { provider: 'gitlab', visibility: 'public' }, opts({ FAKE_GLAB_REMOTE: '0' }));
  assert.strictEqual(r.ok, true); assert.strictEqual(r.web, 'https://gitlab.com/tanuki/my-app');
  assert.strictEqual(git(bare, ['log', '-1', '--format=%s', 'main']).trim(), 'first');
  assert.deepStrictEqual(forge.calls().find((c) => c.args[0] === 'repo').args, ['repo', 'create', 'my-app', '--public']);
  // when glab adds the remote itself, spectoflow does not add a second
  const root2 = gitProject({ name: 'other' }); remoteFor(root2, 'https://gitlab.com/tanuki/other.git');
  const r2 = await repo.create(root2, { provider: 'gitlab' }, opts());
  assert.strictEqual(r2.web, 'https://gitlab.com/tanuki/other');
  assert.strictEqual(git(root2, ['remote']).trim(), 'origin');
});

test('failures are named: the forge refusing the name, a push that fails after the creation, a git identity that is missing', async () => {
  const root = gitProject();
  const e = await refused(repo.create(root, { provider: 'github' }, opts({ FAKE_FORGE_FAIL: 'create' })), 'create-failed');
  assert.match(e.message, /Name already exists/);
  assert.strictEqual((await repo.status(root, opts())).origin, null, 'no remote was left behind');

  // GitLab: created, then the push is rejected (no rewrite for the address: the real push cannot reach it)
  const g = gitProject({ name: 'nopush' });
  const f = await refused(repo.create(g, { provider: 'gitlab' }, opts()), 'push-failed');
  assert.strictEqual(f.created, true); assert.strictEqual(f.web, 'https://gitlab.com/tanuki/nopush');

  // no identity: a clear message, not git's
  const w = gitProject(); fs.writeFileSync(path.join(w, 'x.js'), '1');
  const noId = { ...forge.env(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', HOME: tmpDir('stf-home-') };
  for (const k of Object.keys(IDENT)) delete noId[k];
  const i = await refused(repo.create(w, { provider: 'github', commit: true, message: 'm' }, { env: { ...noId, GIT_AUTHOR_NAME: '', GIT_COMMITTER_NAME: '' } }), 'git-identity');
  assert.match(i.message, /user\.name/);
});

test('one creation at a time per project', async () => {
  const root = gitProject(); remoteFor(root, 'https://github.com/octocat/my-app.git');
  const slow = (exec) => async (bin, args, o) => { if (bin === 'gh' && args[0] === 'repo') await new Promise((r) => setTimeout(r, 150)); return exec(bin, args, o); };
  const safe = require('../lib/safe-exec');
  const first = repo.create(root, { provider: 'github' }, { env: forge.env(), exec: slow(safe.defaultExec) });
  await new Promise((r) => setTimeout(r, 60));
  await refused(repo.create(root, { provider: 'github' }, opts()), 'busy');
  assert.strictEqual((await first).ok, true);
});

test('the library never builds a force push, a mirror push, a shell command or a synchronous exec', () => {
  for (const f of ['repo-publish.js', 'safe-exec.js', 'ci-secrets.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/--force|force-with-lease|--mirror|--delete|shell\s*:\s*true|execSync|execFileSync/.test(src), f);
  }
});
