'use strict';
// Delivery to a hosting platform (D88): Coolify, Dokploy, Vercel — against a fake platform (fake HTTP, fake CLI). The real
// platforms are not reachable from the test suite; what is pinned here is the shape of the calls we make, as the vendors document them.
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME: trust is kept there
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const deliver = require('../lib/deliver');
const deliverCli = require('../lib/deliver-cli');
const environments = require('../lib/environments');
const platforms = require('../lib/platforms');
const policy = require('../lib/policy');
const store = require('../lib/store');
const modules = require('../lib/modules');
const { tmpDir } = require('./helpers/tmp');

const TOKEN = 'tok-super-secret-12345';
const COOLIFY = { type: 'coolify', api: 'https://coolify.example.com', uuid: 'abcd1234efgh5678ijkl9012', url: 'https://app.example.com', health: '/health' };
const DOKPLOY = { type: 'dokploy', api: 'https://dokploy.example.com', applicationId: 'app_Xk29dj3', url: 'https://app.example.com', health: '/health' };
const VERCEL = { type: 'vercel', production: true, url: 'https://app.example.com', health: '/' };

function project(env, { trusted = true, name = 'prod' } = {}) {
  const d = tmpDir('stf-plat-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', environments: { [name]: env } }));
  if (trusted) platforms.trust(d, environments.pick(d, name).env);
  return d;
}
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const OK = { status: 200, length: 12 };
const stubHttp = (answers) => async (url) => answers[url] || { error: 'ECONNREFUSED' };
// A fake platform API: handlers keyed by "METHOD path?…"; records every call.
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
const run = (d, o = {}) => deliver.run(d, { ...clock(), env: 'prod', processEnv: {}, ...o });
const stepNames = (r) => r.steps.map((s) => s.name + (s.ok ? '' : '!'));

// ---- configuration ----------------------------------------------------------------------------------------------------

test('normalize: platform environments get their defaults, and nothing odd gets through', () => {
  const c = environments.normalize('prod', COOLIFY).env;
  assert.deepStrictEqual([c.type, c.api, c.uuid, c.tokenEnv, 'file' in c], ['coolify', 'https://coolify.example.com', 'abcd1234efgh5678ijkl9012', 'COOLIFY_TOKEN', false]);
  assert.strictEqual(environments.normalize('d', DOKPLOY).env.tokenEnv, 'DOKPLOY_API_KEY');
  assert.strictEqual(environments.normalize('v', { type: 'vercel' }).env.tokenEnv, 'VERCEL_TOKEN');
  assert.strictEqual(environments.normalize('v', { type: 'vercel' }).env.production, undefined, 'a Vercel environment is a preview unless it says production');
  const bad = (name, raw, re) => { const r = environments.normalize(name, raw); assert.ok(r.error && re.test(r.error), `${JSON.stringify(raw)} -> ${r.error}`); };
  bad('prod', { ...COOLIFY, api: 'http://coolify.example.com' }, /https/);
  bad('prod', { ...COOLIFY, api: 'https://user:pw@coolify.example.com' }, /no credentials/);
  bad('prod', { ...COOLIFY, api: 'https://c.example.com/?x=1' }, /https/);
  bad('prod', { ...COOLIFY, api: undefined }, /api must be/);
  bad('prod', { ...COOLIFY, uuid: 'a b' }, /uuid is required/);
  bad('prod', { ...COOLIFY, tokenEnv: 'lowercase' }, /NAME of the environment variable/);
  bad('prod', { ...COOLIFY, tokenEnv: 'sk-live-abc123' }, /NAME of the environment variable/);
  bad('prod', { ...DOKPLOY, composeId: 'comp_1234' }, /exactly one/);
  bad('prod', { type: 'dokploy', api: 'https://d.example.com' }, /exactly one/);
  bad('prod', { type: 'vercel', orgId: 'team_abcd' }, /go together/);
  bad('prod', { type: 'vercel', orgId: 'team a', projectId: 'prj_x' }, /not valid ids/);
  assert.ok(environments.normalize('prod', { ...COOLIFY, api: 'http://localhost:8000' }).env, 'http is fine on this machine');
});

