'use strict';
/*
 * The audit service (D85): who did what, when, on which project. Two rules.
 *  1. Nothing secret is ever written. Every detail goes through redact(): a key that names a secret (token, password, api key,
 *     authorization, cookie, ciphertext…) is replaced, and so is any value that looks like one (`spf_…`, `sk-…`, a bearer
 *     header, a GitHub/Google key). The same scrubber cleans the server's log lines (app.js).
 *  2. Recording never breaks the request it describes: a failed insert is logged and swallowed.
 * The client address is kept as a salted hash (the salt is per database, in platform_settings), enough to tell two origins
 * apart and nothing more.
 */
const crypto = require('crypto');

const SECRET_KEY_RE = /(secret|token|passw|api[_-]?key|authorization|cookie|credential|ciphertext|private[_-]?key)/i;
const SECRET_VALUE_RES = [
  /\bsk-[A-Za-z0-9_-]{12,}/g,               // Anthropic / OpenAI style keys
  /\bspf_[A-Za-z0-9_-]{8,}/g,               // this server's own session / machine / invitation tokens
  /\bAIza[0-9A-Za-z_-]{20,}/g,              // Google API keys
  /\bgh[pousr]_[A-Za-z0-9_]{20,}/g,         // GitHub tokens (classic, OAuth, user-to-server, installation — also the newer JWT-shaped ones)
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,        // GitHub fine-grained personal access tokens
  /\bgl[a-z]{2,6}-[A-Za-z0-9_-]{16,}/g,     // GitLab tokens and application secrets (glpat-, gloas-, glptt-, glrt-, …)
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,   // an Authorization header's value
];
const MASK = '[redacted]';

function scrubString(s) {
  let out = String(s);
  for (const re of SECRET_VALUE_RES) out = out.replace(re, MASK);
  return out;
}
// A value cleaned for storage or logging: strings scrubbed and bounded, secret-named keys masked, depth and size bounded.
function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') { const s = scrubString(value); return s.length > 500 ? s.slice(0, 500) + '…' : s; }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 50)) out[k] = SECRET_KEY_RE.test(k) ? MASK : redact(v, depth + 1);
    return out;
  }
  return String(value);
}

function createAudit({ db, log }) {
  let salt = null;
  async function ipHash(ip) {
    if (!ip) return null;
    if (salt === null) salt = await db.getAuditSalt();
    return crypto.createHmac('sha256', salt).update(String(ip)).digest('hex').slice(0, 16);
  }
  // record(req, { action, target, projectId, actorUserId, detail }) — `req` may be null (the CLI). The actor defaults to
  // the signed-in user of the request.
  async function record(req, { action, target, projectId, actorUserId, detail }) {
    try {
      const actor = actorUserId !== undefined ? actorUserId : (req && req.user && req.user.id) || null;
      await db.addAudit({ actorUserId: actor, projectId, action, target: target === undefined || target === null ? null : scrubString(target), ipHash: await ipHash(req && req.ip), detail: redact(detail || {}) });
    } catch (e) {
      if (log) log.error(e, 'audit: could not record ' + action);
    }
  }
  return { record };
}

module.exports = { createAudit, redact, scrubString, SECRET_KEY_RE };
