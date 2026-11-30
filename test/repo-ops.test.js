'use strict';
// The dashboard operations for the repository, the CI file and the CI secrets (D100a): local only, writes are a browser click, expected refusals
// are answers (200 { ok:false, code }), the secret's value is in no answer, no event, no file of the project.
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ops } = require('../lib/dashboard/ops');
const routes = require('../lib/dashboard/routes');
const { fakeForge, remoteFor, git, IDENT } = require('./helpers/fake-forge');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const forge = fakeForge();
before(() => { Object.assign(process.env, IDENT, { PATH: `${forge.bin}${path.delimiter}${process.env.PATH}`, FAKE_FORGE_LOG: forge.log }); });

function project() { const d = path.join(tmpDir('stf-repoops-'), 'site'); fs.mkdirSync(d); execFileSync('node', [BIN, 'init', d], { stdio: 'pipe' }); return d; }
const mk = (extra = {}) => { const events = []; return { events, emit: (e) => events.push(e), remote: false, browser: true, ...extra }; };
const status = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status; } };
const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.name === '.git') continue; e.isDirectory() ? walk(p, out) : out.push(p); } return out; };

test('routes exist, and the relay lists none of the five operations', () => {
  for (const [m, p, op] of [['GET', '/api/repo', 'repo.status'], ['POST', '/api/repo/create', 'repo.create'], ['GET', '/api/ci', 'ci.detect'], ['POST', '/api/ci/write', 'ci.write'], ['POST', '/api/secret/set', 'secret.set']]) assert.strictEqual(routes.findRoute(m, p)[2], op);
  const relay = fs.readFileSync(path.join(KIT, 'server', 'src', 'relay.js'), 'utf8');
  for (const op of ['repo.status', 'repo.create', 'ci.detect', 'ci.write', 'secret.set']) assert.ok(!relay.includes(`'${op}'`), op);
});

test('a remote caller (the online relay) gets 404 for every one; a script that is not a page\'s own fetch gets 403 for every write', async () => {
  const root = project();
  const all = [['repo.status', {}], ['repo.create', { provider: 'github' }], ['ci.detect', {}], ['ci.write', { provider: 'github' }], ['secret.set', { name: 'A', value: 'x' }]];
  for (const [op, args] of all) {
    assert.strictEqual(await status(() => ops[op](root, args, mk({ remote: true }))), 404, op);
    assert.strictEqual(await status(() => ops[op](root, args, mk({ remote: true, browser: true }))), 404, `${op} even with a browser header`);
  }
  for (const [op, args] of all.filter(([o]) => ['repo.create', 'ci.write', 'secret.set'].includes(o))) assert.strictEqual(await status(() => ops[op](root, args, mk({ browser: false }))), 403, op);
  // reads and the dry run (the plan) need no page click
  assert.strictEqual(await status(() => ops['repo.status'](root, {}, mk({ browser: false }))), 200);
  assert.strictEqual(await status(() => ops['ci.detect'](root, {}, mk({ browser: false }))), 200);
  assert.strictEqual(await status(() => ops['repo.create'](root, { provider: 'github', dryRun: true }, mk({ browser: false }))), 200);
});

