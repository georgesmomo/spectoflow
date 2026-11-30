'use strict';
/*
 * Three more delivery targets (D100b): Netlify, Cloudflare Pages, Render — the same shape as Vercel (lib/platforms.js, D88). This file holds
 * what is specific to them; platforms.js keeps the config, trust and entry points and hands each one the helpers it shares (`h`).
 *
 *   netlify           netlify deploy --dir=<folder> --no-build [--site=<name|id>] --json [--prod]
 *                     (cli.netlify.com/commands/deploy: `--dir`, `--no-build`, `--site`, `--json`, `--prod`, `--message`). A draft (preview)
 *                     deploy unless `production`. `--json` prints { site_id, site_name, deploy_id, deploy_url, logs, … } and, with `--prod`,
 *                     `url` too (source: src/commands/deploy/deploy.ts of netlify/cli) — `deploy_url` / `url` is what is health-checked.
 *                     Auth: NETLIFY_AUTH_TOKEN (docs.netlify.com/cli/get-started) or the CLI's own `netlify login`.
 *   cloudflare-pages  wrangler pages deploy <folder> --project-name=<name> --branch=<branch> [--commit-dirty=true --commit-message=…]
 *                     (developers.cloudflare.com/workers/wrangler/commands/pages). Pages decides production vs preview by BRANCH: the
 *                     project's production branch is production, any other branch is a preview — so `branch` defaults to `spectoflow-preview`,
 *                     and a production deployment names its branch (default `main`, which must be the project's production branch).
 *                     wrangler prints "✨ Deployment complete! Take a peek over at <url>" (packages/wrangler/src/pages/deploy.ts).
 *                     Auth: CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (wrangler's system environment variables) or `wrangler login`.
 *                     In a non-interactive run wrangler never creates the project: it says it does not exist (we pass that on).
 *   render            POST <api>/v1/services/<serviceId>/deploys {"clearCache":"do_not_clear|clear"}  → 201 { id, status } (202: no body)
 *                     GET  <api>/v1/services/<serviceId>/deploys/<id>  → status: created · queued · build_in_progress · update_in_progress ·
 *                     pre_deploy_in_progress (waiting) · live · build_failed · update_failed · pre_deploy_failed · canceled · deactivated
 *                     GET  <api>/v1/services/<serviceId>  → serviceDetails.url (the public address when no `url` is configured)
 *                     Authorization: Bearer <RENDER_API_KEY> (api-docs.render.com). Render builds from the connected repository, like Coolify:
 *                     what is pushed gets deployed. Render has no "preview vs production" switch on a service, so `production` does not apply.
 *                     The deploy hook URL is not used: it carries the secret in the address and answers with no deploy id to follow.
 *
 * Netlify and Cloudflare publish a folder: lib/static-build.js installs, builds and finds it. The credential for those two is OPTIONAL:
 * with no token variable the CLI's own login (the Connections tab) is used; Render needs its API key.
 *
 * The CLIs are looked up on PATH, then as the project's own (`npx --no-install`). Nothing is ever downloaded. `exec` / `api` are injected by tests.
 */
const fs = require('fs');
const path = require('path');
const staticBuild = require('./static-build');

const TYPES = ['netlify', 'cloudflare-pages', 'render'];
const CLI_TYPES = ['netlify', 'cloudflare-pages']; // the two that run a CLI and publish a folder; their token is optional
const DEFAULT_TOKEN_ENV = { netlify: 'NETLIFY_AUTH_TOKEN', 'cloudflare-pages': 'CLOUDFLARE_API_TOKEN', render: 'RENDER_API_KEY' };
const LABEL = { netlify: 'Netlify', 'cloudflare-pages': 'Cloudflare Pages', render: 'Render' };
const STORED_KEYS = ['site', 'project', 'accountId', 'branch', 'dir', 'build', 'clearCache', 'serviceId'];

const SITE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const CF_PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,57}$/;
const CF_ACCOUNT_RE = /^[a-f0-9]{32}$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const DIR_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/;
const SERVICE_RE = /^[A-Za-z0-9_-]{4,64}$/;
const RENDER_API = 'https://api.render.com';

const has = (v) => v !== undefined && v !== null && v !== '';
const safeDir = (p) => typeof p === 'string' && DIR_RE.test(p) && !p.endsWith('/') && !p.split('/').some((s) => s === '..' || s === '' || s === '.');
const safeBranch = (p) => typeof p === 'string' && BRANCH_RE.test(p) && !p.includes('..') && !p.endsWith('/') && !p.includes('//');

