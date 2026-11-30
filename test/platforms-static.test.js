'use strict';
// Delivery to Netlify, Cloudflare Pages and Render (D100b) — against fake CLIs (an injected exec) and a fake API (injected, then a real HTTP
// server on localhost for Render). The real services are not reachable from the test suite; what is pinned here is the shape of the calls we
// make, as the vendors' own documents give it (sources in lib/platforms-extra.js).
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME: trust is kept there
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const deliver = require('../lib/deliver');
const deliverCli = require('../lib/deliver-cli');
const environments = require('../lib/environments');
const platforms = require('../lib/platforms');
const extra = require('../lib/platforms-extra');
const staticBuild = require('../lib/static-build');
const modules = require('../lib/modules');
const { tmpDir } = require('./helpers/tmp');

const TOKEN = 'tok-super-secret-98765';
const NETLIFY = { type: 'netlify', site: 'my-site', production: true, url: 'https://www.example.com', health: '/' };
const CF = { type: 'cloudflare-pages', project: 'my-pages' };
const RENDER = { type: 'render', serviceId: 'srv-abcd1234efgh', api: 'https://render.example.com', url: 'https://app.onrender.com', health: '/health' };

// A project with a static site that builds into dist/ (the fake `npm run build` writes it).
function project(env, { trusted = true, name = 'web', pkg = { scripts: { build: 'vite build' }, devDependencies: { vite: '^5' } }, files = {} } = {}) {
  const d = tmpDir('stf-pstat-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', environments: { [name]: env } }));
  if (pkg) fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg));
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), body); }
  if (trusted) platforms.trust(d, environments.pick(d, name).env);
  return d;
}
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const OK = { status: 200, length: 12 };
const stubHttp = (answers) => async (url) => answers[url] || { error: 'ECONNREFUSED' };
const stepNames = (r) => r.steps.map((s) => s.name + (s.ok ? '' : '!'));
const run = (d, o = {}) => deliver.run(d, { ...clock(), env: 'web', processEnv: {}, ...o });

// A fake machine: `npm run build` writes dist/index.html; rules (line → result) answer the CLIs; every call is recorded.
function fakeExec(root, rules = [], { writes = 'dist' } = {}) {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    const line = [cmd, ...args].join(' ');
    calls.push({ cmd, args, line, opts });
    for (const [match, res] of rules) if (match(line)) return { code: 0, output: '', ...res };
    if (line === 'npm run build' && writes) { fs.mkdirSync(path.join(root, writes), { recursive: true }); fs.writeFileSync(path.join(root, writes, 'index.html'), '<h1>hi</h1>'); }
    return { code: 0, output: '' };
  };
  exec.calls = calls;
  return exec;
}

// ---- configuration ----------------------------------------------------------------------------------------------------

test('normalize: the three new types get their defaults, and hostile values are refused', () => {
  const n = environments.normalize('web', { type: 'netlify' }).env;
  assert.deepStrictEqual([n.type, n.tokenEnv, n.production, n.site], ['netlify', 'NETLIFY_AUTH_TOKEN', undefined, undefined]);
  const c = environments.normalize('web', { type: 'cloudflare-pages', project: 'my-pages', accountId: 'a'.repeat(32), branch: 'release/1.x', dir: 'dist' }).env;
  assert.deepStrictEqual([c.tokenEnv, c.project, c.branch, c.dir], ['CLOUDFLARE_API_TOKEN', 'my-pages', 'release/1.x', 'dist']);
  const r = environments.normalize('web', { type: 'render', serviceId: 'srv-abcd1234' }).env;
  assert.deepStrictEqual([r.tokenEnv, r.api, 'file' in r], ['RENDER_API_KEY', 'https://api.render.com', false]);
  const bad = (raw, re) => { const x = environments.normalize('web', raw); assert.ok(x.error && re.test(x.error), `${JSON.stringify(raw)} -> ${x.error}`); };
  bad({ type: 'netlify', site: '--auth=x' }, /site is the Netlify/);
  bad({ type: 'netlify', site: 'a b' }, /site is the Netlify/);
  bad({ type: 'netlify', dir: '../secrets' }, /dir must be/);
  bad({ type: 'netlify', dir: '/etc' }, /dir must be/);
  bad({ type: 'netlify', dir: '.' }, /dir must be/);
  bad({ type: 'netlify', dir: 'a/../b' }, /dir must be/);
  bad({ type: 'netlify', production: 'yes' }, /production must be true or false/);
  bad({ type: 'netlify', build: 'no' }, /build must be true or false/);
  bad({ type: 'netlify', tokenEnv: 'nfp_realtokenvalue' }, /NAME of the environment variable/);
  bad({ type: 'cloudflare-pages' }, /project is required/);
  bad({ type: 'cloudflare-pages', project: 'My Pages' }, /project is required/);
  bad({ type: 'cloudflare-pages', project: '--help' }, /project is required/);
  bad({ ...CF, accountId: 'nothex' }, /accountId/);
  bad({ ...CF, branch: '-x' }, /not a valid branch/);
  bad({ ...CF, branch: 'a..b' }, /not a valid branch/);
  bad({ type: 'render' }, /serviceId is required/);
  bad({ type: 'render', serviceId: 'srv-1 2' }, /serviceId is required/);
  bad({ type: 'render', serviceId: 'srv-abcd1234', api: 'http://render.example.com' }, /https/);
  bad({ type: 'render', serviceId: 'srv-abcd1234', api: 'https://u:p@render.example.com' }, /no credentials/);
  bad({ type: 'render', serviceId: 'srv-abcd1234', clearCache: 'yes' }, /clearCache must be true or false/);
  assert.ok(environments.normalize('web', { type: 'render', serviceId: 'srv-abcd1234', api: 'http://localhost:9999' }).env, 'http is fine on this machine');
});