test('repo.status and repo.create: the plan, the refusals as answers, the real creation, then the remote shows', async () => {
  const root = project();
  let s = await ops['repo.status'](root, {}, mk());
  assert.strictEqual(s.isRepo, true); assert.strictEqual(s.origin, null); assert.strictEqual(s.hasCommit, true); assert.strictEqual(s.defaultName, 'site'); assert.strictEqual(s.dirty.count, 0);

  const plan = await ops['repo.create'](root, { provider: 'github', dryRun: true }, mk());
  assert.deepStrictEqual(plan.plan, ['gh repo create site --private --source . --remote origin --push']);

  fs.writeFileSync(path.join(root, 'new.js'), '1');
  const dirty = await ops['repo.create'](root, { provider: 'github' }, mk());
  assert.deepStrictEqual({ ok: dirty.ok, code: dirty.code, count: dirty.count }, { ok: false, code: 'dirty', count: 1 });
  assert.ok(dirty.files.some((f) => f.path === 'new.js') && dirty.suggestedMessage);
  assert.strictEqual(await status(() => ops['repo.create'](root, { provider: 'nope' }, mk())), 400);
  assert.strictEqual(await status(() => ops['repo.create'](root, { provider: 'github', name: 'a b' }, mk())), 400);

  const bare = remoteFor(root, 'https://github.com/octocat/site.git');
  const ctx = mk();
  const done = await ops['repo.create'](root, { provider: 'github', commit: true, message: 'feat: new file' }, ctx);
  assert.strictEqual(done.ok, true); assert.strictEqual(done.web, 'https://github.com/octocat/site');
  assert.strictEqual(git(bare, ['log', '-1', '--all', '--format=%s']).trim(), 'feat: new file'); // master or main, whatever the machine's init.defaultBranch is
  assert.ok(ctx.events.some((e) => e.type === 'change'));
  s = await ops['repo.status'](root, {}, mk());
  assert.strictEqual(s.origin.web, 'https://github.com/octocat/site'); assert.strictEqual(s.sync.state, 'up-to-date');
  const again = await ops['repo.create'](root, { provider: 'github' }, mk());
  assert.strictEqual(again.code, 'has-remote');
  const audit = (await ops['project.read'](root, {}, mk())).runtime.commands.map((c) => c.cmd);
  assert.ok(audit.includes('repo-create'));
});

test('ci.detect and ci.write: the preview, the file, a refusal when it exists, the .new', async () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } })); fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
  const d = await ops['ci.detect'](root, {}, mk());
  assert.strictEqual(d.provider, 'github'); assert.deepStrictEqual(d.preview.stacks, ['node']); assert.strictEqual(d.files.github.exists, false); assert.strictEqual(d.suggested, null);
  assert.strictEqual((await ops['ci.detect'](root, { provider: 'gitlab' }, mk())).preview.path, '.gitlab-ci.yml');
  const w = await ops['ci.write'](root, { provider: 'github' }, mk());
  assert.strictEqual(w.ok === undefined || w.written, true); assert.strictEqual(w.file, '.github/workflows/ci.yml'); assert.ok(!('content' in w));
  assert.ok(fs.existsSync(path.join(root, '.github/workflows/ci.yml')));
  const again = await ops['ci.write'](root, { provider: 'github' }, mk());
  assert.deepStrictEqual({ ok: again.ok, code: again.code, file: again.file }, { ok: false, code: 'exists', file: '.github/workflows/ci.yml' });
  const n = await ops['ci.write'](root, { provider: 'github', asNew: true }, mk());
  assert.strictEqual(n.file, '.github/workflows/ci.yml.new');
  assert.strictEqual(await status(() => ops['ci.write'](root, { provider: 'x' }, mk())), 400);
  const empty = project();
  assert.strictEqual((await ops['ci.write'](empty, { provider: 'github' }, mk())).code, 'nothing-detected');
  // a GitLab remote makes GitLab the suggestion
  git(root, ['remote', 'add', 'origin', 'https://gitlab.com/g/site.git']);
  assert.strictEqual((await ops['ci.detect'](root, {}, mk())).provider, 'gitlab');
});

test('secret.set: stored through the tool on stdin; the value is in no answer, no event, no audit line and no file of the project', async () => {
  forge.reset();
  const root = project();
  git(root, ['remote', 'add', 'origin', 'https://github.com/octocat/site.git']);
  const VALUE = 'zz-top-secret-0a1b2c3d4e5f';
  const ctx = mk();
  const r = await ops['secret.set'](root, { name: 'DEPLOY_TOKEN', value: VALUE }, ctx);
  assert.deepStrictEqual(r, { ok: true, provider: 'github', name: 'DEPLOY_TOKEN', display: 'gh secret set DEPLOY_TOKEN', label: 'GitHub Actions secret' });
  assert.strictEqual(forge.calls().find((c) => c.args[0] === 'secret').stdin, VALUE);
  assert.ok(!JSON.stringify(ctx.events).includes(VALUE));
  const read = await ops['project.read'](root, {}, mk());
  assert.ok(!JSON.stringify(read).includes(VALUE), 'not in what the page reads');
  assert.strictEqual(read.runtime.commands.at(-1).display, 'gh secret set DEPLOY_TOKEN');
  for (const f of walk(root)) assert.ok(!fs.readFileSync(f).includes(VALUE), `${f} holds the value`);

  // refusals are answers; a failure that echoes the value is scrubbed; the audit line still has only the name
  const bad = await ops['secret.set'](root, { name: 'lower', value: VALUE }, mk()).catch((e) => e);
  assert.strictEqual(bad.status, 400);
  forge.reset();
  process.env.FAKE_FORGE_FAIL = 'secret'; process.env.FAKE_FORGE_ECHO = '1';
  try {
    const failed = await ops['secret.set'](root, { name: 'DEPLOY_TOKEN', value: VALUE }, mk());
    assert.deepStrictEqual({ ok: failed.ok, code: failed.code }, { ok: false, code: 'set-failed' });
    assert.ok(!JSON.stringify(failed).includes(VALUE));
  } finally { delete process.env.FAKE_FORGE_FAIL; delete process.env.FAKE_FORGE_ECHO; }
  for (const f of walk(root)) assert.ok(!fs.readFileSync(f).includes(VALUE), `${f} holds the value after a failure`);
  const none = project();
  assert.strictEqual((await ops['secret.set'](none, { name: 'A', value: VALUE }, mk())).code, 'no-remote');
});