// The type-specific fields → { fields } | { error }.
function normalizeFields(type, raw, h) {
  const f = {};
  const bool = (k, what) => { if (raw[k] !== undefined) { if (typeof raw[k] !== 'boolean') return `${k} must be true or false${what ? ' (' + what + ')' : ''}`; f[k] = raw[k]; } return null; };
  let e;
  if (type === 'render') {
    if (!SERVICE_RE.test(String(raw.serviceId || ''))) return { error: 'serviceId is required: the id of the Render service to deploy (srv-…, in the service\'s URL on the dashboard)' };
    f.serviceId = raw.serviceId;
    if (has(raw.api)) { const a = h.apiAddress(raw.api); if (!a) return { error: 'api must be https://… (http only for localhost), no credentials in it — leave it out for Render itself' }; f.api = a; } else f.api = RENDER_API;
    if ((e = bool('clearCache', 'rebuild without the build cache'))) return { error: e };
    return { fields: f };
  }
  if ((e = bool('production'))) return { error: e };
  if ((e = bool('build', 'false = the folder is already built, do not run the project\'s build'))) return { error: e };
  if (has(raw.dir)) { if (!safeDir(raw.dir)) return { error: 'dir must be a relative folder inside the project, e.g. dist (the built site; spectoflow never uploads the project root)' }; f.dir = raw.dir; }
  if (type === 'netlify') {
    if (has(raw.site)) { if (!SITE_RE.test(String(raw.site))) return { error: 'site is the Netlify site name or its Project ID (not starting with "-")' }; f.site = raw.site; }
  } else { // cloudflare-pages
    if (!CF_PROJECT_RE.test(String(raw.project || ''))) return { error: 'project is required: the Cloudflare Pages project name (lowercase letters, digits and -). Create it once with `wrangler pages project create <name>`' };
    f.project = raw.project;
    if (has(raw.accountId)) { if (!CF_ACCOUNT_RE.test(String(raw.accountId))) return { error: 'accountId is the 32-character hexadecimal Cloudflare account id' }; f.accountId = raw.accountId; }
    if (has(raw.branch)) { if (!safeBranch(raw.branch)) return { error: 'branch is not a valid branch name' }; f.branch = raw.branch; }
  }
  return { fields: f };
}

// Part of the trust fingerprint (platforms.fingerprint): what these environments send a credential to / deploy as.
const fingerprintParts = (env) => [env.site || null, env.project || null, env.accountId || null, env.branch || null, env.dir || null, env.build === false, env.serviceId || null, !!env.clearCache];

function describe(env) {
  if (env.type === 'netlify') return `netlify ${env.production ? 'production' : 'preview'} · ${env.site || 'linked folder'}`;
  if (env.type === 'cloudflare-pages') return `cloudflare-pages ${env.production ? 'production' : 'preview'} · ${env.project}`;
  return `render ${new URL(env.api).host} · ${env.serviceId}`;
}
function untrustTarget(env) {
  if (env.type === 'render') return `send the token in $${env.tokenEnv} to ${env.api} to deploy ${env.serviceId}`;
  const where = env.type === 'netlify' ? (env.site ? `site ${env.site}` : 'the linked Netlify site') : `Pages project ${env.project}`;
  return `deploy ${env.production ? 'to PRODUCTION' : 'a preview'} of this folder to ${where} with the token in $${env.tokenEnv} (or the CLI's own login)`;
}

// ---- helpers ------------------------------------------------------------------------------------------------------------

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const AUTH_RE = /not (logged|signed) in|not authenticated|unauthori[sz]ed|authentication (error|failed)|invalid (access )?token|bad credentials|NETLIFY_AUTH_TOKEN|CLOUDFLARE_API_TOKEN|non-interactive environment|`?(wrangler|netlify) login`?/i;

// The CLI: on PATH, else the project's own through `npx --no-install` → { cmd, pre } | null.
async function resolveCli(d, root, bin, timeoutMs) {
  const v = await d.exec(bin, ['--version'], { cwd: root, timeoutMs });
  if (!v.notFound && v.code === 0) return { cmd: bin, pre: [] };
  const n = await d.exec('npx', ['--no-install', bin, '--version'], { cwd: root, timeoutMs });
  if (!n.notFound && n.code === 0) return { cmd: 'npx', pre: ['--no-install', bin] };
  return null;
}

// A JSON object printed among other lines: the whole text, or the last '{' that starts a parsable tail.
function parseJsonObject(text) {
  const s = String(text || '').replace(ANSI, '').trim();
  try { const j = JSON.parse(s); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch { /* mixed with other output */ }
  for (let i = s.indexOf('{'); i !== -1; i = s.indexOf('{', i + 1)) {
    try { const j = JSON.parse(s.slice(i)); if (j && typeof j === 'object' && !Array.isArray(j)) return j; } catch { /* try the next brace */ }
  }
  return null;
}
const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u) ? u : null);