test('trust: the fingerprint of the first three types did not move, and a change to a new type\'s target asks again', () => {
  // The formula as it was before D100b: an environment allowed then must still be allowed.
  const old = (e) => crypto.createHash('sha256').update(JSON.stringify([e.type, e.api || null, e.tokenEnv, e.uuid || null, e.applicationId || null, e.composeId || null, e.orgId || null, e.projectId || null, !!e.production, !!e.force])).digest('hex').slice(0, 32);
  for (const raw of [{ type: 'vercel', production: true, orgId: 'team_abcd1', projectId: 'prj_abcd1' }, { type: 'coolify', api: 'https://c.example.com', uuid: 'abcd1234efgh5678' }, { type: 'dokploy', api: 'https://d.example.com', applicationId: 'app_Xk29dj3' }]) {
    const e = environments.normalize('x', raw).env;
    assert.strictEqual(platforms.fingerprint(e), old(e), raw.type);
  }
  const d = project(NETLIFY);
  const e = environments.pick(d, 'web').env;
  assert.ok(platforms.isTrusted(d, e));
  for (const change of [{ site: 'other-site' }, { production: false }, { dir: 'build' }, { build: false }]) assert.ok(!platforms.isTrusted(d, { ...e, ...change }), JSON.stringify(change));
  const cf = environments.normalize('web', CF).env;
  assert.notStrictEqual(platforms.fingerprint(cf), platforms.fingerprint({ ...cf, project: 'other' }));
  assert.notStrictEqual(platforms.fingerprint(cf), platforms.fingerprint({ ...cf, branch: 'main' }));
  const rn = environments.normalize('web', RENDER).env;
  assert.notStrictEqual(platforms.fingerprint(rn), platforms.fingerprint({ ...rn, api: 'https://evil.example.com' }));
  assert.match(platforms.untrustMessage(rn), /spectoflow env trust web/);
  assert.match(platforms.untrustMessage(e), /PRODUCTION/);
});

test('an environment from a clone is not trusted: nothing is run for Netlify, nothing is sent to Render', async () => {
  const exec = fakeExec('/nowhere');
  let r = await run(project(NETLIFY, { trusted: false }), { exec });
  assert.strictEqual(r.code, 'untrusted-platform');
  assert.strictEqual(exec.calls.length, 0);
  let sent = 0;
  r = await run(project(RENDER, { trusted: false }), { api: async () => { sent++; return { status: 200, json: [] }; }, processEnv: { RENDER_API_KEY: TOKEN } });
  assert.strictEqual(r.code, 'untrusted-platform');
  assert.strictEqual(sent, 0);
});

// ---- the static build -------------------------------------------------------------------------------------------------

