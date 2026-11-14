'use strict';
/*
 * Single sign-on routes (D88, d13).
 *
 *   GET  /auth/oidc/start                 public   begins a sign-in: state + nonce + PKCE, a cookie tying it to this browser, then the provider
 *   GET  /auth/oidc/callback              public   the provider's answer: the code is exchanged, the ID token validated (src/oidc.js), the
 *                                                  person resolved to an account (src/oidc-login.js), a session started like a password login
 *   GET|PUT|DELETE /api/admin/oidc        platform.manage_sso   the configuration (the client secret goes to the vault, never back out)
 *   POST /api/admin/oidc/test             platform.manage_sso   reads the provider's discovery document and says what it found
 *   GET  /admin/sso                       platform.manage_sso   the page
 * Every failure of the public routes ends on the login page with a short code (a fixed set of messages, nothing from the provider is echoed)
 * and an audit entry `auth.oidc_failed` that carries the reason and never a token.
 */
const oidc = require('../oidc');
const { OidcError } = oidc;
const { createOidcService } = require('../oidc-login');
const { sessionCookieOptions } = require('../security');

const OIDC_COOKIE = 'spf_oidc';
const BUTTON_RE = /^[^\u0000-\u001f\u007f]{1,60}$/; // rendered escaped (login page); only control characters are refused
const SCOPE_TOKEN_RE = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const AUTH_METHODS = ['client_secret_basic', 'client_secret_post', 'none'];
// The login page's messages for the codes a failed sign-in ends with (the page reads ?sso=<code>; anything else is "failed").
const SSO_FAILURES = new Set(['failed', 'denied', 'domain', 'noaccount', 'exists', 'unverified', 'noemail', 'state', 'unavailable']);

async function requireSso(req, reply, db) {
  if (!(await db.hasPlatformPermission(req.user.id, 'platform.manage_sso'))) { reply.code(403).send({ error: 'You do not have permission to do that.' }); return false; }
  return true;
}

