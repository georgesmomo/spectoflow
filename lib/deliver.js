'use strict';
/*
 * Local delivery (D83): from "the code is written" to "the application runs, is healthy and answers" — on this
 * machine in Docker, or on a VPS over SSH. Zero dependency; every external program (docker, ssh, rsync, npx) is
 * started with an argument array, never through a shell, so nothing from config.json is ever interpreted.
 *
 *   compose  docker --version · docker info · docker compose version · the compose file exists
 *            → docker compose build → docker compose up -d --wait → health check → smoke test
 *   ssh      ssh / rsync present · the server has docker compose (and the folder)
 *            → rsync the project to <user>@<host>:<path> → ssh: docker compose up -d --build --wait → health → smoke
 *
 *   platform coolify · dokploy · vercel (lib/platforms.js, D88) · netlify · cloudflare-pages · render (lib/platforms-extra.js, D100b): the
 *            platform's own deploy through its API / CLI, followed until it says it finished → health check → smoke. Netlify and
 *            Cloudflare Pages first install + build the site and publish its folder (lib/static-build.js). Reason codes:
 *            untrusted-platform · platform-auth · platform-not-found · platform-unreachable · platform-failed · deploy-failed ·
 *            deploy-timeout · vercel-missing · netlify-missing · wrangler-missing · pull-failed · not-linked · install-failed ·
 *            build-failed · no-output-dir · not-static · bad-dir.
 *
 * Health = an HTTP GET on <url><health> retried with a growing pause until it answers 2xx/3xx or the window ends.
 * Smoke = the project's own Playwright smoke spec when it has Playwright and a `*smoke*.spec.*` file; otherwise an
 * HTTP 200 on <url> with a non-empty body. An environment without a url relies on `compose up --wait` alone.
 *
 * Every failure carries a reason CODE a caller can switch on: docker-missing · docker-daemon · compose-missing ·
 * no-compose-file · no-environment · bad-config · build-failed · up-failed · health-failed · smoke-failed ·
 * ssh-missing · rsync-missing · ssh-failed · sync-failed · busy. The last result is kept in
 * `runtime.delivery` (the dashboard shows it; `check:health` of the workflow reads the same environment).
 *
 * `exec` and `http` are injectable (tests run the whole thing with stubs).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const store = require('./store');
const environments = require('./environments');
const platforms = require('./platforms');

const TAIL = 1500;
const DEFAULTS = { dockerCheckMs: 30000, buildMs: 20 * 60000, syncMs: 10 * 60000, sshMs: 60000, smokeMs: 5 * 60000, waitSec: 120, httpMs: 5000, platformWaitSec: 15 * 60 };

const clip = (s, n = TAIL) => { const t = String(s || '').trim(); return t.length > n ? '…' + t.slice(-n) : t; };
const lastLines = (s, n = 6) => String(s || '').trim().split('\n').slice(-n).join(' | ').slice(0, 500);

// ---- real executor / http (replaced in tests) -------------------------------------------------------------------------
// → { code, output, timedOut, notFound, error }. stdout and stderr together (docker writes progress to stderr).
function defaultExec(cmd, args, { cwd, timeoutMs = DEFAULTS.buildMs, env } = {}) {
  return new Promise((resolve) => {
    let out = '', so = '', done = false, timedOut = false, timer = null;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: null, output: out, stdout: so, timedOut, ...r }); };
    let child;
    try {
      // On Windows npm & co are .cmd shims that only start through a shell; the words are plain (checked by callers).
      child = spawn(cmd, args, { cwd, env: { ...process.env, ...(env || {}) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && /^(npm|npx|pnpm|yarn|bun|vercel|netlify|wrangler)$/.test(cmd) });
    } catch (e) { return finish({ error: e.message, notFound: e.code === 'ENOENT' }); }
    timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    const take = (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-30000); };
    child.stdout && child.stdout.on('data', (x) => { so += x.toString(); if (so.length > 60000) so = so.slice(-30000); take(x); });
    child.stderr && child.stderr.on('data', take);
    child.on('error', (e) => finish({ error: e.message, notFound: e.code === 'ENOENT' }));
    child.on('close', (code) => finish({ code }));
  });
}
// → { status, length } or { error }.
async function defaultHttp(url, { timeoutMs = DEFAULTS.httpMs, redirect = 'follow' } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, redirect, headers: { 'user-agent': 'spectoflow-deliver' } });
    const body = await res.text();
    return { status: res.status, length: body.length };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timed out' : String((e.cause && (e.cause.code || e.cause.message)) || e.message) };
  } finally { clearTimeout(timer); }
}
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deps = (o) => ({ exec: o.exec || defaultExec, http: o.http || defaultHttp, api: o.api || platforms.defaultApi, sleep: o.sleep || defaultSleep, now: o.now || Date.now });

// ---- health + smoke -----------------------------------------------------------------------------------------------
const joinUrl = (base, p) => base.replace(/\/+$/, '') + (p || '');

// Retry GET <url> with a growing pause until it answers 2xx/3xx or `timeoutSec` has passed.
async function waitHealthy(url, { http, sleep, now }, { timeoutSec = DEFAULTS.waitSec, httpMs = DEFAULTS.httpMs } = {}) {
  const start = now();
  let attempts = 0, delay = 500, last = {};
  for (;;) {
    attempts++;
    last = await http(url, { timeoutMs: httpMs, redirect: 'manual' });
    if (!last.error && last.status >= 200 && last.status < 400) return { ok: true, url, status: last.status, attempts, ms: now() - start };
    if (now() - start + delay > timeoutSec * 1000) break;
    await sleep(delay);
    delay = Math.min(delay * 2, 5000);
  }
  return { ok: false, url, status: last.status || null, error: last.error || null, attempts, ms: now() - start };
}

// The project's own Playwright smoke spec → its path relative to the project, or null (no Playwright config, or no spec).
function findSmokeSpec(root) {
  if (!['ts', 'js', 'mjs', 'cjs', 'mts'].some((x) => fs.existsSync(path.join(root, `playwright.config.${x}`)))) return null;
  const skip = new Set(['node_modules', '.git', '.spectoflow', 'dist', 'build', 'coverage', 'test-results', 'playwright-report']);
  let seen = 0, found = null;
  const walk = (dir, depth) => {
    if (found || depth > 3 || seen > 2000) return;
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of list) {
      if (++seen > 2000 || found) return;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { if (!skip.has(e.name) && !e.name.startsWith('.')) walk(fp, depth + 1); }
      else if (e.isFile() && /smoke[^/\\]*\.(spec|test)\.(m?[jt]s|[jt]sx?)$/i.test(e.name)) found = path.relative(root, fp).split(path.sep).join('/');
    }
  };
  walk(root, 0);
  return found;
}

async function httpSmoke(env, d, httpMs) {
  const r = await d.http(env.url, { timeoutMs: httpMs * 2, redirect: 'follow' });
  if (r.error) return { kind: 'http', ok: false, reason: `GET ${env.url} failed: ${r.error}` };
  if (r.status !== 200) return { kind: 'http', ok: false, reason: `GET ${env.url} answered ${r.status}, expected 200` };
  if (!r.length) return { kind: 'http', ok: false, reason: `GET ${env.url} answered 200 with an empty body` };
  return { kind: 'http', ok: true, status: 200, bytes: r.length };
}
async function playwrightSmoke(root, env, spec, d, ms) {
  // --no-install: never download anything — the project's own Playwright, or the smoke fails with a clear message.
  const r = await d.exec('npx', ['--no-install', 'playwright', 'test', spec, '--reporter=line'], { cwd: root, timeoutMs: ms, env: { BASE_URL: env.url || '', PLAYWRIGHT_BASE_URL: env.url || '', CI: '1' } });
  if (r.notFound) return { kind: 'playwright', ok: false, spec, reason: 'npx is not installed' };
  if (r.timedOut) return { kind: 'playwright', ok: false, spec, reason: `the smoke spec ${spec} timed out`, output: clip(r.output) };
  return r.code === 0
    ? { kind: 'playwright', ok: true, spec, output: clip(r.output, 400) }
    : { kind: 'playwright', ok: false, spec, reason: `the smoke spec ${spec} failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
}
// → { kind, ok, skipped?, reason?, … }: what `env.smoke` says to run (auto: Playwright smoke spec when there is one, else HTTP).
async function smoke(root, env, d, t) {
  if (env.smoke === 'none') return { kind: 'none', ok: true, skipped: true, note: 'smoke test turned off for this environment' };
  const spec = env.smoke === 'http' ? null : findSmokeSpec(root);
  if (env.smoke === 'playwright' && !spec) return { kind: 'playwright', ok: false, reason: 'smoke is "playwright" but the project has no playwright.config and *smoke*.spec file' };
  if (!env.url) return { kind: spec ? 'playwright' : 'http', ok: true, skipped: true, note: 'no url configured — nothing to smoke-test (spectoflow env add … --url=…)' };
  return spec ? playwrightSmoke(root, env, spec, d, t.smokeMs) : httpSmoke(env, d, t.httpMs);
}

// ---- the run ------------------------------------------------------------------------------------------------------
const inFlight = new Set();

const q = (s) => `'${s}'`; // every value quoted here passed environments.normalize: no quote, space or metacharacter

function sshOptions(env) { return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...(env.port ? ['-p', String(env.port)] : [])]; }

// What the dashboard and `check:health` keep: the outcome without the bulky outputs.
function summarize(result) {
  return {
    env: result.env, type: result.type, ok: result.ok, status: result.status, code: result.code, reason: result.reason ? clip(result.reason, 500) : null,
    url: result.url, failedStep: result.failedStep, health: result.health, smoke: result.smoke ? { kind: result.smoke.kind, ok: result.smoke.ok, ...(result.smoke.skipped ? { skipped: true } : {}) } : null,
    steps: result.steps.map((s) => ({ name: s.name, ok: s.ok, ...(s.skipped ? { skipped: true } : {}), ms: s.ms })),
    ...(result.startedBy ? { startedBy: result.startedBy } : {}),
    output: result.output ? clip(result.output, 1200) : null, startedAt: result.startedAt, endedAt: result.endedAt || null, durationMs: result.durationMs || null,
  };
}

// opts: { env (name), exec, http, sleep, now, timeouts, persist (default true), onUpdate(summary), onStep(step) }
// → { ok, env, type, url, status, code, reason, failedStep, steps, health, smoke, output, startedAt, endedAt, durationMs }
async function run(root, opts = {}) {
  const d = deps(opts);
  const t = { ...DEFAULTS, ...(opts.timeouts || {}) };
  const startedMs = d.now();
  const result = { ok: false, env: null, type: null, url: null, status: 'running', code: null, reason: null, failedStep: null, steps: [], health: null, smoke: null, output: null, startedAt: new Date().toISOString(), ...(opts.startedBy ? { startedBy: opts.startedBy } : {}) };
  const persist = opts.persist !== false && fs.existsSync(path.join(root, '.spectoflow', 'config.json'));
  const publish = () => {
    const s = summarize(result);
    if (persist) { try { store.updateRuntime(root, (rt) => { rt.delivery = s; }); } catch { /* the result is still returned */ } }
    if (opts.onUpdate) try { opts.onUpdate(s); } catch { /* a listener must not break a delivery */ }
  };
  const end = (code, reason, failedStep, output) => {
    if (code) Object.assign(result, { ok: false, status: 'failed', code, reason, failedStep: failedStep || null, output: output || null });
    else Object.assign(result, { ok: true, status: 'healthy' });
    result.endedAt = new Date().toISOString();
    result.durationMs = d.now() - startedMs;
    publish();
    return result;
  };

  const picked = environments.pick(root, opts.env);
  if (picked.error) return end(picked.code || 'no-environment', picked.error, null);
  const env = picked.env;
  Object.assign(result, { env: env.name, type: env.type, url: env.url });
  const key = `${path.resolve(root)}\n${env.name}`;
  // Not recorded: it must never overwrite the state of the delivery that is really running.
  if (inFlight.has(key)) return Object.assign(result, { status: 'failed', code: 'busy', reason: `a delivery to "${env.name}" is already running`, endedAt: new Date().toISOString(), durationMs: 0 });
  inFlight.add(key);
  const waitSec = env.timeoutSec || t.waitSec;
  let deployedUrl = null;
  publish();

  // One step: timed, recorded, and the run stops at the first one that fails. fn → { ok, code?, reason?, output?, skipped?, note? }.
  const step = async (name, fn) => {
    const s0 = d.now();
    let r;
    try { r = await fn(); } catch (e) { r = { ok: false, code: 'error', reason: e.message }; }
    const rec = { name, ok: !!r.ok, ms: d.now() - s0, ...(r.skipped ? { skipped: true } : {}), ...(r.note ? { note: r.note } : {}) };
    result.steps.push(rec);
    if (opts.onStep) try { opts.onStep({ ...rec, ...(r.ok ? {} : { reason: r.reason }) }); } catch { /* ignore */ }
    if (r.ok) { publish(); return null; }
    return end(r.code || name, r.reason, name, r.output);
  };
  const logsOf = async (cmd, args, cwd) => { const r = await d.exec(cmd, args, { cwd, timeoutMs: t.dockerCheckMs }); return r.output ? `\n--- logs ---\n${clip(r.output, 900)}` : ''; };

  try {
    let stop;
    if (env.type === 'compose') {
      const file = env.file;
      const compose = (...a) => ['compose', '-f', file, ...a];
      if ((stop = await step('docker', async () => {
        const v = await d.exec('docker', ['--version'], { cwd: root, timeoutMs: t.dockerCheckMs });
        if (v.notFound || v.code !== 0) return { ok: false, code: 'docker-missing', reason: 'Docker is not installed (or not on PATH) — install it from https://docs.docker.com/get-docker/ and run this again', output: clip(v.output) };
        const info = await d.exec('docker', ['info', '--format', '{{.ServerVersion}}'], { cwd: root, timeoutMs: t.dockerCheckMs });
        if (info.code !== 0) return { ok: false, code: 'docker-daemon', reason: `Docker is installed but its daemon does not answer — start Docker (or check your permission on the socket): ${lastLines(info.output, 2)}`, output: clip(info.output) };
        const c = await d.exec('docker', ['compose', 'version'], { cwd: root, timeoutMs: t.dockerCheckMs });
        if (c.code !== 0) return { ok: false, code: 'compose-missing', reason: 'Docker Compose v2 is missing (`docker compose version` fails) — install the compose plugin: https://docs.docker.com/compose/install/', output: clip(c.output) };
        return { ok: true };
      }))) return stop;
      if ((stop = await step('compose-file', async () => (fs.existsSync(path.join(root, file))
        ? { ok: true }
        : { ok: false, code: 'no-compose-file', reason: `${file} not found in the project — write a Dockerfile and a compose file first (the deploy skill does), or set another one: spectoflow env add ${env.name} --file=<path>` })))) return stop;
      if ((stop = await step('build', async () => {
        const r = await d.exec('docker', compose('build'), { cwd: root, timeoutMs: t.buildMs });
        if (r.timedOut) return { ok: false, code: 'build-failed', reason: `docker compose build timed out after ${Math.round(t.buildMs / 1000)}s`, output: clip(r.output) };
        return r.code === 0 ? { ok: true } : { ok: false, code: 'build-failed', reason: `docker compose build failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
      }))) return stop;
      if ((stop = await step('up', async () => {
        const r = await d.exec('docker', compose('up', '-d', '--wait', '--wait-timeout', String(waitSec)), { cwd: root, timeoutMs: (waitSec + 60) * 1000 });
        if (r.code === 0 && !r.timedOut) return { ok: true };
        return { ok: false, code: 'up-failed', reason: r.timedOut ? `docker compose up did not finish within ${waitSec + 60}s` : `docker compose up --wait failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) + await logsOf('docker', compose('logs', '--no-color', '--tail', '40'), root) };
      }))) return stop;
    } else if (env.type === 'ssh') {
      const target = `${env.user}@${env.host}`;
      const remote = (cmd, ms) => d.exec('ssh', [...sshOptions(env), '--', target, cmd], { cwd: root, timeoutMs: ms });
      const rcompose = (...a) => `docker compose -f ${q(env.file)} ${a.join(' ')}`;
      if ((stop = await step('tools', async () => {
        const s = await d.exec('ssh', ['-V'], { cwd: root, timeoutMs: t.dockerCheckMs });
        if (s.notFound) return { ok: false, code: 'ssh-missing', reason: 'ssh is not installed (or not on PATH) — it is needed for an ssh environment' };
        const r = await d.exec('rsync', ['--version'], { cwd: root, timeoutMs: t.dockerCheckMs });
        if (r.notFound || r.code !== 0) return { ok: false, code: 'rsync-missing', reason: 'rsync is not installed (or not on PATH) — it sends the project to the server' };
        return { ok: true };
      }))) return stop;
      if ((stop = await step('server', async () => {
        const r = await remote(`mkdir -p ${q(env.path)} && docker compose version`, t.sshMs);
        if (r.timedOut) return { ok: false, code: 'ssh-failed', reason: `${target} did not answer within ${t.sshMs / 1000}s` };
        if (r.code === 255 || r.code === null) return { ok: false, code: 'ssh-failed', reason: `could not connect to ${target}: ${lastLines(r.output, 2) || r.error || 'ssh failed'} — it uses your own ssh keys/agent and never asks for a password; if the host is new, run \`ssh ${target}\` once to accept its key`, output: clip(r.output) };
        return r.code === 0 ? { ok: true } : { ok: false, code: 'compose-missing', reason: `${target} has no Docker Compose v2 (\`docker compose version\` failed): ${lastLines(r.output, 2)}`, output: clip(r.output) };
      }))) return stop;
      if ((stop = await step('sync', async () => {
        // Contents of the project → <path>/ on the server. Not --delete: a wrong path must never wipe a server folder.
        // .git, node_modules, .spectoflow, .env and whatever .gitignore lists stay here (a VPS .env lives on the VPS).
        const args = ['-az', '--exclude=.git', '--exclude=node_modules', '--exclude=.spectoflow', '--exclude=.env', '--filter=:- .gitignore', '-e', ['ssh', ...sshOptions(env)].join(' '), './', `${target}:${env.path}/`];
        const r = await d.exec('rsync', args, { cwd: root, timeoutMs: t.syncMs });
        return r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, code: 'sync-failed', reason: r.timedOut ? `rsync timed out after ${Math.round(t.syncMs / 1000)}s` : `rsync to ${target}:${env.path} failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
      }))) return stop;
      if ((stop = await step('up', async () => {
        const r = await remote(`cd ${q(env.path)} && ${rcompose('up', '-d', '--build', '--wait', '--wait-timeout', String(waitSec))}`, (waitSec + 600) * 1000);
        if (r.code === 0 && !r.timedOut) return { ok: true };
        const logs = await remote(`cd ${q(env.path)} && ${rcompose('logs', '--no-color', '--tail', '40')}`, t.sshMs);
        return { ok: false, code: 'up-failed', reason: r.timedOut ? 'docker compose up on the server timed out' : `docker compose up --build --wait on ${target} failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) + (logs.output ? `\n--- logs ---\n${clip(logs.output, 900)}` : '') };
      }))) return stop;
    } else {
      // A hosting platform (D88): its own deploy, started through its API / CLI and followed until it says it finished.
      const waitMs = (env.timeoutSec || t.platformWaitSec) * 1000;
      if ((stop = await platforms.deploy(env, { step, d, t, root, waitMs, processEnv: opts.processEnv, setUrl: (u) => { deployedUrl = u; } }))) return stop;
    }

    // Health, then smoke — the same for every kind. A Vercel deployment without a configured url is checked at the URL the CLI printed.
    const target = deployedUrl && !env.url ? { ...env, url: deployedUrl, health: env.health || '/' } : env;
    if (target.url && !env.url) result.url = target.url;
    const logCmd = platforms.isPlatform(env.type)
      ? async () => '' // the platform keeps the logs; the failure message says where to look
      : env.type === 'compose'
      ? () => logsOf('docker', ['compose', '-f', env.file, 'logs', '--no-color', '--tail', '40'], root)
      : async () => { const r = await d.exec('ssh', [...sshOptions(env), '--', `${env.user}@${env.host}`, `cd ${q(env.path)} && docker compose -f ${q(env.file)} logs --no-color --tail 40`], { cwd: root, timeoutMs: t.sshMs }); return r.output ? `\n--- logs ---\n${clip(r.output, 900)}` : ''; };
    if ((stop = await step('health', async () => {
      if (!target.url) return { ok: true, skipped: true, note: platforms.isPlatform(env.type) ? `no url configured — relied on ${platforms.LABEL[env.type]}'s own verdict (add one: spectoflow env add … --url=… --health=…)` : 'no url configured — relied on `docker compose up --wait` (add one: spectoflow env add … --url=… --health=…)' };
      const h = await waitHealthy(joinUrl(target.url, target.health), d, { timeoutSec: waitSec, httpMs: t.httpMs });
      result.health = { ok: h.ok, url: h.url, status: h.status, attempts: h.attempts, ms: h.ms };
      return h.ok ? { ok: true } : { ok: false, code: 'health-failed', reason: `${h.url} did not become healthy within ${waitSec}s (${h.error ? h.error : `last answer ${h.status}`}, ${h.attempts} attempt(s))${env.type === 'vercel' && (h.status === 401 || h.status === 403) ? ' — a protected Vercel deployment answers anonymous requests with 401: give the environment a public url, or turn the health check off' : ''}`, output: (await logCmd()).trim() };
    }))) return stop;
    let sm = null;
    if ((stop = await step('smoke', async () => {
      sm = await smoke(root, target, d, t);
      result.smoke = sm;
      return sm.ok ? { ok: true, skipped: sm.skipped, note: sm.note } : { ok: false, code: 'smoke-failed', reason: sm.reason, output: ((sm.output || '') + await logCmd()).trim() };
    }))) return stop;
    return end(null);
  } finally { inFlight.delete(key); }
}