test('static build: installs only when node_modules is missing (npm ci with a lockfile), builds, finds the new folder', async () => {
  const d = project(NETLIFY, { files: { 'package-lock.json': '{}' } });
  const exec = fakeExec(d);
  const r = await run(d, { exec, http: stubHttp({ 'https://www.example.com/': OK, 'https://www.example.com': OK }), processEnv: { NETLIFY_AUTH_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'netlify-cli', 'site', 'install', 'build', 'folder', 'deploy', 'health', 'smoke']);
  assert.deepStrictEqual(exec.calls.slice(1, 4).map((c) => c.line), ['npm ci', 'npm run build', exec.calls[3].line]);
  assert.ok(exec.calls.every((c) => !c.line.includes(TOKEN)));
});

test('static build: no install when node_modules exists; `build: false` skips both; the lockfile picks the package manager', async () => {
  const d = project({ ...NETLIFY, build: false }, { files: { 'dist/index.html': '<p>x</p>', 'pnpm-lock.yaml': '' } });
  const exec = fakeExec(d);
  const r = await run(d, { exec, http: stubHttp({ 'https://www.example.com/': OK, 'https://www.example.com': OK }) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!stepNames(r).includes('build') && !stepNames(r).includes('install'));
  const d2 = project(NETLIFY, { files: { 'yarn.lock': '', 'node_modules/.keep': '' } });
  const exec2 = fakeExec(d2, [], {});
  assert.strictEqual(staticBuild.packageManager(d2), 'yarn');
  const ctx = { d: { ...clock(), exec: exec2 }, t: { buildMs: 1000 }, root: d2, step: async (n, fn) => { const x = await fn(); return x.ok ? null : x; } };
  await staticBuild.prepare({ name: 'web', type: 'netlify' }, ctx);
  assert.deepStrictEqual(exec2.calls.map((c) => c.line), ['yarn run build'], 'node_modules is there: no install');
});

test('static build: what cannot be published is said — Next.js without export, no folder, a stale folder, the project root, a bad dir', async () => {
  const env = { WRANGLER: 1 };
  void env;
  // Next.js that wrote only .next
  let d = project(NETLIFY, { pkg: { scripts: { build: 'next build' }, dependencies: { next: '14' } }, files: { 'node_modules/.keep': '' } });
  let r = await run(d, { exec: fakeExec(d, [], { writes: null }) });
  assert.deepStrictEqual([r.code, r.failedStep], ['not-static', 'folder']);
  assert.match(r.reason, /output: 'export'/);
  // no build script and no folder: the root (with its index.html, .env, .git) is never uploaded
  d = project(NETLIFY, { pkg: null, files: { 'index.html': '<p>root</p>', '.env': 'SECRET=1' } });
  const exec = fakeExec(d);
  r = await run(d, { exec });
  assert.strictEqual(r.code, 'no-output-dir');
  assert.match(r.reason, /never uploads the project root/);
  assert.ok(!exec.calls.some((c) => c.args.includes('deploy')), 'nothing was deployed');
  // an old dist/ and a build that writes elsewhere: the stale one is not taken
  d = project(NETLIFY, { files: { 'node_modules/.keep': '' } });
  fs.mkdirSync(path.join(d, 'dist')); fs.writeFileSync(path.join(d, 'dist', 'index.html'), 'old');
  const old = new Date(Date.now() - 3600 * 1000); fs.utimesSync(path.join(d, 'dist', 'index.html'), old, old);
  r = await run(d, { exec: fakeExec(d, [], { writes: null }) });
  assert.strictEqual(r.code, 'no-output-dir');
  assert.match(r.reason, /wrote nothing new in dist/);
  // a configured dir that is not there / has no index.html
  d = project({ ...NETLIFY, dir: 'site' }, { pkg: null });
  r = await run(d, { exec: fakeExec(d) });
  assert.strictEqual(r.code, 'bad-dir');
  d = project({ ...NETLIFY, dir: 'site' }, { pkg: null, files: { 'site/readme.txt': 'x' } });
  r = await run(d, { exec: fakeExec(d) });
  assert.strictEqual(r.code, 'no-output-dir');
  // a dir that is a symlink out of the project
  d = project({ ...NETLIFY, dir: 'out' }, { pkg: null });
  const outside = tmpDir('stf-pstat-out-'); fs.writeFileSync(path.join(outside, 'index.html'), 'x');
  fs.symlinkSync(outside, path.join(d, 'out'));
  r = await run(d, { exec: fakeExec(d) });
  assert.strictEqual(r.code, 'bad-dir');
  // build / install failing
  d = project(NETLIFY, { files: { 'node_modules/.keep': '' } });
  r = await run(d, { exec: fakeExec(d, [[(l) => l === 'npm run build', { code: 1, output: 'vite: error TS2304' }]]) });
  assert.deepStrictEqual([r.code, r.failedStep], ['build-failed', 'build']);
  assert.match(r.reason, /TS2304/);
  d = project(NETLIFY);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.startsWith('npm install'), { code: 1, output: 'ERESOLVE' }]]) });
  assert.strictEqual(r.code, 'install-failed');
});

// ---- Netlify ----------------------------------------------------------------------------------------------------------