// The administrator's input → the configuration to store, or throws { status, message }. Checks everything that can be checked
// without the network; the discovery document is read by the caller.
async function normalizeConfig(body, { existing, db, heldKeys, insecureDev }) {
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  const b = body && typeof body === 'object' ? body : {};
  const c = {};
  c.enabled = b.enabled === true;
  const issuer = typeof b.issuer === 'string' ? b.issuer.trim() : '';
  if (!issuer || issuer.length > 255) throw bad('The issuer URL is required (at most 255 characters).');
  try { const u = oidc.checkUrl(issuer, 'the issuer', { allowHttp: insecureDev }); if (u.search) throw new OidcError('discovery', 'the issuer must not contain a query'); } catch (e) { throw bad(`The issuer: ${e.message}.`); }
  c.issuer = issuer;
  c.clientId = typeof b.clientId === 'string' ? b.clientId.trim() : '';
  if (!c.clientId || c.clientId.length > 255 || /[\s\u0000-\u001f]/.test(c.clientId)) throw bad('The client id is required (no spaces).');
  const newSecret = typeof b.clientSecret === 'string' && b.clientSecret.trim() ? b.clientSecret.trim() : null;
  if (newSecret && newSecret.length > 2000) throw bad('That client secret is too long.');
  const clearSecret = b.clearSecret === true;
  const willHaveSecret = newSecret ? true : (clearSecret ? false : !!(existing && existing.hasSecret));
  c.authMethod = b.authMethod === undefined || b.authMethod === '' || b.authMethod === 'auto' ? (willHaveSecret ? 'client_secret_basic' : 'none') : b.authMethod;
  if (!AUTH_METHODS.includes(c.authMethod)) throw bad(`Client authentication is one of ${AUTH_METHODS.join(', ')}.`);
  if (c.authMethod !== 'none' && !willHaveSecret) throw bad('This client authentication needs a client secret (or choose "none" for a public client that relies on PKCE).');
  c.scopes = typeof b.scopes === 'string' && b.scopes.trim() ? b.scopes.trim().split(/\s+/).join(' ') : 'openid email profile';
  const scopes = c.scopes.split(' ');
  if (c.scopes.length > 200 || !scopes.every((s) => SCOPE_TOKEN_RE.test(s)) || !scopes.includes('openid')) throw bad('The scopes must include "openid" (default: openid email profile).');
  const rawDomains = Array.isArray(b.allowedDomains) ? b.allowedDomains : String(b.allowedDomains || '').split(/[\s,;]+/);
  c.allowedDomains = [...new Set(rawDomains.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
  if (c.allowedDomains.length > 50 || !c.allowedDomains.every((d) => d.length <= 253 && DOMAIN_RE.test(d))) throw bad('The allowed e-mail domains are plain domains like example.com (at most 50).');
  c.autoProvision = b.autoProvision === true;
  c.linkExisting = b.linkExisting === true;
  c.trustUnverifiedEmail = b.trustUnverifiedEmail === true;
  if ((c.autoProvision || c.trustUnverifiedEmail) && !c.allowedDomains.length) throw bad('Creating accounts needs at least one allowed e-mail domain: without one, anyone the provider signs in could get an account.');
  c.defaultRoleId = typeof b.defaultRoleId === 'string' && b.defaultRoleId ? b.defaultRoleId : null;
  if (c.defaultRoleId) {
    const role = await db.getRole(c.defaultRoleId);
    if (!role || role.scope !== 'platform') throw bad('The default role must be a platform role.');
    if (role.id === db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN) throw bad('The default role cannot be Platform Admin: everyone who signs in would become one.');
    if (!role.permissionKeys.every((k) => heldKeys.has(k))) throw bad("You can't give a role with more permissions than your own.");
  }
  c.oidcOnly = b.oidcOnly === true;
  if (c.oidcOnly && !c.enabled) throw bad('"Single sign-on only" needs single sign-on turned on.');
  if (c.oidcOnly && (await db.countBreakGlassAdmins()) < 1) throw bad('Before turning password sign-in off, name a break-glass administrator who can still sign in with a password if the provider is down: node cli.js admin break-glass --email=<a Platform Admin>.');
  c.buttonLabel = typeof b.buttonLabel === 'string' && b.buttonLabel.trim() ? b.buttonLabel.trim() : 'Single sign-on';
  if (!BUTTON_RE.test(c.buttonLabel)) throw bad('The button label is plain text of at most 60 characters.');
  return { config: c, newSecret, clearSecret };
}

const summaryOf = (disc) => ({ issuer: disc.issuer, authorizationEndpoint: disc.authorizationEndpoint, tokenEndpoint: disc.tokenEndpoint, jwksUri: disc.jwksUri, algs: disc.algs, tokenAuthMethods: disc.tokenAuthMethods, userinfo: !!disc.userinfoEndpoint });

async function registerOidc(app, { db, vault, audit, baseUrl, insecureDev, resolveBase, fetch: fetchImpl }) {
  const service = createOidcService({ db, vault, fetch: fetchImpl || globalThis.fetch, resolveBase, insecureDev });
  app.decorate('oidc', service);
  const limit = (max) => ({ config: { rateLimit: { max, timeWindow: '15 minutes' } } });
  const cookieOpts = (maxAge) => ({ ...sessionCookieOptions({ insecureDev, baseUrl }, maxAge), path: '/auth/oidc/' });
  const fail = async (req, reply, code, reason, extra) => {
    await audit.record(req, { action: 'auth.oidc_failed', actorUserId: null, detail: { code, reason: String(reason).slice(0, 300), ...(extra || {}) } });
    return reply.redirect(`/login?sso=${SSO_FAILURES.has(code) ? code : 'failed'}`);
  };

  app.get('/auth/oidc/start', limit(30), async (req, reply) => {
    try {
      const { url, browserToken } = await service.begin(req, { returnTo: req.query && req.query.return_to });
      reply.setCookie(OIDC_COOKIE, browserToken, cookieOpts(600));
      return reply.redirect(url);
    } catch (e) {
      if (!(e instanceof OidcError)) { app.log.error(e, 'oidc start failed'); return fail(req, reply, 'unavailable', 'internal error'); }
      return fail(req, reply, 'unavailable', e.message);
    }
  });

  app.get('/auth/oidc/callback', limit(30), async (req, reply) => {
    const q = req.query || {};
    const browserToken = req.cookies && req.cookies[OIDC_COOKIE];
    reply.clearCookie(OIDC_COOKIE, { path: '/auth/oidc/' });
    // The provider refused (the person said no, or it is misconfigured): only its short error code is kept.
    if (typeof q.error === 'string') return fail(req, reply, 'denied', 'the provider answered with an error', { providerError: /^[a-z_]{1,40}$/.test(q.error) ? q.error : 'other' });
    if (typeof q.code !== 'string' || !q.code || q.code.length > 4096 || typeof q.state !== 'string') return fail(req, reply, 'failed', 'the callback carried no code or state');
    let r;
    try { r = await service.complete(req, { code: q.code, state: q.state, browserToken }); }
    catch (e) {
      if (e instanceof OidcError) return fail(req, reply, ['domain', 'noaccount', 'exists', 'unverified', 'noemail', 'state'].includes(e.code) ? e.code : 'failed', e.message, { stage: e.code });
      app.log.error(e, 'oidc callback failed');
      return fail(req, reply, 'failed', 'internal error');
    }
    await db.touchLastLogin(r.user.id);
    const session = await db.createSession(r.user.id, { userAgent: (req.headers['user-agent'] || '').slice(0, 300), ip: req.ip });
    app.setSessionCookie(reply, session.token);
    const cfg = await db.getOidcConfig();
    let issuerHost = null; try { issuerHost = new URL(cfg.issuer).host; } catch { /* not a URL */ }
    if (r.newUser) await audit.record(req, { action: 'auth.oidc_provisioned', actorUserId: r.user.id, target: r.user.id, detail: { issuerHost, defaultRole: cfg.defaultRoleId } });
    if (r.linked) await audit.record(req, { action: 'auth.oidc_linked', actorUserId: r.user.id, target: r.user.id, detail: { issuerHost, preLinkReset: !!r.preLinkReset } });
    await audit.record(req, { action: 'auth.oidc_login', actorUserId: r.user.id, target: session.id, detail: { issuerHost, newUser: r.newUser, linked: r.linked } });
    return reply.redirect(r.returnTo || '/');
  });

  // ---- the administrator's side ----
  const view = async (req) => {
    const cfg = await db.getOidcConfig();
    return { config: cfg, callbackUrl: `${resolveBase(req)}/auth/oidc/callback`, breakGlassAdmins: await db.countBreakGlassAdmins(), vaultAvailable: !!vault.available };
  };
  app.get('/api/admin/oidc', async (req, reply) => {
    if (!(await requireSso(req, reply, db))) return;
    return view(req);
  });
  app.put('/api/admin/oidc', async (req, reply) => {
    if (!(await requireSso(req, reply, db))) return;
    let norm;
    try { norm = await normalizeConfig(req.body, { existing: await db.getOidcConfig(), db, heldKeys: await db.listPlatformPermissionKeys(req.user.id), insecureDev }); }
    catch (e) { return reply.code(e.status || 400).send({ error: e.message }); }
    if (norm.newSecret && !vault.available) return reply.code(503).send({ error: 'The vault is not configured on this server (SPECTOFLOW_VAULT_KEY), so a client secret cannot be stored.' });
    // The configuration is only kept when the provider's discovery document says it can work (turned off, it is kept with a warning).
    let disc = null, warning = null;
    try { disc = await service.discovery(norm.config.issuer, { fresh: true }); } catch (e) {
      if (norm.config.enabled) return reply.code(400).send({ error: `The provider cannot be used: ${e.message}.` });
      warning = `Saved, but the provider cannot be used yet: ${e.message}.`;
    }
    if (disc && norm.config.authMethod === 'client_secret_basic' && !disc.tokenAuthMethods.includes('client_secret_basic') && disc.tokenAuthMethods.includes('client_secret_post') && (req.body || {}).authMethod === undefined) norm.config.authMethod = 'client_secret_post';
    if (disc && norm.config.authMethod !== 'none' && !disc.tokenAuthMethods.includes(norm.config.authMethod)) return reply.code(400).send({ error: `The provider does not accept ${norm.config.authMethod} at its token endpoint (it accepts: ${disc.tokenAuthMethods.join(', ')}).` });
    const secretEnvelope = norm.clearSecret && !norm.newSecret ? null : norm.newSecret ? vault.encrypt(norm.newSecret, 'oidc-client-secret', 'singleton') : undefined;
    const saved = await db.saveOidcConfig(norm.config, { secretEnvelope, updatedBy: req.user.id });
    service.clearCaches();
    await audit.record(req, { action: 'oidc.config_set', detail: { issuer: saved.issuer, enabled: saved.enabled, oidcOnly: saved.oidcOnly, autoProvision: saved.autoProvision, linkExisting: saved.linkExisting, trustUnverifiedEmail: saved.trustUnverifiedEmail, domains: saved.allowedDomains.length, clientAuthChanged: !!norm.newSecret || norm.clearSecret } });
    return { ...(await view(req)), ...(disc ? { discovery: summaryOf(disc) } : {}), ...(warning ? { warning } : {}) };
  });
  app.delete('/api/admin/oidc', async (req, reply) => {
    if (!(await requireSso(req, reply, db))) return;
    const removed = await db.deleteOidcConfig();
    service.clearCaches();
    if (removed) await audit.record(req, { action: 'oidc.config_removed' });
    return { ok: true, removed };
  });
  app.post('/api/admin/oidc/test', limit(30), async (req, reply) => {
    if (!(await requireSso(req, reply, db))) return;
    const given = req.body && typeof req.body.issuer === 'string' ? req.body.issuer.trim() : null;
    const saved = await db.getOidcConfig();
    const issuer = given || (saved && saved.issuer);
    if (!issuer) return reply.code(400).send({ error: 'Give the issuer URL.' });
    try { return { ok: true, discovery: summaryOf(await service.discovery(issuer, { fresh: true })) }; }
    catch (e) { return reply.code(400).send({ error: e instanceof OidcError ? e.message : 'The provider could not be reached.' }); }
  });
  app.get('/admin/sso', async (req, reply) => {
    if (!(await requireSso(req, reply, db))) return;
    return reply.type('text/html').send(SSO_PAGE_HTML);
  });
}

// The client-side script builds innerHTML only from role names (user-supplied text) through esc(); everything else is set with .value / .textContent.
const SSO_PAGE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>spectoflow — single sign-on</title>
<style>*{box-sizing:border-box}body{font:14px system-ui;background:#0f1116;color:#e7e9f2;max-width:680px;margin:28px auto;padding:0 16px}
h1{font-size:17px;margin:0 0 4px}p.sub{color:#8b93a6;margin:0 0 18px}h2{font-size:14px;border-bottom:1px solid #2a2e3d;padding-bottom:6px;margin:22px 0 10px}
label{display:block;margin:12px 0 4px;font-weight:600}small{display:block;color:#8b93a6;font-weight:400;margin-top:2px}
input[type=text],input[type=password],select,textarea{width:100%;padding:8px 10px;border-radius:6px;border:1px solid #2a2e3d;background:#1e2130;color:#e7e9f2;font:inherit}
textarea{min-height:64px;resize:vertical}.check{display:flex;gap:8px;align-items:flex-start;margin:10px 0}.check input{margin-top:3px}.check label{margin:0;font-weight:400}
button{padding:8px 14px;border-radius:6px;border:none;background:#7c5cff;color:#fff;cursor:pointer;font:inherit}button.ghost{background:#1e2130;border:1px solid #2a2e3d;color:#e7e9f2}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:16px}code{background:#1e2130;padding:2px 6px;border-radius:4px;word-break:break-all}
.msg{margin-top:12px;min-height:20px}.err{color:#e0607a}.ok{color:#59c98b}.warn{background:#2a2118;border:1px solid #6b4e1f;border-radius:6px;padding:8px 10px;color:#e8c27a}
@media(max-width:480px){body{margin:16px auto}}</style></head><body>
<h1>Single sign-on</h1><p class="sub">Sign people in with your OpenID Connect provider (Google Workspace, Microsoft Entra, Okta, Keycloak, GitLab…).</p>
<p>Register this redirect URI at your provider: <code id="cb"></code></p>
<form id="f" autocomplete="off">
<div class="check"><input type="checkbox" id="enabled"><label for="enabled">Turn single sign-on on</label></div>
<label for="issuer">Issuer URL<small>Exactly as the provider publishes it, for example https://accounts.google.com or https://login.microsoftonline.com/&lt;tenant&gt;/v2.0</small></label>
<input type="text" id="issuer" placeholder="https://…" inputmode="url">
<label for="clientId">Client ID</label><input type="text" id="clientId">
<label for="clientSecret">Client secret<small id="secretHint">Sealed in the vault; never shown again.</small></label><input type="password" id="clientSecret" autocomplete="new-password">
<div class="check"><input type="checkbox" id="clearSecret"><label for="clearSecret">Remove the stored secret (a public client that relies on PKCE only)</label></div>
<label for="authMethod">Client authentication</label><select id="authMethod"><option value="auto">Automatic</option><option value="client_secret_basic">client_secret_basic</option><option value="client_secret_post">client_secret_post</option><option value="none">none (public client)</option></select>
<label for="scopes">Scopes</label><input type="text" id="scopes" placeholder="openid email profile">
<h2>Who can sign in</h2>
<label for="allowedDomains">Allowed e-mail domains<small>One per line or comma-separated. Required to create accounts; when set, it also limits who is linked.</small></label><textarea id="allowedDomains" placeholder="example.com"></textarea>
<div class="check"><input type="checkbox" id="autoProvision"><label for="autoProvision">Create an account the first time someone from those domains signs in</label></div>
<label for="defaultRoleId">Platform role for new accounts<small>Optional. Never Platform Admin.</small></label><select id="defaultRoleId"><option value="">None</option></select>
<div class="check"><input type="checkbox" id="linkExisting"><label for="linkExisting">Link to an existing account with the same e-mail — only when the provider says the e-mail is verified</label></div>
<div class="check"><input type="checkbox" id="trustUnverifiedEmail"><label for="trustUnverifiedEmail">Create accounts even when the provider does not say the e-mail is verified (Microsoft Entra often does not) — never used to link an existing account</label></div>
<h2>Password sign-in</h2>
<div class="check"><input type="checkbox" id="oidcOnly"><label for="oidcOnly">Single sign-on only: turn password sign-in off<small id="bg"></small></label></div>
<label for="buttonLabel">Button label</label><input type="text" id="buttonLabel" placeholder="Single sign-on" maxlength="60">
<div class="row"><button type="submit">Save</button><button type="button" class="ghost" id="test">Check the provider</button><button type="button" class="ghost" id="remove">Remove the configuration</button></div>
<p class="msg" id="msg" role="status"></p>
</form>
<script>
function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
var $=function(id){return document.getElementById(id);};
function say(text,cls){var m=$('msg');m.textContent=text;m.className='msg '+(cls||'');}
async function j(u,o){var r=await fetch(u,o);var b=await r.json().catch(function(){return {};});if(!r.ok)throw new Error(b.error||('HTTP '+r.status));return b;}
function fill(v){
  $('cb').textContent=v.callbackUrl;var c=v.config||{};
  $('enabled').checked=!!c.enabled;$('issuer').value=c.issuer||'';$('clientId').value=c.clientId||'';$('clientSecret').value='';$('clearSecret').checked=false;
  $('secretHint').textContent=!v.vaultAvailable?'The vault is not configured on this server (SPECTOFLOW_VAULT_KEY): a secret cannot be stored.':c.hasSecret?'A secret is stored. Leave blank to keep it.':'Sealed in the vault; never shown again.';
  $('authMethod').value=c.authMethod&&c.hasSecret===false&&c.authMethod==='none'?'none':(c.authMethod||'auto');$('scopes').value=c.scopes||'openid email profile';
  $('allowedDomains').value=(c.allowedDomains||[]).join('\\n');$('autoProvision').checked=!!c.autoProvision;$('linkExisting').checked=!!c.linkExisting;$('trustUnverifiedEmail').checked=!!c.trustUnverifiedEmail;
  $('defaultRoleId').value=c.defaultRoleId||'';$('oidcOnly').checked=!!c.oidcOnly;$('buttonLabel').value=c.buttonLabel||'';
  $('bg').textContent=v.breakGlassAdmins>0?v.breakGlassAdmins+' break-glass administrator(s) can still sign in with a password.':'No break-glass administrator yet — run: node cli.js admin break-glass --email=<a Platform Admin>';
}
function body(){return {enabled:$('enabled').checked,issuer:$('issuer').value,clientId:$('clientId').value,clientSecret:$('clientSecret').value,clearSecret:$('clearSecret').checked,authMethod:$('authMethod').value,scopes:$('scopes').value,
  allowedDomains:$('allowedDomains').value,autoProvision:$('autoProvision').checked,linkExisting:$('linkExisting').checked,trustUnverifiedEmail:$('trustUnverifiedEmail').checked,defaultRoleId:$('defaultRoleId').value||null,oidcOnly:$('oidcOnly').checked,buttonLabel:$('buttonLabel').value};}
async function load(){
  var roles=await j('/api/roles?scope=platform').catch(function(){return {roles:[]};});
  $('defaultRoleId').innerHTML='<option value="">None</option>'+roles.roles.filter(function(r){return r.id!=='sys-platform-admin';}).map(function(r){return '<option value="'+esc(r.id)+'">'+esc(r.name)+'</option>';}).join('');
  fill(await j('/api/admin/oidc'));
}
$('f').addEventListener('submit',async function(e){e.preventDefault();say('Saving…');try{var v=await j('/api/admin/oidc',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body())});fill(v);say(v.warning||'Saved.',v.warning?'err':'ok');}catch(err){say(err.message,'err');}});
$('test').addEventListener('click',async function(){say('Asking the provider…');try{var r=await j('/api/admin/oidc/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({issuer:$('issuer').value})});say('The provider answers: '+r.discovery.issuer+' — signs with '+r.discovery.algs.join(', ')+'.','ok');}catch(err){say(err.message,'err');}});
var armed=null;
$('remove').addEventListener('click',async function(){
  var b=$('remove');
  if(!armed){armed=setTimeout(function(){armed=null;b.textContent='Remove the configuration';},4000);b.textContent='Click again to remove it';say('Linked accounts keep their data; nobody can sign in through the provider until it is set up again.');return;}
  clearTimeout(armed);armed=null;b.textContent='Remove the configuration';
  try{await j('/api/admin/oidc',{method:'DELETE'});await load();say('Removed.','ok');}catch(err){say(err.message,'err');}
});
load().catch(function(err){say(err.message,'err');});
</script></body></html>`;

module.exports = { registerOidc, normalizeConfig, OIDC_COOKIE, SSO_FAILURES };