// ---- check:health of the workflow ----------------------------------------------------------------------------------
// The environment the last delivery went to (when still configured), else local, else the first one.
function checkedEnv(root, name) {
  if (name) return environments.pick(root, name);
  let last = null;
  try { last = store.readRuntime(root).delivery; } catch { /* no runtime yet */ }
  if (last && last.env && environments.read(root).envs[last.env]) return environments.pick(root, last.env);
  return environments.pick(root);
}

// → { kind: 'health', ok, reason?, retry?, url?, status? }. Independent of the delivery that just ran: it asks the
// application itself. `retry:false` = trying again cannot help (nothing configured), the step blocks at once.
async function checkHealth(root, opts = {}) {
  const d = deps(opts);
  const picked = checkedEnv(root, opts.env);
  if (picked.error) return { kind: 'health', ok: false, retry: false, reason: picked.error };
  const env = picked.env;
  if (!env.url) return { kind: 'health', ok: false, retry: false, reason: `environment "${env.name}" has no url to check — add one: spectoflow env add ${env.name} --url=http://localhost:3000 --health=/health` };
  const h = await waitHealthy(joinUrl(env.url, env.health), d, { timeoutSec: opts.timeoutSec || 20, httpMs: 5000 });
  return h.ok
    ? { kind: 'health', ok: true, env: env.name, url: h.url, status: h.status }
    : { kind: 'health', ok: false, env: env.name, url: h.url, status: h.status, reason: `${h.url} is not healthy (${h.error ? h.error : `answered ${h.status}`}) — deliver again: spectoflow deliver --env=${env.name}` };
}

// What a project can say about delivery right now (no side effects): for the dashboard and the project card.
function status(root) {
  const s = environments.summary(root);
  let last = null;
  try { last = store.readRuntime(root).delivery || null; } catch { /* none */ }
  return { ...s, last, running: [...inFlight].some((k) => k.startsWith(path.resolve(root) + '\n')) };
}

module.exports = { run, checkHealth, status, waitHealthy, findSmokeSpec, summarize, defaultExec, defaultHttp, DEFAULTS };
