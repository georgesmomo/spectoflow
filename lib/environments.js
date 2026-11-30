'use strict';
/*
 * Delivery environments (D83): where a project is delivered to, from `config.json → environments`.
 *
 *   "environments": {
 *     "local": { "type": "compose", "file": "docker-compose.yml", "url": "http://localhost:3000", "health": "/health" },
 *     "vps":   { "type": "ssh", "host": "app.example.com", "user": "deploy", "path": "/srv/app", "url": "https://app.example.com", "health": "/health" }
 *   }
 *
 * config.json is committed and can be changed by a clone, a teammate or an agent, and what is in here ends up in a
 * command line (docker compose -f <file>, ssh <user>@<host>, rsync …). So every field is validated against a strict
 * shape before anything uses it — a host cannot start with `-` (an ssh option), a path cannot climb out, a file is a
 * relative path — and an invalid environment is reported, never run. Nothing secret lives here: ssh uses the user's
 * own agent / keys, a VPS `.env` stays on the server.
 *
 * A project that has a compose file at its root and configures nothing still has an implicit `local` environment
 * (no url: delivery then relies on `docker compose up --wait`).
 */
const fs = require('fs');
const path = require('path');
const platforms = require('./platforms');

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const TYPES = ['compose', 'ssh', ...platforms.TYPES];
const SMOKES = ['auto', 'http', 'playwright', 'none'];
const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const USER_RE = /^[A-Za-z_][A-Za-z0-9._-]{0,31}$/;
const FILE_RE = /^[A-Za-z0-9._/-]{1,200}$/;
const HEALTH_RE = /^\/[A-Za-z0-9._~\-/%?=&:+@,;]{0,200}$/;

const cfgFile = (root) => path.join(root, '.spectoflow', 'config.json');
function readConfig(root) { try { return JSON.parse(fs.readFileSync(cfgFile(root), 'utf8')) || {}; } catch { return {}; } }

const safeRel = (p) => typeof p === 'string' && FILE_RE.test(p) && !p.startsWith('/') && !p.split('/').some((s) => s === '..' || s === '');
const safeRemotePath = (p) => typeof p === 'string' && FILE_RE.test(p) && p !== '/' && !p.split('/').includes('..') && p.replace(/\/+$/, '') !== '' && p !== '.';

// One environment, as written in config.json → { env } (normalised) or { error }.
function normalize(name, raw) {
  if (!NAME_RE.test(String(name))) return { error: `"${String(name).slice(0, 40)}" is not a valid environment name (lowercase letters, digits, - and _)` };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'must be an object' };
  if (!TYPES.includes(raw.type)) return { error: `type must be one of: ${TYPES.join(', ')}` };
  const platform = platforms.isPlatform(raw.type);
  const env = platform ? { name, type: raw.type, url: null, health: null, smoke: 'auto' } : { name, type: raw.type, file: 'docker-compose.yml', url: null, health: null, smoke: 'auto' };
  if (platform) {
    const p = platforms.normalizeFields(raw.type, raw);
    if (p.error) return { error: p.error };
    Object.assign(env, p.fields);
  } else if (raw.file !== undefined) { if (!safeRel(raw.file)) return { error: 'file must be a relative path inside the project, e.g. docker-compose.yml' }; env.file = raw.file; }
  if (raw.url !== undefined && raw.url !== null && raw.url !== '') {
    let u; try { u = new URL(String(raw.url)); } catch { return { error: 'url must be a full http(s) URL, e.g. http://localhost:3000' }; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { error: 'url must be a plain http(s) URL (no credentials in it)' };
    env.url = u.origin + (u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, ''));
  }
  if (raw.health !== undefined && raw.health !== null && raw.health !== '') {
    if (typeof raw.health !== 'string' || !HEALTH_RE.test(raw.health)) return { error: 'health must be a path starting with /, e.g. /health' };
    env.health = raw.health;
  }
  if (raw.smoke !== undefined) { if (!SMOKES.includes(raw.smoke)) return { error: `smoke must be one of: ${SMOKES.join(', ')}` }; env.smoke = raw.smoke; }
  if (raw.timeoutSec !== undefined) { if (!Number.isInteger(raw.timeoutSec) || raw.timeoutSec < 5 || raw.timeoutSec > 1800) return { error: 'timeoutSec must be a whole number of seconds between 5 and 1800' }; env.timeoutSec = raw.timeoutSec; }
  if (env.type === 'ssh') {
    if (!HOST_RE.test(String(raw.host || ''))) return { error: 'host is required (a host name or IP address, not starting with "-")' };
    if (!USER_RE.test(String(raw.user || ''))) return { error: 'user is required (the login on the server)' };
    if (!safeRemotePath(raw.path)) return { error: 'path is required: the project folder on the server, e.g. /srv/app (no "..")' };
    env.host = raw.host; env.user = raw.user; env.path = raw.path.replace(/\/+$/, '');
    if (raw.port !== undefined) { if (!Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return { error: 'port must be a number between 1 and 65535' }; env.port = raw.port; }
  }
  if (env.url && !env.health) env.health = '/';
  return { env };
}