test('env add: a platform environment is saved without a secret, allowed on this machine, and listed with its target', async () => {
  const d = tmpDir('stf-plat-cli-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude' }));
  const out = [];
  const main = (...a) => deliverCli.main(['env', ...a], { cwd: d, out: (l) => out.push(l) });
  assert.strictEqual(await main('add', 'prod', '--api=https://coolify.example.com', '--uuid=abcd1234efgh5678ijkl9012', '--url=https://app.example.com', '--health=/health'), 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
  assert.deepStrictEqual(cfg.environments.prod, { type: 'coolify', api: 'https://coolify.example.com', uuid: 'abcd1234efgh5678ijkl9012', url: 'https://app.example.com', health: '/health' });
  assert.ok(environments.pick(d, 'prod').env && platforms.isTrusted(d, environments.pick(d, 'prod').env), 'typing `env add` is the user\'s decision');
  assert.ok(out.join('\n').includes('$COOLIFY_TOKEN'));
  assert.strictEqual(await main('add', 'edge', '--type=vercel', '--prod', '--org=team_abcd1', '--project=prj_abcd1'), 0);
  assert.strictEqual(environments.pick(d, 'edge').env.production, true);
  out.length = 0;
  await main('list');
  assert.match(out.join('\n'), /coolify coolify\.example\.com/);
  assert.match(out.join('\n'), /vercel production · prj_abcd1/);
  assert.strictEqual(await main('add', 'bad', '--api=http://insecure.example.com', '--uuid=abcd1234'), 1);
  assert.strictEqual(environments.defaultTarget(d), 'platform');
});

test('the policy gate for a platform delivery: target=platform is gated by the shipped rule', () => {
  const d = project(COOLIFY);
  fs.copyFileSync(path.join(__dirname, '..', 'templates', 'policy.md'), path.join(d, '.spectoflow', 'policy.md'));
  const reasons = policy.deliverGate(d, environments.pick(d, 'prod').env);
  assert.ok(reasons.length && /remote environment/i.test(reasons.join(' ')), String(reasons));
});

// ---- trust ------------------------------------------------------------------------------------------------------------

test('an environment that came from a clone is not trusted: nothing is sent, and a change of the address asks again', async () => {
  const d = project(COOLIFY, { trusted: false });
  const api = fakeApi({});
  const r = await run(d, { api, processEnv: { COOLIFY_TOKEN: TOKEN } });
  assert.strictEqual(r.code, 'untrusted-platform');
  assert.match(r.reason, /spectoflow env trust prod/);
  assert.strictEqual(api.calls.length, 0, 'the token never left');
  platforms.trust(d, environments.pick(d, 'prod').env);
  // the address is edited by someone else
  const cp = path.join(d, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); cfg.environments.prod.api = 'https://evil.example.com'; fs.writeFileSync(cp, JSON.stringify(cfg));
  const again = await run(d, { api, processEnv: { COOLIFY_TOKEN: TOKEN } });
  assert.strictEqual(again.code, 'untrusted-platform');
  assert.strictEqual(api.calls.length, 0);
});

test('a missing token variable is said, with where to create it — and still nothing is sent', async () => {
  const d = project(COOLIFY);
  const api = fakeApi({});
  const r = await run(d, { api });
  assert.strictEqual(r.code, 'platform-auth');
  assert.match(r.reason, /\$COOLIFY_TOKEN is not set/);
  assert.match(r.reason, /never written to config\.json/);
  assert.strictEqual(api.calls.length, 0);
});

// ---- Coolify ----------------------------------------------------------------------------------------------------------

