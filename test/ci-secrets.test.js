'use strict';
// "Add a CI secret" (D100a): the value reaches the tool on STDIN — never argv, never an answer, never a message — with a fake gh / glab that record both.
const { test } = require('node:test');
const assert = require('node:assert');
const secrets = require('../lib/ci-secrets');
const { fakeForge, gitProject, git } = require('./helpers/fake-forge');

const forge = fakeForge();
const env = (extra) => forge.env(extra);
const refused = async (p, code) => { try { await p; } catch (e) { assert.ok(e instanceof secrets.SecretError, String(e && e.stack)); assert.strictEqual(e.code, code, e.message); return e; } assert.fail(`expected ${code}`); };
const withRemote = (url) => { const r = gitProject(); git(r, ['remote', 'add', 'origin', url]); return r; };
const VALUE = 'sup3r-s3cret-v@lue-9f8e7d6c';

test('GitHub: `gh secret set NAME` with the value on stdin — the value is nowhere in the arguments or the answer', async () => {
  forge.reset();
  const root = withRemote('https://github.com/octocat/app.git');
  const r = await secrets.set(root, { name: 'API_TOKEN', value: VALUE }, { env: env() });
  assert.deepStrictEqual(r, { ok: true, provider: 'github', name: 'API_TOKEN', display: 'gh secret set API_TOKEN', label: 'GitHub Actions secret' });
  assert.ok(!JSON.stringify(r).includes(VALUE));
  const call = forge.calls().find((c) => c.args[0] === 'secret');
  assert.deepStrictEqual(call.args, ['secret', 'set', 'API_TOKEN']);
  assert.strictEqual(call.stdin, VALUE, 'the value arrived on stdin, whole');
  for (const c of forge.calls()) assert.ok(!c.args.join(' ').includes(VALUE), 'never an argument');
});

test('GitLab: `glab variable set NAME --masked` with the value on stdin', async () => {
  forge.reset();
  const root = withRemote('git@gitlab.com:tanuki/app.git');
  const r = await secrets.set(root, { name: 'DEPLOY_KEY', value: VALUE }, { env: env() });
  assert.strictEqual(r.provider, 'gitlab'); assert.strictEqual(r.display, 'glab variable set DEPLOY_KEY --masked');
  const call = forge.calls().find((c) => c.args[0] === 'variable');
  assert.deepStrictEqual(call.args, ['variable', 'set', 'DEPLOY_KEY', '--masked']);
  assert.strictEqual(call.stdin, VALUE);
});

test('a multi-line value (a private key) goes through whole on GitHub; GitLab refuses what it cannot mask, with the way out', async () => {
  forge.reset();
  const pem = '-----BEGIN KEY-----\nabc\ndef\n-----END KEY-----\n';
  await secrets.set(withRemote('https://github.com/o/a.git'), { name: 'SSH_KEY', value: pem }, { env: env() });
  assert.strictEqual(forge.calls().find((c) => c.args[0] === 'secret').stdin, pem);
  for (const v of ['short', 'has space inside', 'two\nlines__', 'dollar$sign8chars']) {
    const e = await refused(secrets.set(withRemote('https://gitlab.com/g/a.git'), { name: 'X', value: v }, { env: env() }), 'not-maskable');
    assert.strictEqual(e.status, 400); assert.match(e.message, /Settings > CI\/CD > Variables/); assert.ok(!e.message.includes(v));
  }
});

test('the name is validated before anything runs: capital letters, digits, underscore', async () => {
  forge.reset();
  const root = withRemote('https://github.com/o/a.git');
  for (const name of ['', 'lower', '1START', 'HAS-DASH', 'HAS SPACE', 'A;B', '$(id)', 'X'.repeat(101), '../X', 7, null, undefined, 'ÉTÉ']) {
    const e = await refused(secrets.set(root, { name, value: VALUE }, { env: env() }), 'bad-name');
    assert.strictEqual(e.status, 400);
  }
  for (const name of ['A', '_A', 'API_TOKEN_2', 'X'.repeat(100)]) await secrets.set(root, { name, value: VALUE }, { env: env() });
  assert.strictEqual(forge.calls().filter((c) => c.args[0] === 'secret').length, 4);
});

test('values: empty and non-strings are refused; a null character is refused; nothing ran', async () => {
  forge.reset();
  const root = withRemote('https://github.com/o/a.git');
  for (const value of ['', undefined, null, 5, {}, 'a\0b', 'x'.repeat(48 * 1024 + 1)]) await refused(secrets.set(root, { name: 'A', value }, { env: env() }), value === '' || value == null || typeof value !== 'string' ? 'empty-value' : 'bad-value');
  assert.deepStrictEqual(forge.calls(), []);
});

test('no remote yet, signed out, tool missing: each says what to do, none runs the command', async () => {
  forge.reset();
  await refused(secrets.set(gitProject(), { name: 'A', value: VALUE }, { env: env() }), 'no-remote');
  const o = withRemote('https://git.example.com/o/a.git');
  await refused(secrets.set(o, { name: 'A', value: VALUE }, { env: env() }), 'no-remote');
  await refused(secrets.set(withRemote('https://github.com/o/a.git'), { name: 'A', value: VALUE }, { env: env({ FAKE_FORGE_AUTH: 'none' }) }), 'not-connected');
  assert.ok(!forge.calls().some((c) => c.args[0] === 'secret'));
  const none = { ...process.env, PATH: '/nonexistent' };
  await refused(secrets.set(withRemote('https://github.com/o/a.git'), { name: 'A', value: VALUE, provider: 'github' }, { env: none, find: () => null }), 'tool-missing');
});

test('when the tool fails and echoes the value back, the message does not show it', async () => {
  forge.reset();
  const e = await refused(secrets.set(withRemote('https://github.com/o/a.git'), { name: 'A', value: VALUE }, { env: env({ FAKE_FORGE_FAIL: 'secret', FAKE_FORGE_ECHO: '1' }) }), 'set-failed');
  assert.ok(!e.message.includes(VALUE), e.message);
  assert.match(e.message, /\[hidden\]/);
  const multi = 'line-one-secret\nline-two-secret';
  const m = await refused(secrets.set(withRemote('https://github.com/o/b.git'), { name: 'A', value: multi }, { env: env({ FAKE_FORGE_FAIL: 'secret', FAKE_FORGE_ECHO: '1' }) }), 'set-failed');
  assert.ok(!/line-one-secret|line-two-secret/.test(m.message), m.message);
  // an ordinary failure keeps the tool's own words
  const f = await refused(secrets.set(withRemote('https://github.com/o/c.git'), { name: 'A', value: VALUE }, { env: env({ FAKE_FORGE_FAIL: 'secret' }) }), 'set-failed');
  assert.match(f.message, /Resource not accessible/);
});
