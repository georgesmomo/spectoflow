'use strict';
// The Connections probes (D98c), with a fake exec answering like each CLI does: installed or not, signed in or not, as whom.
const { test } = require('node:test');
const assert = require('node:assert');
const connections = require('../lib/connections');
const { tmpDir } = require('./helpers/tmp');

const NOT_FOUND = { code: null, stdout: '', stderr: 'spawn ENOENT', notFound: true };
const ok = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr });
const fail = (stderr = '', stdout = '', code = 1) => ({ code, stdout, stderr });
// answers: 'bin arg arg' → result (the first key that is a prefix of the call wins); anything else → not found
function fake(answers) {
  const calls = [];
  const exec = async (bin, args) => {
    const line = [bin, ...args].join(' ');
    calls.push(line);
    const k = Object.keys(answers).sort((a, b) => b.length - a.length).find((p) => line === p || line.startsWith(p + ' '));
    return k ? (typeof answers[k] === 'function' ? answers[k](line) : answers[k]) : NOT_FOUND;
  };
  return { exec, calls };
}
const run = (answers, extra = {}) => { const f = fake(answers); return connections.status(tmpDir('stf-conn-'), { exec: f.exec, useCache: false, ...extra }).then((r) => ({ ...r, calls: f.calls })); };
const by = (r, id) => r.services.find((s) => s.id === id);

test('nothing installed: every service says not installed, with the install page, and Docker too', async () => {
  const r = await run({});
  assert.deepStrictEqual(r.services.map((s) => s.id), ['github', 'gitlab', 'vercel', 'netlify', 'cloudflare']);
  for (const s of r.services) { assert.strictEqual(s.installed, false); assert.strictEqual(s.connected, false); assert.match(s.installPage, /^https:\/\//); assert.ok(s.tool && s.toolName); }
  assert.strictEqual(by(r, 'vercel').npm, true); assert.strictEqual(by(r, 'github').npm, false);
  assert.deepStrictEqual(r.docker, { installed: false, running: false });
  assert.deepStrictEqual(r.environments, []);
});

test('GitHub: gh auth status --json hosts (the active account), then the text of older versions', async () => {
  const json = JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, host: 'github.com', login: 'octocat', tokenSource: 'keyring' }] } });
  let r = await run({ 'gh --version': ok('gh version 2.80\n'), 'gh auth status --json hosts': ok(json) });
  assert.deepStrictEqual({ i: by(r, 'github').installed, c: by(r, 'github').connected, a: by(r, 'github').account, d: by(r, 'github').detail }, { i: true, c: true, a: 'octocat', d: 'github.com' });
  // no --json yet: fall back on the plain text (to stderr in old versions)
  r = await run({ 'gh --version': ok('gh version 2.40\n'), 'gh auth status --json': fail('unknown flag: --json'), 'gh auth status': ok('github.com\n  ✓ Logged in to github.com account octocat (keyring)\n') });
  assert.deepStrictEqual({ c: by(r, 'github').connected, a: by(r, 'github').account }, { c: true, a: 'octocat' });
  r = await run({ 'gh --version': ok('x'), 'gh auth status --json': fail('unknown flag'), 'gh auth status': fail('github.com\n  ✓ Logged in to github.com as hubot (oauth_token)\n') });
  assert.strictEqual(by(r, 'github').account, 'hubot');
  // signed out
  r = await run({ 'gh --version': ok('x'), 'gh auth status --json hosts': fail('You are not logged into any GitHub hosts. To log in, run: gh auth login'), 'gh auth status': fail('You are not logged into any GitHub hosts.') });
  assert.deepStrictEqual({ i: by(r, 'github').installed, c: by(r, 'github').connected, a: by(r, 'github').account }, { i: true, c: false, a: undefined });
  // an account that failed (state != success) is not a login
  r = await run({ 'gh --version': ok('x'), 'gh auth status --json hosts': ok(JSON.stringify({ hosts: { 'github.com': [{ state: 'error', active: true, login: 'octocat' }] } })) });
  assert.strictEqual(by(r, 'github').connected, false);
});

test('GitLab, Vercel, Netlify, Cloudflare: each CLI\'s own status command', async () => {
  const r = await run({
    'glab --version': ok('glab 1.40'), 'glab auth status': fail('gitlab.com\n  ✓ Logged in to gitlab.com as tanuki (/home/u/.config/glab-cli/config.yml)\n  ✓ Token found: **************************\n'),
    'vercel --version': ok('Vercel CLI 39.0.0\n'), 'vercel whoami': ok('Vercel CLI 39.0.0\nmy-vercel-user\n'),
    'netlify --version': ok('netlify-cli/17'), 'netlify status --json': ok(JSON.stringify({ account: { name: 'Nelly Fly', email: 'n@example.com' } })),
    'wrangler --version': ok(' ⛅️ wrangler 3.0'), 'wrangler whoami --json': ok(JSON.stringify({ loggedIn: true, email: 'cf@example.com', accounts: [{ name: 'Acme' }] })),
  });
  assert.strictEqual(by(r, 'gitlab').account, 'tanuki'); assert.strictEqual(by(r, 'gitlab').detail, 'gitlab.com');
  assert.strictEqual(by(r, 'vercel').account, 'my-vercel-user');
  assert.strictEqual(by(r, 'netlify').account, 'Nelly Fly');
  assert.strictEqual(by(r, 'cloudflare').account, 'cf@example.com');
  for (const id of ['gitlab', 'vercel', 'netlify', 'cloudflare']) assert.deepStrictEqual([by(r, id).installed, by(r, id).connected], [true, true]);
});