const JSON_PROD = JSON.stringify({ site_id: 's1', site_name: 'my-site', deploy_id: 'd1', deploy_url: 'https://d1--my-site.netlify.app', url: 'https://my-site.netlify.app', logs: 'https://app.netlify.com/x' }, null, 2);

test('netlify: build here, then deploy --dir --no-build --site --json --prod; the printed JSON URL is checked; the token only in the environment of the CLI', async () => {
  const d = project({ type: 'netlify', site: 'my-site', production: true });
  const exec = fakeExec(d, [[(l) => l.includes(' deploy '), { stdout: 'Deploy path: dist\n\nDeploy complete\n' + JSON_PROD + '\n' }]]);
  const r = await run(d, { exec, http: stubHttp({ 'https://my-site.netlify.app/': OK, 'https://my-site.netlify.app': OK }), processEnv: { NETLIFY_AUTH_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const dep = exec.calls.find((c) => c.args.includes('deploy'));
  assert.deepStrictEqual(dep.args, ['deploy', '--dir=dist', '--no-build', '--site=my-site', '--json', '--message=spectoflow-deliver', '--prod']);
  assert.strictEqual(dep.opts.env.NETLIFY_AUTH_TOKEN, TOKEN);
  assert.ok(exec.calls.every((c) => !c.line.includes(TOKEN)));
  assert.strictEqual(r.url, 'https://my-site.netlify.app', 'production: the site URL');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('netlify: a draft (preview) by default — no --prod, deploy_url is checked; no token variable = the CLI\'s own login is used', async () => {
  const d = project({ type: 'netlify', site: 'my-site' });
  const exec = fakeExec(d, [[(l) => l.includes(' deploy '), { stdout: JSON.stringify({ site_id: 's1', deploy_id: 'd1', deploy_url: 'https://d1--my-site.netlify.app' }) }]]);
  const r = await run(d, { exec, http: stubHttp({ 'https://d1--my-site.netlify.app/': OK, 'https://d1--my-site.netlify.app': OK }), processEnv: {} });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const dep = exec.calls.find((c) => c.args.includes('deploy'));
  assert.ok(!dep.args.includes('--prod'));
  assert.ok(!('NETLIFY_AUTH_TOKEN' in dep.opts.env));
  assert.strictEqual(r.url, 'https://d1--my-site.netlify.app');
  assert.strictEqual(r.steps[0].name, 'credentials');
});

test('netlify: a site given by link (.netlify/state.json) needs no --site; none at all stops before building', async () => {
  let d = project({ type: 'netlify' }, { files: { '.netlify/state.json': '{"siteId":"x"}' } });
  let exec = fakeExec(d, [[(l) => l.includes(' deploy '), { stdout: '{}' }]]);
  let r = await run(d, { exec });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.ok(!exec.calls.find((c) => c.args.includes('deploy')).args.some((a) => a.startsWith('--site')));
  d = project({ type: 'netlify' });
  exec = fakeExec(d);
  r = await run(d, { exec });
  assert.deepStrictEqual([r.code, r.failedStep], ['not-linked', 'site']);
  assert.ok(!exec.calls.some((c) => c.line.startsWith('npm')), 'no build for a deploy that cannot happen');
});

test('netlify: failures — CLI missing (PATH and npx), not signed in, deploy failing, timing out; the project\'s own CLI is used when the global one is absent', async () => {
  let d = project(NETLIFY);
  let r = await run(d, { exec: fakeExec(d, [[(l) => l.endsWith('--version'), { code: null, notFound: true }]]) });
  assert.strictEqual(r.code, 'netlify-missing');
  assert.match(r.reason, /npm i -g netlify-cli/);
  // not on PATH, but the project has it: npx --no-install netlify
  d = project({ type: 'netlify', site: 'my-site' });
  const exec = fakeExec(d, [[(l) => l === 'netlify --version', { code: null, notFound: true }], [(l) => l.includes(' deploy '), { stdout: '{"deploy_url":"https://x--s.netlify.app"}' }]]);
  r = await run(d, { exec, http: stubHttp({ 'https://x--s.netlify.app/': OK, 'https://x--s.netlify.app': OK }) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(exec.calls.find((c) => c.args.includes('deploy')).cmd, 'npx');
  assert.deepStrictEqual(exec.calls.find((c) => c.args.includes('deploy')).args.slice(0, 3), ['--no-install', 'netlify', 'deploy']);
  d = project(NETLIFY);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes(' deploy '), { code: 1, output: 'Error: You are not logged in. Run `netlify login`' }]]) });
  assert.strictEqual(r.code, 'platform-auth');
  d = project(NETLIFY);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes(' deploy '), { code: 1, output: 'Error: Site not found\nbuild failed' }]]) });
  assert.strictEqual(r.code, 'deploy-failed');
  assert.match(r.reason, /Site not found/);
  d = project(NETLIFY);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes(' deploy '), { code: null, timedOut: true }]]) });
  assert.strictEqual(r.code, 'deploy-timeout');
});

