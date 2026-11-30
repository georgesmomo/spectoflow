'use strict';
/*
 * Delivery to a hosting platform (D88): Coolify, Dokploy, Vercel — and, since D100b, Netlify, Cloudflare Pages and Render (their own
 * commands and sources are in lib/platforms-extra.js; the config, trust and credentials below apply to all six). The environment types sit next to `compose` and `ssh` in
 * `config.json → environments` (lib/environments.js); the delivery steps then end the same way — health check, smoke test — but
 * what runs before is the platform's own deploy, started through its documented API (or its CLI for Vercel) and followed until the
 * platform says it finished. Nothing else is asked of the platform: spectoflow does not create projects, domains or variables.
 *
 *   coolify  POST <api>/api/v1/deploy?uuid=<resource>[&force=true]            → { deployments: [{ deployment_uuid }] }
 *            GET  <api>/api/v1/deployments/<deployment_uuid>                  → status: queued · in_progress · finished · failed · cancelled-by-user
 *            Authorization: Bearer <token>; the token needs the `deploy` and `read` abilities. (Coolify docs, API reference; verified
 *            against the OpenAPI document and routes/api.php of coollabsio/coolify — GET /deploy answers "use POST".)
 *   dokploy  POST <api>/api/application.deploy {applicationId} | /api/compose.deploy {composeId}   (the answer carries no deployment id)
 *            GET  <api>/api/deployment.all?applicationId=… | /api/deployment.allByCompose?composeId=…  → newest first, each with
 *            deploymentId, status (running · done · error · cancelled), createdAt, errorMessage. A deployment that was not in the
 *            list before the trigger is followed until it leaves `running`. Header `x-api-key: <key>` (Settings → API keys).
 *   vercel   vercel pull --yes --environment=<production|preview> · vercel build [--prod] · vercel deploy --prebuilt [--prod]
 *            the CLI waits for the deployment and exits non-zero when it fails; stdout is the deployment URL. The token goes to the CLI
 *            in VERCEL_TOKEN (the documented way that keeps it out of the process list), with VERCEL_ORG_ID / VERCEL_PROJECT_ID.
 *
 * The credential is never in config.json: the environment names the VARIABLE (`tokenEnv`) and the process that runs spectoflow
 * has it. config.json is committed and a clone or a teammate can edit it, so a platform environment that sends a token somewhere
 * must be allowed once on THIS machine (`spectoflow env trust <name>`; `env add` does it): the fingerprint binds the type, the
 * API address, the variable name and the resource ids — change any and it asks again. Same idea as lib/runner-trust.js.
 *
 * Honest about what is checked: the platform's own verdict (finished / done / the CLI's exit code), then the health URL when one
 * is known (the environment's `url`, or for Vercel the deployment URL the CLI printed). A Vercel preview behind Deployment
 * Protection answers 401 to an anonymous request: give the environment a public `url`, or `smoke: none` and no `url`.
 *
 * `api` (HTTP) and `exec` (the CLI) are injectable: the tests run all of this against a fake platform.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const globalConfig = require('./global-config');

const extra = require('./platforms-extra');

const TYPES = ['coolify', 'dokploy', 'vercel', ...extra.TYPES];
const DEFAULT_TOKEN_ENV = { coolify: 'COOLIFY_TOKEN', dokploy: 'DOKPLOY_API_KEY', vercel: 'VERCEL_TOKEN', ...extra.DEFAULT_TOKEN_ENV };
const LABEL = { coolify: 'Coolify', dokploy: 'Dokploy', vercel: 'Vercel', ...extra.LABEL };
const TOKEN_ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const SCOPE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isPlatform = (type) => TYPES.includes(type);

const clip = (s, n = 1500) => { const t = String(s || '').trim(); return t.length > n ? '…' + t.slice(-n) : t; };
const lastLines = (s, n = 6) => String(s || '').trim().split('\n').slice(-n).join(' | ').slice(0, 500);

// ---- config ---------------------------------------------------------------------------------------------------------

// The platform's address: https, or http on this machine only (the token travels in the clear otherwise). → origin(+path) or null.
function apiAddress(v) {
  let u; try { u = new URL(String(v)); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  return u.origin + (u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, ''));
}

// The platform-specific fields of one environment → { fields } | { error }. (The common ones — url, health, smoke, timeoutSec — are read by environments.normalize.)
function normalizeFields(type, raw) {
  const f = { tokenEnv: DEFAULT_TOKEN_ENV[type] };
  if (raw.tokenEnv !== undefined && raw.tokenEnv !== null && raw.tokenEnv !== '') {
    if (typeof raw.tokenEnv !== 'string' || !TOKEN_ENV_RE.test(raw.tokenEnv)) return { error: 'tokenEnv is the NAME of the environment variable that holds the token, e.g. ' + DEFAULT_TOKEN_ENV[type] + ' (never the token itself)' };
    f.tokenEnv = raw.tokenEnv;
  }
  if (extra.TYPES.includes(type)) {
    const x = extra.normalizeFields(type, raw, helpers);
    return x.error ? x : { fields: { ...f, ...x.fields } };
  }
  if (type === 'coolify' || type === 'dokploy') {
    const api = apiAddress(raw.api);
    if (!api) return { error: `api must be the address of your ${LABEL[type]} instance: https://… (http only for localhost), no credentials in it` };
    f.api = api;
  }
  if (type === 'coolify') {
    if (!ID_RE.test(String(raw.uuid || ''))) return { error: 'uuid is required: the UUID of the application / service to deploy (Coolify → the resource → its URL or Webhooks tab)' };
    f.uuid = raw.uuid;
    if (raw.force !== undefined) { if (typeof raw.force !== 'boolean') return { error: 'force must be true or false (rebuild without the cache)' }; f.force = raw.force; }
  } else if (type === 'dokploy') {
    const hasApp = raw.applicationId !== undefined && raw.applicationId !== null && raw.applicationId !== '';
    const hasCompose = raw.composeId !== undefined && raw.composeId !== null && raw.composeId !== '';
    if (hasApp === hasCompose) return { error: 'give exactly one of applicationId or composeId (Dokploy → the application / compose → its id)' };
    if (hasApp) { if (!ID_RE.test(String(raw.applicationId))) return { error: 'applicationId is not a valid id' }; f.applicationId = raw.applicationId; }
    else { if (!ID_RE.test(String(raw.composeId))) return { error: 'composeId is not a valid id' }; f.composeId = raw.composeId; }
  } else { // vercel
    if (raw.production !== undefined) { if (typeof raw.production !== 'boolean') return { error: 'production must be true or false' }; f.production = raw.production; }
    const org = raw.orgId !== undefined && raw.orgId !== null && raw.orgId !== '', proj = raw.projectId !== undefined && raw.projectId !== null && raw.projectId !== '';
    if (org !== proj) return { error: 'orgId and projectId go together (Vercel needs both to skip `vercel link`), or give neither and link the folder once with `vercel link`' };
    if (org) {
      if (!SCOPE_ID_RE.test(String(raw.orgId)) || !SCOPE_ID_RE.test(String(raw.projectId))) return { error: 'orgId / projectId are not valid ids (team_… / prj_…)' };
      f.orgId = raw.orgId; f.projectId = raw.projectId;
    }
  }
  return { fields: f };
}
// The keys config.json keeps for a platform environment (environments.add).
const STORED_KEYS = ['api', 'uuid', 'force', 'applicationId', 'composeId', 'production', 'orgId', 'projectId', 'tokenEnv', ...extra.STORED_KEYS];

// A short description for lists: where this environment deploys.
function describe(env) {
  if (extra.TYPES.includes(env.type)) return extra.describe(env);
  if (env.type === 'coolify') return `coolify ${new URL(env.api).host} · ${env.uuid}`;
  if (env.type === 'dokploy') return `dokploy ${new URL(env.api).host} · ${env.composeId ? 'compose ' + env.composeId : env.applicationId}`;
  return `vercel ${env.production ? 'production' : 'preview'}${env.projectId ? ' · ' + env.projectId : ''}`;
}

// ---- trust (once per machine, bound to what the token is sent to) -----------------------------------------------------

const storePath = () => path.join(globalConfig.homeDir(), 'trusted-platforms.json');
function readStore() { try { return JSON.parse(fs.readFileSync(storePath(), 'utf8')) || {}; } catch { return {}; } }
const projectKey = (root) => { try { return fs.realpathSync(root); } catch { return path.resolve(root); } };
// The fields of the first three types hash exactly as before D100b (an already-allowed environment stays allowed); the newer types add theirs.
const fingerprint = (env) => crypto.createHash('sha256').update(JSON.stringify([env.type, env.api || null, env.tokenEnv, env.uuid || null, env.applicationId || null, env.composeId || null, env.orgId || null, env.projectId || null, !!env.production, !!env.force, ...(extra.TYPES.includes(env.type) ? extra.fingerprintParts(env) : [])])).digest('hex').slice(0, 32);
function isTrusted(root, env) { const t = readStore()[projectKey(root)]; return !!(t && t[env.name] === fingerprint(env)); }
function trust(root, env) {
  const store = readStore(), key = projectKey(root);
  store[key] = { ...(store[key] || {}), [env.name]: fingerprint(env) };
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
}
function untrustMessage(env) {
  const what = extra.TYPES.includes(env.type) ? extra.untrustTarget(env) : env.type === 'vercel' ? `deploy with the token in $${env.tokenEnv}${env.projectId ? ` to project ${env.projectId}` : ''}` : `send the token in $${env.tokenEnv} to ${env.api}`;
  return `the "${env.name}" environment would ${what}, and this machine has not allowed that yet (config.json can be edited by a clone or a teammate) — if you recognise it, run: spectoflow env trust ${env.name}`;
}

// ---- real HTTP (replaced in tests) ----------------------------------------------------------------------------------

// → { status, json, text } | { error }. Redirects are not followed (an Authorization header must not travel on).
async function defaultApi(url, { method = 'GET', headers = {}, body, timeoutMs = 15000 } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers: { 'user-agent': 'spectoflow-deliver', accept: 'application/json', ...headers }, body, redirect: 'manual', signal: ac.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text: text.slice(0, 4000) };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timed out' : String((e.cause && (e.cause.code || e.cause.message)) || e.message) };
  } finally { clearTimeout(timer); }
}

// ---- helpers --------------------------------------------------------------------------------------------------------

const messageOf = (r) => {
  const j = r && r.json;
  const m = j && (typeof j.message === 'string' ? j.message : typeof j.error === 'string' ? j.error : j.error && typeof j.error.message === 'string' ? j.error.message : '');
  return String(m || (r && r.text ? lastLines(r.text, 2) : '')).slice(0, 300);
};
// An answer that is not a success → { ok:false, code, reason }; null when the status is fine (2xx).
function refusal(label, r, what) {
  if (r.error) return { ok: false, code: 'platform-unreachable', reason: `${label} did not answer (${r.error}) — check the address and that this machine can reach it` };
  if (r.status >= 200 && r.status < 300) return null;
  if (r.status >= 300 && r.status < 400) return { ok: false, code: 'platform-failed', reason: `${label} answered ${r.status} (a redirect) to ${what} — set \`api\` to the final address` };
  if (r.status === 401 || r.status === 403) return { ok: false, code: 'platform-auth', reason: `${label} refused the token (${r.status})${messageOf(r) ? ': ' + messageOf(r) : ''} — check the token and its permissions` };
  if (r.status === 404) return { ok: false, code: 'platform-not-found', reason: `${label} does not know that resource (404)${messageOf(r) ? ': ' + messageOf(r) : ''} — check the id in the environment` };
  return { ok: false, code: 'platform-failed', reason: `${label} answered ${r.status} to ${what}${messageOf(r) ? ': ' + messageOf(r) : ''}` };
}

// Poll `fn()` (→ { done, ok?, ... } or { wait }) with a growing pause until it settles or the window ends.
async function poll(d, windowMs, fn) {
  const start = d.now();
  let delay = 1500, last = null;
  for (;;) {
    last = await fn();
    if (last && !last.wait) return last;
    if (d.now() - start + delay > windowMs) return { timedOut: true, last };
    await d.sleep(delay);
    delay = Math.min(Math.round(delay * 1.5), 8000);
  }
}

// The log tail Coolify keeps on a deployment (`logs` is a JSON string of entries) → a few lines, or ''.
function coolifyLogTail(dep) {
  try {
    const entries = typeof dep.logs === 'string' ? JSON.parse(dep.logs) : dep.logs;
    if (!Array.isArray(entries)) return '';
    return entries.filter((e) => e && !e.hidden && e.output).slice(-8).map((e) => String(e.output).trim()).join('\n');
  } catch { return ''; }
}

// ---- the three deliveries -------------------------------------------------------------------------------------------
// Each runs inside deliver.run's `step()` and returns the `stop` (a finished, failed result) or null when the platform deployed.
// ctx: { step, d, t, root, tokenValue, waitMs, setUrl }

async function runCoolify(env, ctx) {
  const { step, d } = ctx;
  const base = `${env.api}/api/v1`;
  const headers = { authorization: `Bearer ${ctx.tokenValue}` };
  let depUuid = null, stop;
  if ((stop = await step('trigger', async () => {
    const r = await d.api(`${base}/deploy?uuid=${encodeURIComponent(env.uuid)}${env.force ? '&force=true' : ''}`, { method: 'POST', headers });
    const bad = refusal('Coolify', r, 'the deploy request'); if (bad) return bad;
    const first = r.json && Array.isArray(r.json.deployments) ? r.json.deployments[0] : null;
    if (!first || !first.deployment_uuid) return { ok: false, code: 'platform-failed', reason: `Coolify accepted the request but started no deployment${first && first.message ? ': ' + first.message : ''}` };
    depUuid = first.deployment_uuid;
    return { ok: true, note: first.message || undefined };
  }))) return stop;
  return step('deploying', async () => {
    const out = await poll(d, ctx.waitMs, async () => {
      const r = await d.api(`${base}/deployments/${encodeURIComponent(depUuid)}`, { headers });
      if (r.error || (r.status >= 500)) return { wait: true, why: r.error || `HTTP ${r.status}` }; // a hiccup while the platform restarts: keep waiting
      const bad = refusal('Coolify', r, 'the deployment status'); if (bad) return { done: true, ...bad };
      const st = r.json && r.json.status;
      if (st === 'finished') return { done: true, ok: true };
      if (st === 'failed' || st === 'cancelled-by-user') return { done: true, ok: false, code: 'deploy-failed', reason: `Coolify says the deployment ${st === 'failed' ? 'failed' : 'was cancelled'}`, output: coolifyLogTail(r.json) };
      return { wait: true, why: st || 'unknown' };
    });
    if (out.timedOut) return { ok: false, code: 'deploy-timeout', reason: `Coolify was still deploying after ${Math.round(ctx.waitMs / 1000)}s (last status: ${out.last && out.last.why}) — it may still finish; check Coolify, then deliver again` };
    return out.ok ? { ok: true } : { ok: false, code: out.code, reason: out.reason, output: out.output };
  });
}

async function runDokploy(env, ctx) {
  const { step, d } = ctx;
  const headers = { 'x-api-key': ctx.tokenValue };
  const compose = !!env.composeId;
  const listUrl = compose ? `${env.api}/api/deployment.allByCompose?composeId=${encodeURIComponent(env.composeId)}` : `${env.api}/api/deployment.all?applicationId=${encodeURIComponent(env.applicationId)}`;
  const known = new Set();
  let stop;
  if ((stop = await step('trigger', async () => {
    // What is there already, so the new deployment can be told from the old ones (the deploy call does not return its id).
    const before = await d.api(listUrl, { headers });
    const bad0 = refusal('Dokploy', before, 'the deployment list'); if (bad0) return bad0;
    for (const x of Array.isArray(before.json) ? before.json : []) if (x && x.deploymentId) known.add(x.deploymentId);
    const r = await d.api(`${env.api}/api/${compose ? 'compose' : 'application'}.deploy`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(compose ? { composeId: env.composeId } : { applicationId: env.applicationId }) });
    return refusal('Dokploy', r, 'the deploy request') || { ok: true };
  }))) return stop;
  return step('deploying', async () => {
    let followed = null;
    const out = await poll(d, ctx.waitMs, async () => {
      const r = await d.api(listUrl, { headers });
      if (r.error || r.status >= 500) return { wait: true, why: r.error || `HTTP ${r.status}` };
      const bad = refusal('Dokploy', r, 'the deployment list'); if (bad) return { done: true, ...bad };
      const list = (Array.isArray(r.json) ? r.json : []).filter((x) => x && x.deploymentId);
      const fresh = list.filter((x) => !known.has(x.deploymentId));
      if (!followed && fresh.length) followed = fresh.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0].deploymentId;
      const mine = followed && list.find((x) => x.deploymentId === followed);
      if (!mine) return { wait: true, why: 'no new deployment yet' };
      if (mine.status === 'done') return { done: true, ok: true };
      if (mine.status === 'error' || mine.status === 'cancelled') return { done: true, ok: false, code: 'deploy-failed', reason: `Dokploy says the deployment ${mine.status === 'error' ? 'failed' : 'was cancelled'}${mine.errorMessage ? ': ' + String(mine.errorMessage).slice(0, 300) : ''}` };
      return { wait: true, why: mine.status || 'running' };
    });
    if (out.timedOut) return { ok: false, code: 'deploy-timeout', reason: `Dokploy ${out.last && out.last.why === 'no new deployment yet' ? 'started no new deployment' : 'was still deploying'} after ${Math.round(ctx.waitMs / 1000)}s (${out.last && out.last.why}) — check Dokploy, then deliver again` };
    return out.ok ? { ok: true } : { ok: false, code: out.code, reason: out.reason };
  });
}

// The deployment URL the Vercel CLI printed: stdout is the URL alone (docs), but stderr is mixed in by some executors, so the LAST
// line that is just an https URL wins.
function deploymentUrl(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) if (/^https:\/\/[^\s]+$/.test(lines[i])) return lines[i];
  return null;
}

async function runVercel(env, ctx) {
  const { step, d, root } = ctx;
  const run = (args, timeoutMs) => d.exec('vercel', args, { cwd: root, timeoutMs, env: { VERCEL_TOKEN: ctx.tokenValue, ...(env.orgId ? { VERCEL_ORG_ID: env.orgId, VERCEL_PROJECT_ID: env.projectId } : {}), CI: '1' } });
  let stop;
  if ((stop = await step('vercel-cli', async () => {
    const v = await d.exec('vercel', ['--version'], { cwd: root, timeoutMs: t30(ctx) });
    return v.notFound || v.code !== 0 ? { ok: false, code: 'vercel-missing', reason: 'the Vercel CLI is not installed (or not on PATH) — npm i -g vercel', output: clip(v.output) } : { ok: true };
  }))) return stop;
  if ((stop = await step('pull', async () => {
    const r = await run(['pull', '--yes', `--environment=${env.production ? 'production' : 'preview'}`], ctx.t.buildMs);
    return r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, code: 'pull-failed', reason: r.timedOut ? 'vercel pull timed out' : `vercel pull failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
  }))) return stop;
  if ((stop = await step('build', async () => {
    const r = await run(['build', ...(env.production ? ['--prod'] : [])], ctx.t.buildMs);
    return r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, code: 'build-failed', reason: r.timedOut ? 'vercel build timed out' : `vercel build failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
  }))) return stop;
  return step('deploy', async () => {
    const r = await run(['deploy', '--prebuilt', ...(env.production ? ['--prod'] : [])], ctx.waitMs);
    if (r.code !== 0 || r.timedOut) return { ok: false, code: 'deploy-failed', reason: r.timedOut ? 'vercel deploy timed out' : `vercel deploy failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
    const url = deploymentUrl(r.stdout !== undefined ? r.stdout : r.output);
    if (url) ctx.setUrl(url);
    return { ok: true, note: url || 'no deployment URL was printed' };
  });
}
const t30 = (ctx) => ctx.t.dockerCheckMs;

// What platforms-extra.js shares with this file (it cannot require it back: a cycle).
const helpers = { refusal, poll, clip, lastLines, apiAddress, t30: (ctx) => ctx.t.dockerCheckMs };

// ---- entry ------------------------------------------------------------------------------------------------------------

// Before anything is sent: the environment is trusted on this machine and its token is in the environment.
// → { ok:true, token } | { ok:false, code, reason }
function credentials(root, env, processEnv = process.env) {
  if (!isTrusted(root, env)) return { ok: false, code: 'untrusted-platform', reason: untrustMessage(env) };
  const token = processEnv[env.tokenEnv];
  // Netlify and Cloudflare Pages have a login of their own (the Connections tab): no variable = use it, and say so if it is not enough.
  if (extra.CLI_TYPES.includes(env.type) && (!token || !String(token).trim())) return { ok: true, token: null };
  if (!token || !String(token).trim()) return { ok: false, code: 'platform-auth', reason: `$${env.tokenEnv} is not set — create an API token in ${LABEL[env.type]} and export it in the environment of the process that runs spectoflow (for the dashboard: the terminal that started it). It is never written to config.json.` };
  return { ok: true, token: String(token).trim() };
}

// ctx: { step, d, t, root, waitMs, setUrl, processEnv } → the `stop` of deliver.run, or null once the platform deployed.
async function deploy(env, ctx) {
  let stop;
  let tokenValue = null;
  if ((stop = await ctx.step('credentials', async () => {
    const c = credentials(ctx.root, env, ctx.processEnv);
    if (c.ok) tokenValue = c.token;
    return c;
  }))) return stop;
  const c2 = { ...ctx, tokenValue };
  if (env.type === 'coolify') return runCoolify(env, c2);
  if (env.type === 'dokploy') return runDokploy(env, c2);
  if (extra.TYPES.includes(env.type)) return extra.deploy(env, c2, helpers);
  return runVercel(env, c2);
}

module.exports = { TYPES, DEFAULT_TOKEN_ENV, LABEL, STORED_KEYS, isPlatform, normalizeFields, apiAddress, describe, isTrusted, trust, fingerprint, untrustMessage, credentials, deploy, defaultApi, deploymentUrl, storePath };