// A CLI that ended badly → the result a step returns.
function cliFailure(label, r, h, what) {
  const text = String(r.output || '').replace(ANSI, '');
  if (r.timedOut) return { ok: false, code: 'deploy-timeout', reason: `${what} timed out — it may still finish on ${label}; check there, then deliver again`, output: h.clip(text) };
  if (AUTH_RE.test(text)) return { ok: false, code: 'platform-auth', reason: `${label} did not accept the login (${h.lastLines(text, 2)}) — sign in with the CLI (Connections tab) or export the token variable`, output: h.clip(text) };
  return { ok: false, code: 'deploy-failed', reason: `${what} failed (exit ${r.code}): ${h.lastLines(text)}`, output: h.clip(text) };
}

// The environment the CLI process gets: the optional token, plus what the environment names.
function cliEnv(env, ctx) {
  const e = { CI: '1' };
  if (ctx.tokenValue) e[env.tokenEnv] = ctx.tokenValue;
  if (env.type === 'cloudflare-pages' && env.accountId) e.CLOUDFLARE_ACCOUNT_ID = env.accountId;
  return e;
}

// ---- netlify / cloudflare-pages -------------------------------------------------------------------------------------------

async function runNetlify(env, ctx, h) {
  const { step, d, root } = ctx;
  let cli, stop;
  if ((stop = await step('netlify-cli', async () => {
    cli = await resolveCli(d, root, 'netlify', h.t30(ctx));
    return cli ? { ok: true } : { ok: false, code: 'netlify-missing', reason: 'the Netlify CLI is not installed (or not on PATH) — npm i -g netlify-cli' };
  }))) return stop;
  if ((stop = await step('site', async () => (env.site || fs.existsSync(path.join(root, '.netlify', 'state.json'))
    ? { ok: true, note: env.site || 'linked folder' }
    : { ok: false, code: 'not-linked', reason: `no Netlify site to deploy to: give its name or Project ID (spectoflow env add ${env.name} --type=netlify --site=<name-or-id>) or link this folder once with \`netlify link\`` })))) return stop;
  const prep = await staticBuild.prepare(env, ctx);
  if (prep.stop) return prep.stop;
  return step('deploy', async () => {
    const args = [...cli.pre, 'deploy', `--dir=${prep.dir}`, '--no-build', ...(env.site ? [`--site=${env.site}`] : []), '--json', '--message=spectoflow-deliver', ...(env.production ? ['--prod'] : [])];
    const r = await d.exec(cli.cmd, args, { cwd: root, timeoutMs: ctx.waitMs, env: cliEnv(env, ctx) });
    if (r.code !== 0 || r.timedOut) return cliFailure('Netlify', r, h, 'netlify deploy');
    const j = parseJsonObject(r.stdout !== undefined ? r.stdout : r.output);
    const url = j ? httpsOnly(env.production ? (j.url || j.deploy_url) : (j.deploy_url || j.url)) : null;
    if (url) ctx.setUrl(url);
    return { ok: true, note: url || 'no deployment URL was printed' };
  });
}

// "✨ Deployment complete! Take a peek over at <url>" — the unique deployment address; else the last *.pages.dev address printed.
function pagesUrl(text) {
  const s = String(text || '').replace(ANSI, '');
  const m = /Take a peek over at\s+(https:\/\/[^\s]+)/.exec(s);
  if (m) return m[1];
  const all = s.match(/https:\/\/[a-z0-9.-]+\.pages\.dev[^\s]*/gi);
  return all ? all[all.length - 1] : null;
}

async function runCloudflare(env, ctx, h) {
  const { step, d, root } = ctx;
  let cli, stop;
  if ((stop = await step('wrangler-cli', async () => {
    cli = await resolveCli(d, root, 'wrangler', h.t30(ctx));
    return cli ? { ok: true } : { ok: false, code: 'wrangler-missing', reason: 'wrangler (the Cloudflare CLI) is not installed (or not on PATH) — npm i -g wrangler' };
  }))) return stop;
  const prep = await staticBuild.prepare(env, ctx);
  if (prep.stop) return prep.stop;
  const branch = env.branch || (env.production ? 'main' : 'spectoflow-preview');
  return step('deploy', async () => {
    const args = [...cli.pre, 'pages', 'deploy', prep.dir, `--project-name=${env.project}`, `--branch=${branch}`, '--commit-dirty=true', '--commit-message=spectoflow-deliver'];
    const r = await d.exec(cli.cmd, args, { cwd: root, timeoutMs: ctx.waitMs, env: cliEnv(env, ctx) });
    if (r.code !== 0 || r.timedOut) {
      const text = String(r.output || '');
      if (/project .* does not exist/i.test(text)) return { ok: false, code: 'platform-not-found', reason: `the Pages project "${env.project}" does not exist on this account — create it once: wrangler pages project create ${env.project}`, output: h.clip(text) };
      return cliFailure('Cloudflare', r, h, 'wrangler pages deploy');
    }
    const url = httpsOnly(pagesUrl(r.stdout !== undefined ? r.stdout : r.output));
    if (url) ctx.setUrl(url);
    return { ok: true, note: `${branch} → ${url || 'no deployment URL was printed'}` };
  });
}