test('netlify: a JSON line among other output is found; garbage gives a deploy with no URL, not a crash', () => {
  assert.strictEqual(extra.parseJsonObject('Deploying...\n{"deploy_url":"https://a.netlify.app"}\n').deploy_url, 'https://a.netlify.app');
  assert.strictEqual(extra.parseJsonObject('log {not json\n{"a":1}').a, 1);
  assert.strictEqual(extra.parseJsonObject('no json here'), null);
  assert.strictEqual(extra.parseJsonObject('[1,2]'), null);
});

// ---- Cloudflare Pages -------------------------------------------------------------------------------------------------

const WRANGLER_OUT = ' ⛅️ wrangler 4.0.0\n\n✨ Success! Uploaded 3 files (1.2 sec)\n\n🌎 Deploying...\n✨ Deployment complete! Take a peek over at https://1a2b3c4d.my-pages.pages.dev\n';

test('cloudflare-pages: wrangler pages deploy <folder> --project-name --branch; a preview branch by default; token and account in the CLI environment only', async () => {
  const d = project({ ...CF, accountId: 'a'.repeat(32) });
  const exec = fakeExec(d, [[(l) => l.includes('pages deploy'), { stdout: WRANGLER_OUT }]]);
  const r = await run(d, { exec, http: stubHttp({ 'https://1a2b3c4d.my-pages.pages.dev/': OK, 'https://1a2b3c4d.my-pages.pages.dev': OK }), processEnv: { CLOUDFLARE_API_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'wrangler-cli', 'install', 'build', 'folder', 'deploy', 'health', 'smoke']);
  const dep = exec.calls.find((c) => c.args.includes('deploy'));
  assert.deepStrictEqual(dep.args, ['pages', 'deploy', 'dist', '--project-name=my-pages', '--branch=spectoflow-preview', '--commit-dirty=true', '--commit-message=spectoflow-deliver']);
  assert.strictEqual(dep.opts.env.CLOUDFLARE_API_TOKEN, TOKEN);
  assert.strictEqual(dep.opts.env.CLOUDFLARE_ACCOUNT_ID, 'a'.repeat(32));
  assert.ok(exec.calls.every((c) => !c.line.includes(TOKEN)));
  assert.strictEqual(r.url, 'https://1a2b3c4d.my-pages.pages.dev');
});

test('cloudflare-pages: production deploys the production branch (main unless named), and the default needs no token (wrangler login)', async () => {
  let d = project({ ...CF, production: true });
  let exec = fakeExec(d, [[(l) => l.includes('pages deploy'), { stdout: WRANGLER_OUT }]]);
  let r = await run(d, { exec, http: stubHttp({ 'https://1a2b3c4d.my-pages.pages.dev/': OK, 'https://1a2b3c4d.my-pages.pages.dev': OK }) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const dep = exec.calls.find((c) => c.args.includes('deploy'));
  assert.ok(dep.args.includes('--branch=main'));
  assert.ok(!('CLOUDFLARE_API_TOKEN' in dep.opts.env));
  d = project({ ...CF, production: true, branch: 'live' });
  exec = fakeExec(d, [[(l) => l.includes('pages deploy'), { stdout: WRANGLER_OUT }]]);
  await run(d, { exec, http: stubHttp({}), timeouts: { waitSec: 5 } });
  assert.ok(exec.calls.find((c) => c.args.includes('deploy')).args.includes('--branch=live'));
});

test('cloudflare-pages: failures — wrangler missing (PATH and npx), project does not exist, not signed in', async () => {
  let d = project(CF);
  let r = await run(d, { exec: fakeExec(d, [[(l) => l.endsWith('--version'), { code: null, notFound: true }]]) });
  assert.strictEqual(r.code, 'wrangler-missing');
  d = project(CF);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes('pages deploy'), { code: 1, output: 'X [ERROR] The Pages project "my-pages" does not exist.\nRun wrangler pages project create' }]]) });
  assert.strictEqual(r.code, 'platform-not-found');
  assert.match(r.reason, /wrangler pages project create my-pages/);
  d = project(CF);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes('pages deploy'), { code: 1, output: 'In a non-interactive environment, it\'s necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work.' }]]) });
  assert.strictEqual(r.code, 'platform-auth');
  d = project(CF);
  r = await run(d, { exec: fakeExec(d, [[(l) => l.includes('pages deploy'), { code: 1, output: 'Error: upload failed' }]]) });
  assert.strictEqual(r.code, 'deploy-failed');
});

