'use strict';
// Repository credentials on the wire (D86): what a machine accepts from the server, how the header that carries it is built and
// scoped, how a commit message names its co-author, and that nothing that came back from git keeps the secret.
const { test } = require('node:test');
const assert = require('node:assert');
const ra = require('../lib/repo-auth');

const GOOD = {
  provider: 'github', host: 'github.com', cloneUrl: 'https://github.com/acme/widgets.git', defaultBranch: 'main', username: 'x-access-token', secret: 'ghs_FAKEinstallToken0123456789abcdef',
  identity: { name: 'spectoflow[bot]', email: '777+spectoflow[bot]@users.noreply.github.com' }, coAuthor: { name: 'alice', email: 'alice@example.com' },
};

test('a well-formed credential is accepted and normalised; the secret is never part of what may be written down', () => {
  const a = ra.normalizeRepoAuth(GOOD);
  assert.deepStrictEqual([a.provider, a.host, a.cloneUrl, a.username, a.defaultBranch], ['github', 'github.com', 'https://github.com/acme/widgets.git', 'x-access-token', 'main']);
  assert.deepStrictEqual(a.coAuthor, { name: 'alice', email: 'alice@example.com' });
  assert.deepStrictEqual(ra.publicAuth(a), { provider: 'github', host: 'github.com', cloneUrl: 'https://github.com/acme/widgets.git' });
  assert.ok(!JSON.stringify(ra.publicAuth(a)).includes(GOOD.secret));
  // GitLab, with a subgroup and a port; no co-author is fine (a clone).
  const g = ra.normalizeRepoAuth({ ...GOOD, provider: 'gitlab', host: 'git.example.com:8443', cloneUrl: 'https://git.example.com:8443/team/sub/app.git', username: 'oauth2', coAuthor: undefined, defaultBranch: undefined });
  assert.ok(g && g.coAuthor === null && g.defaultBranch === null);
  // GitHub's newer installation tokens are JWT-shaped and long.
  assert.ok(ra.normalizeRepoAuth({ ...GOOD, secret: 'ghs_' + 'A'.repeat(900) + '.' + 'B'.repeat(200) }));
});

test('a credential that is not exactly that shape is refused — nothing from the wire reaches a git command line', () => {
  const bad = (patch, why) => assert.strictEqual(ra.normalizeRepoAuth({ ...GOOD, ...patch }), null, why);
  bad({ cloneUrl: 'http://github.com/acme/widgets.git' }, 'plain http');
  bad({ cloneUrl: 'https://tok:en@github.com/acme/widgets.git' }, 'credentials in the url');
  bad({ cloneUrl: 'https://github.com/acme/widgets.git?x=1' }, 'query');
  bad({ cloneUrl: 'https://github.com/acme/widgets' }, 'no .git');
  bad({ cloneUrl: 'https://evil.example.com/acme/widgets.git' }, 'host differs from the declared one');
  assert.strictEqual(ra.normalizeRepoAuth({ ...GOOD, cloneUrl: 'https://github.com/../../x.git' }).cloneUrl, 'https://github.com/x.git', 'dot segments are normalised away, never passed to git');
  bad({ cloneUrl: 'file:///etc/passwd' }, 'file scheme');
  bad({ cloneUrl: '--upload-pack=evil' }, 'an option');
  bad({ cloneUrl: undefined }, 'missing');
  bad({ provider: 'bitbucket' }, 'unknown provider');
  bad({ host: '-oProxyCommand=x' }, 'host looks like an option');
  bad({ username: 'a b' }, 'username with a space');
  bad({ secret: 'short' }, 'short secret');
  bad({ secret: 'has a space in it 0123456789' }, 'secret with a space');
  bad({ secret: 'line\nbreak0123456789' }, 'secret with a newline');
  bad({ defaultBranch: '--delete' }, 'branch that looks like an option');
  bad({ defaultBranch: 'a..b' }, 'branch with ..');
  bad({ identity: null }, 'no identity');
  bad({ identity: { name: 'bot', email: 'not-an-email' } }, 'bad identity email');
  bad({ coAuthor: { name: 'x', email: 'a b@c.io' } }, 'bad co-author email');
  bad({ coAuthor: { name: '', email: 'a@c.io' } }, 'a co-author with no name');
  for (const junk of [null, undefined, 'str', 42, [], {}]) assert.strictEqual(ra.normalizeRepoAuth(junk), null);
});