// ---- render ----------------------------------------------------------------------------------------------------------------

const RENDER_WAITING = new Set(['created', 'queued', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress']);
const RENDER_FAILED = { build_failed: 'its build failed', update_failed: 'it could not start the new version', pre_deploy_failed: 'its pre-deploy command failed', canceled: 'it was cancelled', deactivated: 'it was replaced by a newer deploy before it went live' };

async function runRender(env, ctx, h) {
  const { step, d } = ctx;
  const base = `${env.api}/v1/services/${encodeURIComponent(env.serviceId)}`;
  const headers = { authorization: `Bearer ${ctx.tokenValue}` };
  const deploysOf = (r) => (Array.isArray(r.json) ? r.json : []).map((x) => (x && x.deploy) || x).filter((x) => x && x.id);
  const known = new Set();
  let depId = null, stop;
  if ((stop = await step('trigger', async () => {
    // What is there already, so a deploy can still be found when Render answers 202 with no body.
    const before = await d.api(`${base}/deploys?limit=20`, { headers });
    const bad0 = h.refusal('Render', before, 'the deploy list'); if (bad0) return bad0;
    for (const x of deploysOf(before)) known.add(x.id);
    const r = await d.api(`${base}/deploys`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ clearCache: env.clearCache ? 'clear' : 'do_not_clear' }) });
    const bad = h.refusal('Render', r, 'the deploy request'); if (bad) return bad;
    if (r.json && typeof r.json.id === 'string') depId = r.json.id;
    return { ok: true, note: depId || 'queued' };
  }))) return stop;
  return step('deploying', async () => {
    const out = await h.poll(d, ctx.waitMs, async () => {
      if (!depId) { // a 202: the new deploy is the newest one that was not there before
        const l = await d.api(`${base}/deploys?limit=20`, { headers });
        if (l.error || l.status >= 500) return { wait: true, why: l.error || `HTTP ${l.status}` };
        const bad = h.refusal('Render', l, 'the deploy list'); if (bad) return { done: true, ...bad };
        const fresh = deploysOf(l).filter((x) => !known.has(x.id)).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        if (!fresh.length) return { wait: true, why: 'no new deploy yet' };
        depId = fresh[0].id;
      }
      const r = await d.api(`${base}/deploys/${encodeURIComponent(depId)}`, { headers });
      if (r.error || r.status >= 500) return { wait: true, why: r.error || `HTTP ${r.status}` };
      const bad = h.refusal('Render', r, 'the deploy status'); if (bad) return { done: true, ...bad };
      const st = r.json && r.json.status;
      if (st === 'live') return { done: true, ok: true };
      if (RENDER_FAILED[st]) return { done: true, ok: false, code: 'deploy-failed', reason: `Render says the deploy did not go live: ${RENDER_FAILED[st]} (${st}) — read its logs on the Render dashboard` };
      return { wait: true, why: st || 'unknown' };
    });
    if (out.timedOut) return { ok: false, code: 'deploy-timeout', reason: `Render was still deploying after ${Math.round(ctx.waitMs / 1000)}s (${out.last && out.last.why}) — it may still go live; check Render, then deliver again` };
    if (!out.ok) return { ok: false, code: out.code, reason: out.reason };
    let note;
    if (!env.url) { // the service's own address, for the health check
      const s = await d.api(base, { headers });
      const u = s && s.json && s.json.serviceDetails && s.json.serviceDetails.url;
      const url = httpsOnly(u) || (typeof u === 'string' && /^[A-Za-z0-9.-]+$/.test(u) ? 'https://' + u : null);
      if (url) { ctx.setUrl(url); note = url; }
    }
    return { ok: true, note };
  });
}

async function deploy(env, ctx, h) {
  if (env.type === 'netlify') return runNetlify(env, ctx, h);
  if (env.type === 'cloudflare-pages') return runCloudflare(env, ctx, h);
  return runRender(env, ctx, h);
}

module.exports = { TYPES, CLI_TYPES, DEFAULT_TOKEN_ENV, LABEL, STORED_KEYS, normalizeFields, fingerprintParts, describe, untrustTarget, deploy, parseJsonObject, pagesUrl, resolveCli };