// The compose file the project has at its root, if any.
const composeFileAt = (root) => COMPOSE_FILES.find((f) => { try { return fs.statSync(path.join(root, f)).isFile(); } catch { return false; } }) || null;

// → { envs: { name: env }, errors: [{ name, message }], order: [names] } — the configured ones, plus the implicit local one.
function read(root) {
  const raw = readConfig(root).environments;
  const envs = {}, errors = [], order = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [name, v] of Object.entries(raw)) {
      const r = normalize(name, v);
      if (r.error) errors.push({ name, message: r.error });
      else {
        // `env add local --url=…` stores no file: the compose file that is THERE (compose.yaml is what Docker's own docs and agents write), not a guessed name (rc.6 test).
        if (r.env.type === 'compose' && (v.file === undefined || v.file === null || v.file === '')) r.env.file = composeFileAt(root) || r.env.file;
        envs[name] = r.env; order.push(name);
      }
    }
  } else if (raw !== undefined && raw !== null) errors.push({ name: '(environments)', message: 'must be an object of named environments' });
  if (!envs.local && !errors.some((e) => e.name === 'local')) {
    const file = composeFileAt(root);
    if (file) { envs.local = { name: 'local', type: 'compose', file, url: null, health: null, smoke: 'auto', implicit: true }; order.push('local'); }
  }
  return { envs, errors, order };
}

// Which fact `target` a project's environments mean (for `when:target!=none`): local > vps > platform > none.
const targetOf = (env) => (env.type === 'ssh' ? 'vps' : platforms.isPlatform(env.type) ? 'platform' : 'local');
function defaultTarget(root) {
  const { envs, order } = read(root);
  if (!order.length) return 'none';
  for (const t of ['local', 'vps']) if (order.some((n) => targetOf(envs[n]) === t)) return t;
  return 'platform';
}

// The environment a command acts on when none is named: local, else the only/first one → { env } | { error }.
function pick(root, name) {
  const { envs, errors, order } = read(root);
  if (name) {
    if (envs[name]) return { env: envs[name] };
    const bad = errors.find((e) => e.name === name);
    return { error: bad ? `environment "${name}" in config.json is not valid: ${bad.message}` : `no environment named "${name}"${order.length ? ` (have: ${order.join(', ')})` : ''} — add one: spectoflow env add ${name} …`, code: bad ? 'bad-config' : 'no-environment' };
  }
  const first = envs.local || envs[order[0]];
  if (first) return { env: first };
  const bad = errors[0];
  return { error: bad ? `environment "${bad.name}" in config.json is not valid: ${bad.message}` : 'no environment configured — add one: spectoflow env add local (a Docker Compose project), or spectoflow env add vps --host=… --user=… --path=…', code: bad ? 'bad-config' : 'no-environment' };
}

// ---- edit config.json (formatting as the rest of the kit writes it) --------------------------------------------------
function writeEnvs(root, mutate) {
  const cfg = readConfig(root);
  const envs = cfg.environments && typeof cfg.environments === 'object' && !Array.isArray(cfg.environments) ? { ...cfg.environments } : {};
  mutate(envs);
  if (Object.keys(envs).length) cfg.environments = envs; else delete cfg.environments;
  fs.writeFileSync(cfgFile(root), JSON.stringify(cfg, null, 2) + '\n');
}
// fields: the config.json shape. Validated first; never written when invalid → { env } | throws Error(message).
function add(root, name, fields) {
  const r = normalize(name, fields);
  if (r.error) throw new Error(`${name}: ${r.error}`);
  const stored = {};
  for (const k of ['type', 'file', 'url', 'health', 'smoke', 'timeoutSec', 'host', 'user', 'port', 'path', ...platforms.STORED_KEYS]) if (fields[k] !== undefined && fields[k] !== null && fields[k] !== '') stored[k] = fields[k];
  writeEnvs(root, (envs) => { envs[name] = stored; });
  return { env: r.env };
}
function remove(root, name) {
  let had = false;
  writeEnvs(root, (envs) => { had = Object.prototype.hasOwnProperty.call(envs, name); delete envs[name]; });
  return { removed: had };
}

// What the dashboard shows: a flat list, no more than it needs.
function summary(root) {
  const { envs, errors, order } = read(root);
  return {
    environments: order.map((n) => {
      const e = envs[n];
      const where = platforms.isPlatform(e.type) ? { where: platforms.describe(e) } : e.type === 'ssh' ? { host: e.host, user: e.user, path: e.path } : { file: e.file };
      return { name: e.name, type: e.type, url: e.url, health: e.health, implicit: !!e.implicit, ...where, ...(platforms.isPlatform(e.type) ? { trusted: platforms.isTrusted(root, e) } : {}) };
    }),
    errors,
  };
}

module.exports = { read, pick, add, remove, summary, normalize, defaultTarget, targetOf, composeFileAt, COMPOSE_FILES, TYPES, SMOKES };