test('coolify: POST /api/v1/deploy?uuid=… with the bearer token, follows the deployment until finished, then checks health', async () => {
  const d = project(COOLIFY);
  const api = fakeApi({
    'POST https://coolify.example.com/api/v1/deploy': json(200, { deployments: [{ message: 'Application queued for deployment', resource_uuid: COOLIFY.uuid, deployment_uuid: 'dep-1' }] }),
    'GET https://coolify.example.com/api/v1/deployments/dep-1': (u, n) => json(200, { status: n < 3 ? (n === 1 ? 'queued' : 'in_progress') : 'finished' }),
  });
  const http = stubHttp({ 'https://app.example.com/health': OK, 'https://app.example.com': OK });
  const r = await run(d, { api, http, processEnv: { COOLIFY_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'trigger', 'deploying', 'health', 'smoke']);
  const first = api.calls[0];
  assert.strictEqual(first.method, 'POST');
  assert.strictEqual(first.url, `https://coolify.example.com/api/v1/deploy?uuid=${COOLIFY.uuid}`);
  assert.strictEqual(first.headers.authorization, `Bearer ${TOKEN}`);
  assert.strictEqual(api.calls.filter((c) => c.url.endsWith('/deployments/dep-1')).length, 3, 'polled until finished');
  assert.ok(!JSON.stringify(r).includes(TOKEN) && !JSON.stringify(store.readRuntime(d)).includes(TOKEN), 'the token is nowhere in the result or the runtime');
});

test('coolify: force=true asks for a rebuild without the cache', async () => {
  const d = project({ ...COOLIFY, force: true });
  const api = fakeApi({ 'POST https://coolify.example.com/api/v1/deploy': json(200, { deployments: [{ deployment_uuid: 'd2' }] }), 'GET https://coolify.example.com/api/v1/deployments/d2': json(200, { status: 'finished' }) });
  await run(d, { api, http: stubHttp({}), processEnv: { COOLIFY_TOKEN: TOKEN } });
  assert.match(api.calls[0].url, /&force=true$/);
});

test('coolify: the failures each have their own code (auth, unknown resource, nothing queued, failed deployment with its log, timeout)', async () => {
  const env = { COOLIFY_TOKEN: TOKEN };
  const deployUrl = 'POST https://coolify.example.com/api/v1/deploy';
  const dep = 'GET https://coolify.example.com/api/v1/deployments/x';
  let r = await run(project(COOLIFY), { api: fakeApi({ [deployUrl]: json(401, { message: 'Unauthenticated.' }) }), processEnv: env });
  assert.deepStrictEqual([r.code, r.failedStep], ['platform-auth', 'trigger']);
  assert.match(r.reason, /refused the token \(401\)/);
  r = await run(project(COOLIFY), { api: fakeApi({ [deployUrl]: json(404, { message: 'Resource not found.' }) }), processEnv: env });
  assert.strictEqual(r.code, 'platform-not-found');
  r = await run(project(COOLIFY), { api: fakeApi({ [deployUrl]: json(200, { deployments: [{ message: 'Resource already deploying' }] }) }), processEnv: env });
  assert.strictEqual(r.code, 'platform-failed');
  assert.match(r.reason, /started no deployment: Resource already deploying/);
  r = await run(project(COOLIFY), { api: fakeApi({ [deployUrl]: { error: 'ECONNREFUSED' } }), processEnv: env });
  assert.strictEqual(r.code, 'platform-unreachable');
  r = await run(project(COOLIFY), { api: fakeApi({ [deployUrl]: json(200, { deployments: [{ deployment_uuid: 'x' }] }), [dep]: json(200, { status: 'failed', logs: JSON.stringify([{ output: 'npm ERR! build failed', hidden: false }, { output: 'secret hidden line', hidden: true }]) }) }), processEnv: env });
  assert.strictEqual(r.code, 'deploy-failed');
  assert.match(r.output, /npm ERR! build failed/);
  assert.ok(!/hidden line/.test(r.output));
  r = await run(project({ ...COOLIFY, timeoutSec: 30 }), { api: fakeApi({ [deployUrl]: json(200, { deployments: [{ deployment_uuid: 'x' }] }), [dep]: json(200, { status: 'in_progress' }) }), processEnv: env });
  assert.strictEqual(r.code, 'deploy-timeout');
  assert.match(r.reason, /still deploying after 30s/);
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('coolify: a hiccup while polling (a 502, a dropped connection) is waited out, not a failure', async () => {
  const d = project(COOLIFY);
  const api = fakeApi({
    'POST https://coolify.example.com/api/v1/deploy': json(200, { deployments: [{ deployment_uuid: 'h1' }] }),
    'GET https://coolify.example.com/api/v1/deployments/h1': (u, n) => (n === 1 ? json(502, {}) : n === 2 ? { error: 'ECONNRESET' } : json(200, { status: 'finished' })),
  });
  const r = await run(d, { api, http: stubHttp({ 'https://app.example.com/health': OK, 'https://app.example.com': OK }), processEnv: { COOLIFY_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true);
});

// ---- Dokploy ----------------------------------------------------------------------------------------------------------

test('dokploy: POST /api/application.deploy with x-api-key, finds the NEW deployment in the list and follows it until done', async () => {
  const d = project(DOKPLOY);
  const list = 'GET https://dokploy.example.com/api/deployment.all?applicationId=app_Xk29dj3';
  let triggered = false;
  const api = fakeApi({
    [list]: (u, n) => json(200, triggered
      ? [{ deploymentId: n < 4 ? 'new1' : 'new1', status: n < 4 ? 'running' : 'done', createdAt: '2026-11-13T10:00:00.000Z' }, { deploymentId: 'old1', status: 'done', createdAt: '2026-11-12T10:00:00.000Z' }]
      : [{ deploymentId: 'old1', status: 'done', createdAt: '2026-11-12T10:00:00.000Z' }]),
    'POST https://dokploy.example.com/api/application.deploy': () => { triggered = true; return json(200, {}); },
  });
  const r = await run(d, { api, http: stubHttp({ 'https://app.example.com/health': OK, 'https://app.example.com': OK }), processEnv: { DOKPLOY_API_KEY: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'trigger', 'deploying', 'health', 'smoke']);
  const post = api.calls.find((c) => c.method === 'POST');
  assert.strictEqual(post.headers['x-api-key'], TOKEN);
  assert.deepStrictEqual(JSON.parse(post.body), { applicationId: 'app_Xk29dj3' });
  assert.ok(!('authorization' in post.headers));
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('dokploy: an old finished deployment is not mistaken for ours; an error status fails with Dokploy\'s message; compose uses its own endpoints', async () => {
  const env = { DOKPLOY_API_KEY: TOKEN };
  // ours never appears: the old one is `done`, which must not count
  let r = await run(project({ ...DOKPLOY, timeoutSec: 20 }), { api: fakeApi({
    'GET https://dokploy.example.com/api/deployment.all': json(200, [{ deploymentId: 'old1', status: 'done', createdAt: '2026-11-12T10:00:00.000Z' }]),
    'POST https://dokploy.example.com/api/application.deploy': json(200, {}),
  }), processEnv: env });
  assert.strictEqual(r.code, 'deploy-timeout');
  assert.match(r.reason, /started no new deployment/);
  r = await run(project(DOKPLOY), { api: fakeApi({
    'GET https://dokploy.example.com/api/deployment.all': (u, n) => json(200, n === 1 ? [] : [{ deploymentId: 'n1', status: 'error', createdAt: '2026-11-13T10:00:00.000Z', errorMessage: 'Build failed: exit 1' }]),
    'POST https://dokploy.example.com/api/application.deploy': json(200, {}),
  }), processEnv: env });
  assert.strictEqual(r.code, 'deploy-failed');
  assert.match(r.reason, /failed: Build failed: exit 1/);
  // compose
  const api = fakeApi({
    'GET https://dokploy.example.com/api/deployment.allByCompose?composeId=comp_Abcd1': (u, n) => json(200, n === 1 ? [] : [{ deploymentId: 'c1', status: 'done', createdAt: '2026-11-13T10:00:00.000Z' }]),
    'POST https://dokploy.example.com/api/compose.deploy': json(200, {}),
  });
  r = await run(project({ type: 'dokploy', api: 'https://dokploy.example.com', composeId: 'comp_Abcd1' }), { api, processEnv: env });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(JSON.parse(api.calls.find((c) => c.method === 'POST').body), { composeId: 'comp_Abcd1' });
  // auth
  r = await run(project(DOKPLOY), { api: fakeApi({ 'GET https://dokploy.example.com/api/deployment.all': json(401, { message: 'Unauthorized' }) }), processEnv: env });
  assert.strictEqual(r.code, 'platform-auth');
});

// ---- Vercel -----------------------------------------------------------------------------------------------------------

function stubExec(rules = []) {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    const line = [cmd, ...args].join(' ');
    calls.push({ cmd, args, line, opts });
    for (const [match, res] of rules) if (match(line)) return { code: 0, output: '', ...res };
    return { code: 0, output: '' };
  };
  exec.calls = calls;
  return exec;
}

test('vercel: pull, build and deploy --prebuilt --prod through the CLI, the token only in VERCEL_TOKEN, the printed URL is health-checked', async () => {
  const d = project({ type: 'vercel', production: true, orgId: 'team_abcd1', projectId: 'prj_abcd1' });
  const exec = stubExec([[(l) => l.startsWith('vercel deploy'), { stdout: 'https://myapp-abc123.vercel.app\n', output: 'Inspect: https://vercel.com/x\nhttps://myapp-abc123.vercel.app\n' }]]);
  const http = stubHttp({ 'https://myapp-abc123.vercel.app/': OK, 'https://myapp-abc123.vercel.app': OK });
  const r = await run(d, { exec, http, processEnv: { VERCEL_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(stepNames(r), ['credentials', 'vercel-cli', 'pull', 'build', 'deploy', 'health', 'smoke']);
  assert.deepStrictEqual(exec.calls.map((c) => c.line), ['vercel --version', 'vercel pull --yes --environment=production', 'vercel build --prod', 'vercel deploy --prebuilt --prod']);
  for (const c of exec.calls.slice(1)) {
    assert.strictEqual(c.opts.env.VERCEL_TOKEN, TOKEN);
    assert.deepStrictEqual([c.opts.env.VERCEL_ORG_ID, c.opts.env.VERCEL_PROJECT_ID], ['team_abcd1', 'prj_abcd1']);
    assert.ok(!c.line.includes(TOKEN), 'never on a command line (it would show in the process list)');
  }
  assert.strictEqual(r.url, 'https://myapp-abc123.vercel.app', 'the result names the deployment that was checked');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('vercel: a preview by default (no --prod, preview environment); a configured url wins over the printed one', async () => {
  const d = project({ type: 'vercel', url: 'https://www.example.com', health: '/' });
  const exec = stubExec([[(l) => l.startsWith('vercel deploy'), { stdout: 'https://x.vercel.app\n' }]]);
  const r = await run(d, { exec, http: stubHttp({ 'https://www.example.com/': OK, 'https://www.example.com': OK }), processEnv: { VERCEL_TOKEN: TOKEN } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(exec.calls.map((c) => c.line), ['vercel --version', 'vercel pull --yes --environment=preview', 'vercel build', 'vercel deploy --prebuilt']);
  assert.strictEqual(r.url, 'https://www.example.com');
});

test('vercel: failures — CLI missing, token missing, pull / build / deploy failing, a protected preview answering 401', async () => {
  const env = { VERCEL_TOKEN: TOKEN };
  let r = await run(project(VERCEL), { exec: stubExec([[(l) => l === 'vercel --version', { code: null, notFound: true }]]), processEnv: env });
  assert.strictEqual(r.code, 'vercel-missing');
  r = await run(project(VERCEL), { exec: stubExec(), processEnv: {} });
  assert.strictEqual(r.code, 'platform-auth');
  r = await run(project(VERCEL), { exec: stubExec([[(l) => l.startsWith('vercel pull'), { code: 1, output: 'Error: Project not found' }]]), processEnv: env });
  assert.deepStrictEqual([r.code, r.failedStep], ['pull-failed', 'pull']);
  r = await run(project(VERCEL), { exec: stubExec([[(l) => l.startsWith('vercel build'), { code: 1, output: 'Error: Command "npm run build" exited with 1' }]]), processEnv: env });
  assert.strictEqual(r.code, 'build-failed');
  assert.match(r.reason, /npm run build/);
  r = await run(project(VERCEL), { exec: stubExec([[(l) => l.startsWith('vercel deploy'), { code: 1, output: 'Error: rate limited' }]]), processEnv: env });
  assert.strictEqual(r.code, 'deploy-failed');
  r = await run(project({ type: 'vercel' }), { exec: stubExec([[(l) => l.startsWith('vercel deploy'), { stdout: 'https://prot.vercel.app\n' }]]), http: stubHttp({ 'https://prot.vercel.app/': { status: 401, length: 3 } }), processEnv: env, timeouts: { waitSec: 5 } });
  assert.strictEqual(r.code, 'health-failed');
  assert.match(r.reason, /protected Vercel deployment answers anonymous requests with 401/);
});

test('deploymentUrl: the last line that is just an https URL', () => {
  assert.strictEqual(platforms.deploymentUrl('Inspect: https://vercel.com/a/b\nhttps://app-1.vercel.app\n'), 'https://app-1.vercel.app');
  assert.strictEqual(platforms.deploymentUrl('Error: nothing here'), null);
});

// ---- the kit ----------------------------------------------------------------------------------------------------------

test('modules: coolify, dokploy and vercel are opt-in, each with its own short skill, and bring devops along', () => {
  for (const n of ['coolify', 'dokploy', 'vercel']) {
    assert.ok(modules.MODULES[n], n);
    assert.deepStrictEqual(modules.MODULES[n].requires, ['devops']);
    const skill = fs.readFileSync(path.join(__dirname, '..', 'templates', 'skills', `deploy-${n}`, 'SKILL.md'), 'utf8');
    assert.ok(skill.length < 6000, `${n}'s skill stays short (${skill.length})`);
    assert.match(skill, /token/i);
    assert.ok(!modules.PROFILES.standard.includes(n) && !modules.PROFILES.core.includes(n));
    assert.ok(modules.PROFILES.full.includes(n));
  }
  const d = tmpDir('stf-plat-mod-');
  execFileSync('node', [path.join(__dirname, '..', 'bin', 'spectoflow.js'), 'init', d, '--agent=claude'], { stdio: 'pipe', env: { ...process.env, SPECTOFLOW_HOME: process.env.SPECTOFLOW_HOME } });
  assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'skills', 'deploy-vercel')));
  const rep = modules.add(d, path.join(__dirname, '..', 'templates'), 'vercel');
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'skills', 'deploy-vercel', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'agents', 'devops.md')), 'devops came along');
  assert.ok(fs.existsSync(path.join(d, '.spectoflow', 'skills', 'deploy', 'SKILL.md')));
  assert.deepStrictEqual(modules.readCfg(d).modules.sort(), ['devops', 'vercel']);
  assert.ok(rep.notes.some((x) => /Also added the devops module/.test(x)));
});

test('the real HTTP transport: a Coolify-shaped server on localhost receives the documented request (method, path, query, bearer header)', async () => {
  const http = require('node:http');
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && req.url.startsWith('/api/v1/deploy')) return res.end(JSON.stringify({ deployments: [{ message: 'queued', resource_uuid: 'r', deployment_uuid: 'real-dep' }] }));
    if (req.url === '/api/v1/deployments/real-dep') return res.end(JSON.stringify({ status: 'finished' }));
    res.statusCode = 404; return res.end('{"message":"no"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const d = project({ type: 'coolify', api: `http://127.0.0.1:${port}`, uuid: 'abcd1234efgh5678ijkl9012' });
    const r = await deliver.run(d, { env: 'prod', processEnv: { COOLIFY_TOKEN: TOKEN } });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(seen.map((s) => `${s.method} ${s.url}`), ['POST /api/v1/deploy?uuid=abcd1234efgh5678ijkl9012', 'GET /api/v1/deployments/real-dep']);
    assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}`));
  } finally { server.close(); }
});

test('remote deploy: a platform environment is never delivered from the online dashboard (its token is the machine owner\'s)', async () => {
  const { ops } = require('../lib/dashboard/ops');
  const d = project(COOLIFY);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); cfg.remoteRuns = true; fs.writeFileSync(cp, JSON.stringify(cfg));
  await assert.rejects(() => ops['deliver.run'](d, { env: 'prod' }, { remote: true, emit() {}, actor: { userId: 'u1' }, perms: null }), (e) => e.status === 403 || e.status === 404 || /coolify environment/.test(e.message));
});