const ended = (ctx) => new Promise((resolve) => { const t = setInterval(() => { const e = ctx.events.find((x) => x.type === 'command-end'); if (e) { clearInterval(t); resolve(e); } }, 20); });

test('the Push button (catalog git-push): a signed offer, a real `git push` of the current branch; a rejected push is NOT forced', async () => {
  const root = project();
  const bare = remoteFor(root, 'https://github.com/octocat/site.git');
  git(root, ['remote', 'add', 'origin', 'https://github.com/octocat/site.git']);
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']).trim();
  fs.writeFileSync(path.join(root, 'later.js'), '1'); git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'later work']);

  let ctx = mk();
  const offer = await ops['command.offer'](root, { id: 'git-push' }, ctx);
  assert.strictEqual(offer.display, 'git push --set-upstream origin HEAD');
  assert.strictEqual(await status(() => ops['command.run'](root, { offerId: offer.offerId }, mk({ browser: false }))), 403, 'a script cannot push');
  await ops['command.run'](root, { offerId: offer.offerId }, ctx);
  assert.strictEqual((await ended(ctx)).code, 0);
  assert.strictEqual(git(bare, ['log', '-1', '--format=%s', branch]).trim(), 'later work');
  assert.strictEqual((await ops['repo.status'](root, {}, mk())).sync.state, 'up-to-date');

  // someone else pushed meanwhile: the push is rejected and stays rejected — no force exists in the catalog
  const other = tmpDir('stf-clone-'); git(other, ['clone', '-q', bare, 'c']); const c = path.join(other, 'c'); git(c, ['checkout', '-q', '-B', branch, `origin/${branch}`]);
  fs.writeFileSync(path.join(c, 'theirs.js'), '1'); git(c, ['add', '-A']); git(c, ['commit', '-q', '-m', 'their work']); git(c, ['push', '-q', 'origin', 'HEAD']);
  fs.writeFileSync(path.join(root, 'mine.js'), '1'); git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'my work']);
  ctx = mk();
  await ops['command.run'](root, { offerId: (await ops['command.offer'](root, { id: 'git-push' }, ctx)).offerId }, ctx);
  const end = await ended(ctx);
  assert.notStrictEqual(end.code, 0);
  assert.strictEqual(git(bare, ['log', '-1', '--format=%s', branch]).trim(), 'their work', 'their work is still the tip: nothing was overwritten');
});

test('the audit lines name what was done and never carry a value, a token or a password', async () => {
  const root = project();
  git(root, ['remote', 'add', 'origin', 'https://octo:ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@github.com/octocat/site.git']);
  await ops['secret.set'](root, { name: 'A_B', value: 'v-v-v-v-v-v-v-v' }, mk());
  const st = await ops['repo.status'](root, {}, mk());
  assert.ok(!JSON.stringify(st).includes('ghp_'), 'a token in a remote URL is not shown');
  const rt = fs.readFileSync(path.join(root, '.spectoflow', 'runtime.json'), 'utf8');
  assert.ok(!rt.includes('v-v-v-v-v-v-v-v') && !rt.includes('ghp_'));
});
