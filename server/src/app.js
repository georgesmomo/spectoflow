'use strict';
/*
 * The Fastify application shell: static front-end + access control + health check. Relay routes
 * (Task 11) and the connector route (Task 10) register into this same instance.
 */
const fs = require('fs').promises;
const path = require('path');
const fastifyStatic = require('@fastify/static');
const Fastify = require('fastify');
const { registerAuth } = require('./auth');
const { registerSecurity } = require('./security');
const { registerConnector, createRegistry } = require('./connector');
const { injectDesign } = require('../../lib/dashboard/inject-design');
const { createVault } = require('./vault');
const { createAudit, scrubString, SECRET_KEY_RE } = require('./audit');
const { createRepos } = require('./repos');

// Request bodies are small JSON documents (credentials, role edits, op arguments). 1 MB is plenty;
// the one large payload, a project snapshot, travels over the machine's WebSocket (its own limit).
const BODY_LIMIT = 1024 * 1024;

// A value headed for a log line, with anything that looks like a credential masked (audit.js's scrubber: `sk-…`, `spf_…`,
// bearer headers, GitHub/Google keys) and every secret-named key replaced. Errors are cleaned in place.
function scrubForLog(v, depth = 0) {
  if (typeof v === 'string') return scrubString(v);
  if (v instanceof Error) { try { v.message = scrubString(v.message); if (v.stack) v.stack = scrubString(v.stack); } catch (_) { /* frozen */ } return v; }
  if (!v || typeof v !== 'object' || depth > 4) return v;
  if (Array.isArray(v)) return v.map((x) => scrubForLog(x, depth + 1));
  if (Object.getPrototypeOf(v) !== Object.prototype) return v; // a request, a socket…: left to pino's own serializers
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : scrubForLog(x, depth + 1);
  return out;
}

// Structured logs must never carry credentials: headers are redacted, tokens that live in URLs
// (password-reset and invitation links, `spf_…`) are masked in the logged request line, and every
// log call's arguments are scrubbed of anything that looks like a key or token (agent API keys, D85).
function loggerOptions(opt) {
  const base = typeof opt === 'object' ? opt : {};
  return {
    level: process.env.LOG_LEVEL || 'info',
    ...base,
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'headers.authorization', 'headers.cookie'], censor: '[redacted]' },
    serializers: {
      req: (req) => ({ method: req.method, url: scrubString(String(req.url || '')).replace(/([?&](?:code|state|id_token|access_token)=)[^&]*/g, '$1[redacted]'), hostname: req.hostname, remoteAddress: req.ip }),
      ...(base.serializers || {}),
    },
    hooks: { logMethod(args, method) { return method.apply(this, args.map((a) => scrubForLog(a))); } },
  };
}

