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

// Request bodies are small JSON documents (credentials, role edits, op arguments). 1 MB is plenty;
// the one large payload, a project snapshot, travels over the machine's WebSocket (its own limit).
const BODY_LIMIT = 1024 * 1024;

// Structured logs must never carry credentials: headers are redacted and tokens that live in URLs
// (password-reset and invitation links, `spf_…`) are masked in the logged request line.
function loggerOptions(opt) {
  const base = typeof opt === 'object' ? opt : {};
  return {
    level: process.env.LOG_LEVEL || 'info',
    ...base,
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'headers.authorization', 'headers.cookie'], censor: '[redacted]' },
    serializers: {
      req: (req) => ({ method: req.method, url: String(req.url || '').replace(/spf_[A-Za-z0-9_-]+/g, 'spf_[redacted]'), hostname: req.hostname, remoteAddress: req.ip }),
      ...(base.serializers || {}),
    },
  };
}

async function buildApp({ db, insecureDev, publicDir, trustProxy, onFrame, registry, emailer, baseUrl, revocationCheckMs, logger }) {
  const app = Fastify({ trustProxy: !!trustProxy, bodyLimit: BODY_LIMIT, logger: logger ? loggerOptions(logger) : false });
  registerSecurity(app, { baseUrl, insecureDev });
  const PUBLIC_DIR = publicDir || path.resolve(__dirname, '..', '..', 'lib', 'dashboard', 'public');
  app.get('/healthz', async () => ({ ok: true }));
  await registerAuth(app, { db, insecureDev, emailer, baseUrl });
  await app.register(fastifyStatic, { root: PUBLIC_DIR });
  app.decorate('db', db);
  const reg = registry || createRegistry();
  const { registerRelay } = require('./relay');
  const relay = registerRelay(app, { db, registry: reg });
  app.decorate('relay', relay);
  await registerConnector(app, { db, registry: reg, onFrame: onFrame || relay.onFrame, revocationCheckMs });
  const { registerSharing } = require('./routes/sharing');
  await registerSharing(app, { db, emailer, insecureDev, baseUrl });
  const { registerAdmin } = require('./routes/admin');
  await registerAdmin(app, { db });
  const { registerRoles } = require('./routes/roles');
  await registerRoles(app, { db });
  const { registerGroups } = require('./routes/groups');
  await registerGroups(app, { db });
  const { registerAccount } = require('./routes/account');
  await registerAccount(app, { db, insecureDev, baseUrl });
  const { registerProjects } = require('./routes/projects');
  await registerProjects(app, { db });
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
    let design;
    try {
      const cfg = await relay.getVisibleConfig(req.user.id, req.params.id);
      design = cfg && cfg.design;
    } catch (_) { /* fall through to the shared default */ }
    const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    reply.type('text/html; charset=utf-8').send(injectDesign(html, design));
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.raw.method === 'GET' && !path.extname(req.raw.url.split('?')[0])) return reply.sendFile('index.html');
    reply.code(404).send({ error: 'Not found' });
  });
  return app;
}

module.exports = { buildApp, BODY_LIMIT, loggerOptions };