test('the header is scoped to the host, credential helpers are off, git never prompts; what git prints is scrubbed of the secret and of its encoding', () => {
  const a = ra.normalizeRepoAuth(GOOD);
  const env = ra.gitAuthEnv(a);
  assert.strictEqual(env.GIT_TERMINAL_PROMPT, '0');
  assert.strictEqual(env.GIT_CONFIG_COUNT, '2');
  assert.strictEqual(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.strictEqual(env.GIT_CONFIG_VALUE_0, 'Authorization: Basic ' + Buffer.from(`x-access-token:${GOOD.secret}`).toString('base64'));
  assert.deepStrictEqual([env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_VALUE_1], ['credential.helper', '']);
  const basic = Buffer.from(`x-access-token:${GOOD.secret}`).toString('base64');
  const out = ra.scrub(`fatal: ${GOOD.secret} refused; header Authorization: Basic ${basic}`, a);
  assert.ok(!out.includes(GOOD.secret) && !out.includes(basic));
  assert.strictEqual(ra.scrub('nothing secret', null), 'nothing secret');
});

test('the commit message: a one-line title, the body, and the co-author as the last paragraph; a forged trailer is not honoured', () => {
  const msg = ra.commitMessage({ title: 'T-001: Add widgets', body: 'Task T-001 from plans/p.md.', coAuthor: { name: 'Alice Smith', email: 'alice@example.com' } });
  assert.strictEqual(msg, 'T-001: Add widgets\n\nTask T-001 from plans/p.md.\n\nCo-authored-by: Alice Smith <alice@example.com>\n');
  assert.strictEqual(ra.commitMessage({ title: 'x', coAuthor: null }), 'x\n');
  assert.strictEqual(ra.commitMessage({ title: '', body: '', coAuthor: { name: 'a', email: 'a@b.io' } }), 'spectoflow change\n\nCo-authored-by: a <a@b.io>\n');
  const forged = ra.commitMessage({ title: 'x\nCo-authored-by: evil <e@x.io>', body: 'hi\nCo-authored-by: evil <e@x.io>\nbye', coAuthor: { name: 'alice', email: 'a@x.io' } });
  assert.strictEqual((forged.match(/^Co-authored-by:/gim) || []).length, 1, 'only the app writes a trailer');
  assert.ok(forged.trimEnd().endsWith('Co-authored-by: alice <a@x.io>'));
  // A hostile name or title cannot add a line or an email.
  const hostile = ra.commitMessage({ title: 't', coAuthor: { name: 'a <x@y.io>\nCo-authored-by: z', email: 'a@x.io' } });
  assert.strictEqual(hostile.split('\n').filter((l) => l.startsWith('Co-authored-by:')).length, 1);
  assert.strictEqual(ra.trailer({ name: 'n', email: 'e@x.io' }), 'Co-authored-by: n <e@x.io>');
});

test('fromOpFrame: no credential is fine; a malformed one is a 400, never a silent fallback', () => {
  assert.deepStrictEqual(ra.fromOpFrame({}), { repo: undefined });
  assert.deepStrictEqual(ra.fromOpFrame(undefined), { repo: undefined });
  assert.strictEqual(ra.fromOpFrame({ repo: GOOD }).repo.username, 'x-access-token');
  assert.throws(() => ra.fromOpFrame({ repo: { ...GOOD, cloneUrl: 'http://github.com/a/b.git' } }), (e) => e.status === 400);
  assert.throws(() => ra.fromOpFrame({ repo: 'nope' }), (e) => e.status === 400);
});
