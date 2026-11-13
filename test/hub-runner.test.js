'use strict';
// The hub as a team runner (D86), end to end with a REAL hub process and a scripted server: configured from its environment, it
// announces itself as a runner, hosts a repository when the server sends `provision`, and then answers the server's git operations
// (sync, push a task's branch, record the pull request). A hub that is not a runner refuses to host. What a real GitHub does with
// the push is not exercised here — the remote is a local bare repository behind git's own url.insteadOf.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { startFakeRelay } = require('./helpers/fake-relay');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const HUB = path.join(KIT, 'lib', 'dashboard', 'hub-server.js');
const tmp = (n) => tmpDir(`stf-hubrunner-${n}-`);
const ID = { GIT_AUTHOR_NAME: 's', GIT_AUTHOR_EMAIL: 's@example.com', GIT_COMMITTER_NAME: 's', GIT_COMMITTER_EMAIL: 's@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ID } }).trim();
const SECRET = 'ghs_FAKEinstallTokenFAKEinstallToken0123456789';
const URL_OF = 'https://git.example.test/acme/widgets.git';
const port = () => 5600 + Math.floor(Math.random() * 300);

function startHub(env) {
  return new Promise((resolve, reject) => {
    const srv = spawn('node', [HUB], { env: { ...process.env, ...env } });
    let out = '';
    srv.stdout.on('data', (d) => { out += d.toString(); if (/hub →/.test(out)) resolve(srv); });
    srv.stderr.on('data', (d) => { out += d.toString(); });
    srv.on('exit', (c) => reject(new Error(`hub exited (${c}): ${out}`)));
    setTimeout(() => reject(new Error('hub did not start: ' + out)), 20000).unref();
  });
}
const stop = (srv) => new Promise((r) => { if (srv.exitCode !== null || srv.signalCode !== null) return r(); srv.removeAllListeners('exit'); srv.on('exit', r); srv.kill(); setTimeout(() => { try { srv.kill('SIGKILL'); } catch { /* gone */ } r(); }, 5000).unref(); });
async function waitReply(relay, reqId, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const f = relay.frames.find((x) => x.type === 'reply' && x.reqId === reqId);
    if (f) return f;
    if (Date.now() > end) throw new Error(`no reply to ${reqId} (frames: ${relay.frames.map((x) => x.type).join(',')})`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const wire = (over = {}) => ({
  provider: 'github', host: 'git.example.test', cloneUrl: URL_OF, defaultBranch: 'main', username: 'x-access-token', secret: SECRET,
  identity: { name: 'spectoflow[bot]', email: '1+spectoflow[bot]@users.noreply.github.com' }, coAuthor: { name: 'alice', email: 'alice@example.com' }, ...over,
});

test('configured from its environment, a hub connects to the server; a runner says so in its hello; plain http to another host is refused', async () => {
  for (const runner of [false, true]) {
    const relay = await startFakeRelay({ token: 'spf_envtoken' });
    const home = tmp('home');
    const srv = await startHub({ SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(port()), SPECTOFLOW_SERVER_URL: relay.url, SPECTOFLOW_MACHINE_TOKEN: 'spf_envtoken', SPECTOFLOW_MACHINE_NAME: 'runner-under-test', ...(runner ? { SPECTOFLOW_RUNNER: '1' } : { SPECTOFLOW_RUNNER: '' }) });
    try {
      const hello = await relay.waitFor('hello', { timeout: 15000 });
      assert.strictEqual(relay.frames[0].type, 'auth');
      assert.strictEqual(relay.frames[0].token, 'spf_envtoken');
      assert.strictEqual(hello.machineName, 'runner-under-test');
      assert.strictEqual(hello.runner === true, runner);
      assert.ok(!fs.existsSync(path.join(home, 'dashboard', 'remote.json')), 'nothing about the token was written to disk');
    } finally { await stop(srv); await relay.close(); }
  }
  // Plain http to a host that is not this machine: the token would travel in the clear — the hub does not connect.
  const home = tmp('home2'); const P = port();
  const srv = await startHub({ SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(P), SPECTOFLOW_SERVER_URL: 'http://dashboard.example.com', SPECTOFLOW_MACHINE_TOKEN: 'spf_envtoken' });
  try {
    const status = await (await fetch(`http://127.0.0.1:${P}/api/hub/remote`)).json();
    assert.strictEqual(status.configured, false);
  } finally { await stop(srv); }
});

test('a hub that is not a runner refuses `provision`; a runner hosts the repository, publishes it, and then answers sync, push and the pull-request record', async () => {
  const relay = await startFakeRelay({ token: 'spf_runner' });
  const home = tmp('home');
  const base = tmp('origin');
  const bare = path.join(base, 'o.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  const seed = path.join(base, 's');
  execFileSync('git', ['clone', '-q', bare, seed], { stdio: 'pipe' });
  git(seed, 'checkout', '-q', '-b', 'main'); fs.writeFileSync(path.join(seed, 'README.md'), '# widgets\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'first'); git(seed, 'push', '-q', 'origin', 'main');
  const gitcfg = path.join(tmp('gitcfg'), 'config');
  fs.writeFileSync(gitcfg, `[url "${bare}"]\n\tinsteadOf = ${URL_OF}\n`);
  const baseEnv = { SPECTOFLOW_HOME: home, SPECTOFLOW_SERVER_URL: relay.url, SPECTOFLOW_MACHINE_TOKEN: 'spf_runner', GIT_CONFIG_GLOBAL: gitcfg };
  let P = port();

  // 1. a hub that is not a runner.
  let srv = await startHub({ ...baseEnv, SPECTOFLOW_PORT: String(P), SPECTOFLOW_RUNNER: '' });
  try {
    await relay.waitFor('hello', { timeout: 15000 });
    relay.send({ type: 'provision', reqId: 'p0', args: { repo: { provider: 'github', fullName: 'acme/widgets' }, auth: wire() } });
    const refused = await waitReply(relay, 'p0');
    assert.strictEqual(refused.error.status, 403);
    assert.match(refused.error.message, /not a team runner/);
    assert.ok(!fs.existsSync(path.join(home, 'repos')), 'nothing was cloned');
  } finally { await stop(srv); }

  // 2. a runner.
  relay.frames.length = 0; P = port();
  srv = await startHub({ ...baseEnv, SPECTOFLOW_PORT: String(P), SPECTOFLOW_RUNNER: '1' });
  try {
    await relay.waitFor('hello', { timeout: 15000 });
    const before = relay.frames.length;
    relay.send({ type: 'provision', reqId: 'p1', args: { repo: { provider: 'github', fullName: 'acme/widgets' }, auth: wire() } });
    const done = await waitReply(relay, 'p1', 30000);
    assert.ok(done.result, JSON.stringify(done));
    assert.deepStrictEqual([done.result.cloned, done.result.initialized, done.result.branch], [true, true, 'main']);
    const root = done.result.path, localId = done.result.localId;
    // The server finds the project: the hello that lists it arrived BEFORE the reply.
    const order = relay.frames.slice(before).map((f) => f.type + (f.type === 'reply' ? ':' + f.reqId : ''));
    const helloAt = relay.frames.slice(before).findIndex((f) => f.type === 'hello' && f.projects.some((p) => p.localId === localId));
    assert.ok(helloAt >= 0 && helloAt < order.indexOf('reply:p1'), `hello then reply, got ${order.join(',')}`);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8')).remoteRuns, true);

    // The server's git operations: no credential → 400; a malformed one → 400; no remote opt-in → 403.
    const call = async (id, frame) => { relay.send({ type: 'op', reqId: id, p: localId, actor: { userId: 'u1' }, ...frame }); return waitReply(relay, id); };
    assert.strictEqual((await call('o1', { op: 'repo.push', args: { id: 'T-001' } })).error.status, 400);
    assert.strictEqual((await call('o2', { op: 'repo.push', args: { id: 'T-001' }, repo: { ...wire(), cloneUrl: 'http://x/y.git' } })).error.status, 400);
    assert.strictEqual((await call('o3', { op: 'repo.sync', args: {}, repo: { ...wire(), secret: 'short' } })).error.status, 400);
    // A browser cannot reach them: there is no route (the hub answers 404).
    assert.strictEqual((await fetch(`http://127.0.0.1:${P}/api/repo/push?p=${localId}`, { method: 'POST' })).status, 404);

    // sync: the remote moved on.
    fs.writeFileSync(path.join(seed, 'NEW.md'), 'n\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'second'); git(seed, 'push', '-q', 'origin', 'main');
    const synced = await call('o4', { op: 'repo.sync', args: {}, repo: wire() });
    assert.strictEqual(synced.result.updated, true, JSON.stringify(synced));
    assert.ok(fs.existsSync(path.join(root, 'NEW.md')));

    // A task worked on in its own worktree, then pushed as one commit by the app with the member as co-author.
    process.env.SPECTOFLOW_HOME = home;
    const store = require('../lib/store');
    const worktree = require('../lib/worktree');
    const task = store.addTask(root, { title: 'Add widgets' });
    const wt = worktree.create(root, task.id);
    fs.writeFileSync(path.join(wt.path, 'widgets.txt'), 'w\n');
    execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=a@local', 'add', '-A'], { cwd: wt.path });
    execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=a@local', 'commit', '-q', '-m', 'agent'], { cwd: wt.path });
    const pushed = await call('o5', { op: 'repo.push', args: { id: task.id }, repo: wire() });
    assert.ok(pushed.result, JSON.stringify(pushed));
    assert.strictEqual(pushed.result.branch, `spectoflow/${task.id}`);
    assert.strictEqual(pushed.result.title, `${task.id}: Add widgets`);
    assert.strictEqual(pushed.result.files, 1);
    const log = git(bare, 'log', '-1', '--format=%an|%ae|%B', `spectoflow/${task.id}`);
    assert.ok(log.startsWith('spectoflow[bot]|1+spectoflow[bot]@users.noreply.github.com|'), log);
    assert.match(log, /\n\nCo-authored-by: alice <alice@example\.com>\s*$/);
    assert.ok(!JSON.stringify(pushed).includes(SECRET), 'the reply carries no credential');
    assert.ok(!fs.readFileSync(path.join(root, '.git', 'config'), 'utf8').includes(SECRET));
    assert.strictEqual(store.readRuntime(root).worktrees[task.id].pushedSha, pushed.result.sha);

    // The server opened the pull request and tells the machine: the task keeps the link, the worktree goes, the branch stays.
    const rec = await call('o6', { op: 'repo.pr', args: { id: task.id, url: 'https://github.com/acme/widgets/pull/1' } });
    assert.ok(rec.result && rec.result.ok, JSON.stringify(rec));
    const state = store.readRuntime(root).worktrees[task.id];
    assert.deepStrictEqual([state.status, state.prUrl], ['pr', 'https://github.com/acme/widgets/pull/1']);
    assert.ok(!worktree.list(root)[task.id], 'the worktree was removed');
    assert.ok(git(root, 'branch', '--list', `spectoflow/${task.id}`).includes(`spectoflow/${task.id}`), 'the branch stays');
    assert.match(fs.readFileSync(path.join(root, 'plans', 'inbox.md'), 'utf8'), /PR: https:\/\/github\.com\/acme\/widgets\/pull\/1/);
    assert.strictEqual((await call('o7', { op: 'repo.pr', args: { id: task.id, url: 'javascript:alert(1)' } })).error.status, 400);
  } finally { await stop(srv); await relay.close(); }
});