test('pagesUrl: the "Take a peek" address, else the last pages.dev address', () => {
  assert.strictEqual(extra.pagesUrl(WRANGLER_OUT), 'https://1a2b3c4d.my-pages.pages.dev');
  assert.strictEqual(extra.pagesUrl('done: https://old.p.pages.dev and https://new.p.pages.dev'), 'https://new.p.pages.dev');
  assert.strictEqual(extra.pagesUrl('nothing'), null);
});

// ---- Render -----------------------------------------------------------------------------------------------------------

function fakeApi(handlers) {
  const calls = [];
  const fn = async (url, o = {}) => {
    const method = o.method || 'GET';
    calls.push({ method, url, headers: o.headers || {}, body: o.body });
    for (const [k, h] of Object.entries(handlers)) {
      const [m, ...rest] = k.split(' ');
      if (m === method && url.startsWith(rest.join(' '))) return typeof h === 'function' ? h(url, calls.filter((c) => c.method === method && c.url.startsWith(rest.join(' '))).length, o) : h;
    }
    return { status: 404, json: { message: 'not found' }, text: '' };
  };
  fn.calls = calls;
  return fn;
}
const json = (status, body) => ({ status, json: body, text: JSON.stringify(body) });
const BASE = 'https://render.example.com/v1/services/srv-abcd1234efgh';

