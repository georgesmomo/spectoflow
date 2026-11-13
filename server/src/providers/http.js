'use strict';
/*
 * The one place the server talks HTTP to GitHub and GitLab. `fetch` is injected (tests answer it from a script, and the process
 * passes the global one), every call has a timeout, and an error carries the provider's own message — never a request body or a
 * header, so a credential cannot end up in a log line through an exception.
 */
class ProviderError extends Error {
  constructor(status, message, { code, provider } = {}) { super(message); this.name = 'ProviderError'; this.status = status; this.code = code; this.provider = provider; }
}
const TIMEOUT_MS = 20000;
const USER_AGENT = 'spectoflow-server';

// → { status, ok, json, headers }. Never throws for an HTTP error status; throws ProviderError(502) when the provider cannot be reached.
async function call(fetchImpl, url, { method = 'GET', headers = {}, json, form, bearer, timeoutMs = TIMEOUT_MS } = {}) {
  const h = { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers };
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  let body;
  if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  let res;
  try { res = await fetchImpl(url, { method, headers: h, body, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' }); }
  catch (e) { throw new ProviderError(502, `Could not reach ${new URL(url).host}: ${e.name === 'TimeoutError' ? 'timed out' : (e.cause && e.cause.code) || e.message}`); }
  let parsed = null;
  try { const text = await res.text(); parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = null; }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json: parsed, headers: res.headers };
}
// The message a provider gave for a failed call, short and without anything that could be a credential.
function providerMessage(r, fallback) {
  const j = r.json || {};
  const m = (typeof j.message === 'string' && j.message) || (typeof j.error_description === 'string' && j.error_description) || (typeof j.error === 'string' && j.error) || (Array.isArray(j.message) ? j.message.join('; ') : '') || fallback;
  return String(m).slice(0, 300);
}
module.exports = { call, providerMessage, ProviderError, TIMEOUT_MS };