test('installed but signed out, for each of them', async () => {
  const r = await run({
    'glab --version': ok('x'), 'glab auth status': fail('x glab auth login needed'),
    'vercel --version': ok('x'), 'vercel whoami': fail('Error: No existing credentials found. Please run `vercel login`'),
    'netlify --version': ok('x'), 'netlify status --json': ok('{}'), 'netlify status': ok('Not logged in. Run `netlify login`'),
    'wrangler --version': ok('x'), 'wrangler whoami --json': ok(JSON.stringify({ loggedIn: false })),
  });
  for (const id of ['gitlab', 'vercel', 'netlify', 'cloudflare']) assert.deepStrictEqual([by(r, id).installed, by(r, id).connected, by(r, id).account], [true, false, undefined], id);
});

test('an account name is never free text: a line that is not a plain name does not become one', async () => {
  const r = await run({ 'vercel --version': ok('x'), 'vercel whoami': ok('<script>alert(1)</script> you are logged in\n'), 'gh --version': ok('x'), 'gh auth status --json hosts': ok(JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: '<img src=x onerror=1>' }] } })), 'gh auth status': fail('nothing') });
  assert.strictEqual(by(r, 'vercel').connected, false);
  assert.strictEqual(by(r, 'github').connected, false);
});

test('Docker: not installed / installed and stopped / refused to this user / running with its version', async () => {
  assert.deepStrictEqual((await run({})).docker, { installed: false, running: false });
  let d = (await run({ 'docker --version': ok('Docker version 27'), 'docker info': fail('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?') })).docker;
  assert.deepStrictEqual(d, { installed: true, running: false, detail: 'stopped' });
  d = (await run({ 'docker --version': ok('Docker version 27'), 'docker info': fail('permission denied while trying to connect to the Docker daemon socket') })).docker;
  assert.deepStrictEqual(d, { installed: true, running: false, detail: 'no-access' });
  d = (await run({ 'docker --version': ok('Docker version 27'), 'docker info': ok('27.3.1\n') })).docker;
  assert.deepStrictEqual(d, { installed: true, running: true, version: '27.3.1' });
});

test('a probe that hangs or throws does not break the others', async () => {
  const r = await run({ 'vercel --version': () => { throw new Error('boom'); }, 'gh --version': ok('x'), 'gh auth status --json hosts': () => { throw new Error('boom'); } });
  assert.ok(r.services.length === 5);
  assert.strictEqual(by(r, 'github').connected, false);
});

test('hosting environments set up in the project are listed (the platforms only: not ssh / compose)', async () => {
  const fs = require('node:fs'); const path = require('node:path');
  const root = tmpDir('stf-conn-env-'); fs.mkdirSync(path.join(root, '.spectoflow'));
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ environments: { prod: { type: 'vercel', tokenEnv: 'VERCEL_TOKEN' }, staging: { type: 'ssh', host: 'h.example.com', user: 'u', path: '/srv/app' } } }));
  const f = fake({});
  const r = await connections.status(root, { exec: f.exec, useCache: false });
  assert.deepStrictEqual(r.environments, [{ name: 'prod', type: 'vercel' }]);
});

test('cached for a minute, unless a recheck is asked for', async () => {
  connections.forget();
  const f = fake({ 'vercel --version': ok('x'), 'vercel whoami': ok('me\n') });
  const clock = { t: 1000 };
  const root = tmpDir('stf-conn-cache-');
  await connections.status(root, { exec: f.exec, now: () => clock.t });
  const n = f.calls.length; assert.ok(n > 0);
  await connections.status(root, { exec: f.exec, now: () => clock.t + 59000 });
  assert.strictEqual(f.calls.length, n, 'served from the cache');
  await connections.status(root, { exec: f.exec, now: () => clock.t + 59000, refresh: true });
  assert.strictEqual(f.calls.length, n * 2, 'a recheck probes again');
  clock.t += 130000;
  await connections.status(root, { exec: f.exec, now: () => clock.t });
  assert.strictEqual(f.calls.length, n * 3, 'and so does a stale cache');
  connections.forget();
});

test('the real exec: a program that is not there is `notFound`, a hanging one is stopped', async () => {
  const r = await connections.defaultExec('stf-definitely-not-a-program', ['--version']);
  assert.strictEqual(r.notFound, true);
  const ok2 = await connections.defaultExec(process.execPath, ['-e', 'console.log("hi")']);
  assert.strictEqual(ok2.code, 0); assert.match(ok2.stdout, /hi/);
  const slow = await connections.defaultExec(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], { timeoutMs: 150 });
  assert.strictEqual(slow.timedOut, true);
});