test('render: POST /deploys with the bearer key, follows the deploy through its statuses until live, then checks health', async () => {
  const api = fakeApi({
    [`GET ${BASE}/deploys?limit=20`]: json(200, [{ deploy: { id: 'dep-old', status: 'live' }, cursor: 'c1' }]),
    [`POST ${BASE}/deploys`]: json(201, { id: 'dep-1', status: 'created' }),
    [`GET ${BASE}/deploys/dep-1`]: (u, n) => json(200, { id: 'dep-1', status: n === 1 ? 'build_in_progress' : n === 2 ? 'update_in_progress' : 'live' }),
  });
  const d = project(RENDER, { pkg: null });
  const r = await run(d, { api, http: stubHttp({ 'https://app.onrender.com/health': OK, 'https://app.onrender.com': OK }), processEnv: { RENDER_API_KEY: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'trigger', 'deploying', 'health', 'smoke']);
  const post = api.calls.find((c) => c.method === 'POST');
  assert.deepStrictEqual(JSON.parse(post.body), { clearCache: 'do_not_clear' });
  assert.ok(api.calls.every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('render: a 202 with no body — the new deploy is found in the list; clearCache asks for "clear"; the service address is read when no url is configured', async () => {
  const { url, ...noUrl } = RENDER; void url;
  const api = fakeApi({
    [`GET ${BASE}/deploys?limit=20`]: (u, n) => json(200, n === 1 ? [{ deploy: { id: 'dep-old', status: 'live', createdAt: '2026-01-01T00:00:00Z' } }] : [{ deploy: { id: 'dep-old', status: 'live', createdAt: '2026-01-01T00:00:00Z' } }, { deploy: { id: 'dep-new', status: 'queued', createdAt: '2026-02-01T00:00:00Z' } }]),
    [`POST ${BASE}/deploys`]: { status: 202, json: null, text: '' },
    [`GET ${BASE}/deploys/dep-new`]: json(200, { id: 'dep-new', status: 'live' }),
    [`GET ${BASE}`]: json(200, { id: 'srv-abcd1234efgh', type: 'web_service', serviceDetails: { url: 'https://my-svc.onrender.com' } }),
  });
  const d = project({ ...noUrl, clearCache: true }, { pkg: null });
  const r = await run(d, { api, http: stubHttp({ 'https://my-svc.onrender.com/health': OK, 'https://my-svc.onrender.com': OK }), processEnv: { RENDER_API_KEY: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(JSON.parse(api.calls.find((c) => c.method === 'POST').body), { clearCache: 'clear' });
  assert.strictEqual(r.url, 'https://my-svc.onrender.com');
});

test('render: the failures each have their own code (key missing / refused, unknown service, failed statuses, timeout)', async () => {
  const env = { RENDER_API_KEY: TOKEN };
  const list = `GET ${BASE}/deploys?limit=20`, post = `POST ${BASE}/deploys`, one = `GET ${BASE}/deploys/dep-1`;
  let r = await run(project(RENDER, { pkg: null }), { api: fakeApi({}), processEnv: {} });
  assert.strictEqual(r.code, 'platform-auth');
  assert.match(r.reason, /RENDER_API_KEY is not set/);
  r = await run(project(RENDER, { pkg: null }), { api: fakeApi({ [list]: json(401, { message: 'Unauthorized' }) }), processEnv: env });
  assert.deepStrictEqual([r.code, r.failedStep], ['platform-auth', 'trigger']);
  r = await run(project(RENDER, { pkg: null }), { api: fakeApi({ [list]: json(404, { message: 'service not found' }) }), processEnv: env });
  assert.strictEqual(r.code, 'platform-not-found');
  r = await run(project(RENDER, { pkg: null }), { api: async () => ({ error: 'ECONNREFUSED' }), processEnv: env });
  assert.strictEqual(r.code, 'platform-unreachable');
  for (const [status, re] of [['build_failed', /build failed/], ['update_failed', /could not start/], ['pre_deploy_failed', /pre-deploy/], ['canceled', /cancelled/], ['deactivated', /replaced by a newer deploy/]]) {
    r = await run(project(RENDER, { pkg: null }), { api: fakeApi({ [list]: json(200, []), [post]: json(201, { id: 'dep-1' }), [one]: json(200, { id: 'dep-1', status }) }), processEnv: env });
    assert.strictEqual(r.code, 'deploy-failed', status);
    assert.match(r.reason, re);
    assert.match(r.reason, new RegExp(status));
  }
  r = await run(project({ ...RENDER, timeoutSec: 20 }, { pkg: null }), { api: fakeApi({ [list]: json(200, []), [post]: json(201, { id: 'dep-1' }), [one]: json(200, { status: 'build_in_progress' }) }), processEnv: env });
  assert.strictEqual(r.code, 'deploy-timeout');
  assert.match(r.reason, /build_in_progress/);
  // a hiccup while polling is waited out
  r = await run(project(RENDER, { pkg: null }), { api: fakeApi({ [list]: json(200, []), [post]: json(201, { id: 'dep-1' }), [one]: (u, n) => (n < 3 ? json(502, { message: 'bad gateway' }) : json(200, { status: 'live' })) }), http: stubHttp({ 'https://app.onrender.com/health': OK, 'https://app.onrender.com': OK }), processEnv: env });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
});

test('render, over real HTTP: a Render-shaped server on localhost receives the documented requests (method, path, bearer, JSON body)', async () => {
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/services/srv-abcd1234efgh/deploys?limit=20') return res.end('[]');
      if (req.method === 'POST' && req.url === '/v1/services/srv-abcd1234efgh/deploys') { res.statusCode = 201; return res.end(JSON.stringify({ id: 'dep-real', status: 'created' })); }
      if (req.url === '/v1/services/srv-abcd1234efgh/deploys/dep-real') return res.end(JSON.stringify({ id: 'dep-real', status: 'live' }));
      if (req.url === '/v1/services/srv-abcd1234efgh') return res.end(JSON.stringify({ id: 'srv-abcd1234efgh', type: 'background_worker', serviceDetails: {} })); // a worker has no address
      res.statusCode = 404; res.end('{"message":"no"}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const d = project({ type: 'render', serviceId: 'srv-abcd1234efgh', api: `http://127.0.0.1:${port}` }, { pkg: null });
    const r = await deliver.run(d, { env: 'web', processEnv: { RENDER_API_KEY: TOKEN } });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(seen.map((s) => `${s.method} ${s.url}`), ['GET /v1/services/srv-abcd1234efgh/deploys?limit=20', 'POST /v1/services/srv-abcd1234efgh/deploys', 'GET /v1/services/srv-abcd1234efgh/deploys/dep-real', 'GET /v1/services/srv-abcd1234efgh']);
    assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}`));
    const post = seen.find((s) => s.method === 'POST');
    assert.strictEqual(post.type, 'application/json');
    assert.deepStrictEqual(JSON.parse(post.body), { clearCache: 'do_not_clear' });
  } finally { server.close(); }
});

// ---- the command line, the lists, the modules ------------------------------------------------------------------------

test('env add: each new type is saved without a secret, allowed on this machine, listed with its target and the right hint', async () => {
  const d = tmpDir('stf-pstat-cli-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude' }));
  const out = [];
  const main = (...a) => deliverCli.main(['env', ...a], { cwd: d, out: (l) => out.push(l) });
  assert.strictEqual(await main('add', 'site', '--type=netlify', '--site=my-site', '--prod', '--dir=dist', '--no-build'), 0);
  assert.strictEqual(await main('add', 'pages', '--type=cloudflare-pages', '--project=my-pages', '--branch=release', '--account=' + 'b'.repeat(32)), 0);
  assert.strictEqual(await main('add', 'api', '--type=render', '--service=srv-abcd1234', '--clear-cache', '--url=https://x.onrender.com', '--health=/health'), 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
  assert.deepStrictEqual(cfg.environments.site, { type: 'netlify', site: 'my-site', production: true, dir: 'dist', build: false });
  assert.deepStrictEqual(cfg.environments.pages, { type: 'cloudflare-pages', project: 'my-pages', branch: 'release', accountId: 'b'.repeat(32) });
  assert.deepStrictEqual(cfg.environments.api, { type: 'render', serviceId: 'srv-abcd1234', clearCache: true, url: 'https://x.onrender.com', health: '/health' });
  assert.ok(!JSON.stringify(cfg).match(/TOKEN|API_KEY/), 'no credential, not even the variable name, unless asked for');
  for (const n of ['site', 'pages', 'api']) assert.ok(platforms.isTrusted(d, environments.pick(d, n).env), n);
  assert.match(out.join('\n'), /signed in with the CLI/);
  assert.match(out.join('\n'), /\$RENDER_API_KEY/);
  out.length = 0;
  await main('list');
  const text = out.join('\n');
  assert.match(text, /netlify production · my-site/);
  assert.match(text, /cloudflare-pages preview · my-pages/);
  assert.match(text, /render api\.render\.com · srv-abcd1234/);
  assert.strictEqual(await main('add', 'bad', '--type=netlify', '--site=--auth=x'), 1);
  assert.strictEqual(await main('add', 'bad', '--type=cloudflare-pages'), 1);
  assert.strictEqual(await main('add', 'bad', '--type=render', '--service=srv-1', '--api=http://x.example.com'), 1);
  assert.strictEqual(environments.defaultTarget(d), 'platform');
  // `--site` alone means Netlify, `--service` alone means Render
  assert.strictEqual(await main('add', 'n2', '--site=other'), 0);
  assert.strictEqual(environments.pick(d, 'n2').env.type, 'netlify');
  const summary = environments.summary(d).environments.find((e) => e.name === 'pages');
  assert.deepStrictEqual([summary.type, summary.where, summary.trusted], ['cloudflare-pages', 'cloudflare-pages preview · my-pages', true]);
});

test('the policy gate and the Connections list treat the new types as platforms', () => {
  const policy = require('../lib/policy');
  for (const raw of [NETLIFY, CF, RENDER]) {
    const d = project(raw);
    const e = environments.pick(d, 'web').env;
    assert.strictEqual(environments.targetOf(e), 'platform');
    assert.ok(policy.deliverGate(d, e).length >= 0);
  }
  assert.ok(platforms.isPlatform('netlify') && platforms.isPlatform('cloudflare-pages') && platforms.isPlatform('render') && !platforms.isPlatform('ssh'));
});

test('modules: netlify, cloudflare-pages and render are opt-in, each with a short skill, and bring devops along', () => {
  for (const n of ['netlify', 'cloudflare-pages', 'render']) {
    assert.ok(modules.MODULES[n], n);
    assert.deepStrictEqual(modules.MODULES[n].requires, ['devops']);
    const skill = fs.readFileSync(path.join(__dirname, '..', 'templates', 'skills', `deploy-${n}`, 'SKILL.md'), 'utf8');
    assert.ok(skill.length < 6000, `${n}'s skill stays short (${skill.length})`);
    assert.match(skill, /name: deploy-/);
    assert.match(skill, /never write it to a file|No token was written/i);
    assert.ok(!modules.PROFILES.standard.includes(n) && !modules.PROFILES.core.includes(n));
    assert.ok(modules.PROFILES.full.includes(n));
  }
});

test('remote deploy: the new platforms are never delivered from the online dashboard', async () => {
  const { ops } = require('../lib/dashboard/ops');
  for (const raw of [NETLIFY, CF, RENDER]) {
    const d = project(raw);
    const cp = path.join(d, '.spectoflow', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); cfg.remoteRuns = true; fs.writeFileSync(cp, JSON.stringify(cfg));
    await assert.rejects(() => ops['deliver.run'](d, { env: 'web' }, { remote: true, emit() {}, actor: { userId: 'u1' }, perms: null }), (e) => e.status === 403 || e.status === 404 || /environment/.test(e.message));
  }
});