async function buildApp({ db, insecureDev, publicDir, trustProxy, onFrame, registry, emailer, baseUrl, revocationCheckMs, logger, vault, fetch: fetchImpl }) {
  const app = Fastify({ trustProxy: !!trustProxy, bodyLimit: BODY_LIMIT, logger: logger ? loggerOptions(logger) : false });
  registerSecurity(app, { baseUrl, insecureDev });
  const PUBLIC_DIR = publicDir || path.resolve(__dirname, '..', '..', 'lib', 'dashboard', 'public');
  // The vault holds the secrets (agent API keys); a server built without one (tests, an instance that never stored a secret)
  // still runs — storing a secret is then refused with a clear error.
  const theVault = vault || createVault({});
  const audit = createAudit({ db, log: app.log });
  app.decorate('vault', theVault);
  app.decorate('audit', audit);
  app.get('/healthz', async () => ({ ok: true }));
  await registerAuth(app, { db, insecureDev, emailer, baseUrl, audit });
  await app.register(fastifyStatic, { root: PUBLIC_DIR });
  app.decorate('db', db);
  const reg = registry || createRegistry();
  const { registerRelay } = require('./relay');
  const relay = registerRelay(app, { db, registry: reg, vault: theVault, audit });
  app.decorate('relay', relay);
  await registerConnector(app, { db, registry: reg, onFrame: onFrame || relay.onFrame, revocationCheckMs });
  const { registerSharing } = require('./routes/sharing');
  await registerSharing(app, { db, emailer, insecureDev, baseUrl, audit });
  const { registerAdmin } = require('./routes/admin');
  await registerAdmin(app, { db, audit });
  const { registerRoles } = require('./routes/roles');
  await registerRoles(app, { db, audit });
  const { registerGroups } = require('./routes/groups');
  await registerGroups(app, { db });
  const { registerAccount } = require('./routes/account');
  await registerAccount(app, { db, insecureDev, baseUrl, audit });
  const { registerProjects } = require('./routes/projects');
  await registerProjects(app, { db });
  // Repositories (D86): GitHub / GitLab connections, the repository a project is linked to, the git flow. `fetch` is injectable (tests).
  const repos = createRepos({ db, vault: theVault, fetch: fetchImpl || globalThis.fetch, baseUrl });
  app.decorate('repos', repos);
  const { registerRepos } = require('./routes/repos');
  await registerRepos(app, { db, repos, relay, registry: reg, audit, baseUrl, insecureDev });
  const { registerConnections } = require('./routes/connections');
  await registerConnections(app, { db, vault: theVault, audit, repos, registry: reg, baseUrl, insecureDev });
  // Single sign-on (D88): OpenID Connect against the one provider the administrator configured. Its public routes (/auth/oidc/*) are the
  // only way in besides a password; `fetch` is the same injectable one the repositories use.
  const { registerOidc } = require('./routes/oidc');
  const { resolveBaseUrl } = require('./auth');
  await registerOidc(app, { db, vault: theVault, audit, baseUrl, insecureDev, resolveBase: (req) => resolveBaseUrl(req, insecureDev, baseUrl), fetch: fetchImpl });
  const { registerAudit } = require('./routes/audit');
  await registerAudit(app, { db });
  const { registerBudgets } = require('./routes/budgets');
  await registerBudgets(app, { db, audit });
  app.decorate('connectorRegistry', reg);
  app.get('/', async (_req, reply) => reply.sendFile('hub.html'));
  // Stamps the served index.html's <html data-design="..."> with THIS project's own config.design
  // before the file reaches the browser — the online-relay counterpart of the local hub's fix in
  // lib/dashboard/hub-server.js#serveStatic (same bug, same shared front-end, D65/D66 program). The
  // relay never holds a live process for an offline project — `project.read` itself already answers
  // from the DB-cached last_snapshot rather than a live round trip (see relay.js) — so this reuses
  // that exact same cached snapshot (which already carries `config`, written by ops.js's
  // `project.read` on the machine) instead of needing any new plumbing to the machine.
  //
  // relay.getVisibleConfig() applies the EXACT same gate relay.js's own `/api/*` catch-all applies
  // before answering `project.read` (owner.published + checkAccess(..., 'project.read')) — an
  // unpublished project, or one the caller isn't a member of, must not leak even its design id via
  // this page route; it falls back to the shared default instead, indistinguishable from a
  // nonexistent/unregistered project id (D65 fixed this exact bug class — full content leaking past
  // an unpublish — as Critical; this is the same class, scoped to a theme id).
  app.get('/p/:id/*', async (req, reply) => {
    let design, theme;
    try {
      const cfg = await relay.getVisibleConfig(req.user.id, req.params.id);
      design = cfg && cfg.design;
      theme = cfg && cfg.theme; // D100c: stamped too, so a viewer who chose light does not see the page paint dark first
    } catch (_) { /* fall through to the shared default */ }
    const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    reply.type('text/html; charset=utf-8').send(injectDesign(html, design, theme));
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.raw.method === 'GET' && !path.extname(req.raw.url.split('?')[0])) return reply.sendFile('index.html');
    reply.code(404).send({ error: 'Not found' });
  });
  return app;
}

module.exports = { buildApp, BODY_LIMIT, loggerOptions };
