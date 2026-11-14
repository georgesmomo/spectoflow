'use strict';
/*
 * Single sign-on, the server's half (D88, d13): what the protocol module (oidc.js) needs from this instance — the configuration, the
 * client secret from the vault, the one-time state of a sign-in — and what comes after a valid ID token: which account it is.
 *
 *   begin(req, {returnTo})          → { url, browserToken }   the authorization request (state + nonce + PKCE), and the value of the
 *                                     cookie that ties the sign-in to the browser that began it
 *   complete(req, {code, state, browserToken})  → { user, newUser, linked }   or an OidcError whose `code` says why
 *
 * Who an ID token is, in order (Core §5.7: the pair (iss, sub) identifies a person, the e-mail does not):
 *   1. an identity already linked to (iss, sub) → that account, whatever e-mail it has now;
 *   2. the e-mail's domain must be one the administrator allowed (always required to create or link an account);
 *   3. an account with that e-mail exists → linked, only when the administrator allowed linking AND the provider says the e-mail is
 *      verified. If that account's own e-mail was never verified (anyone can sign up with someone else's address), its password is
 *      thrown away and its sessions closed first: whoever set that password is not the person the provider just proved;
 *   4. else, with auto-provisioning on: a new account (no password anyone knows; the default platform role, never Platform Admin) —
 *      from a verified e-mail, or an unverified one only when the administrator chose to trust the provider's `email` claim;
 *   5. else refused.
 */
const crypto = require('crypto');
const oidc = require('./oidc');
const { OidcError } = oidc;

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const RETURN_RE = /^\/(?!\/)[A-Za-z0-9/_.~%-]*(\?[A-Za-z0-9=&_.~%-]*)?$/;
const safeReturn = (v) => (typeof v === 'string' && v.length <= 200 && RETURN_RE.test(v) ? v : null);

function createOidcService({ db, vault, fetch: fetchImpl, resolveBase, insecureDev = false, now = Date.now }) {
  const allowHttp = !!insecureDev;
  const jwks = oidc.createJwksCache({ fetch: fetchImpl, now, allowHttp });
  const discoveries = new Map(); // issuer → { disc, at }

  async function discovery(issuer, { fresh = false } = {}) {
    const hit = discoveries.get(issuer);
    if (!fresh && hit && now() - hit.at < DISCOVERY_TTL_MS) return hit.disc;
    const disc = await oidc.discover(fetchImpl, issuer, { allowHttp });
    discoveries.set(issuer, { disc, at: now() });
    return disc;
  }
  async function clientSecret() {
    const env = await db.getOidcSecret();
    if (!env) return null;
    try { return vault.decrypt(env, 'oidc-client-secret', 'singleton'); }
    catch { throw new OidcError('secret', 'the stored client secret cannot be opened (is SPECTOFLOW_VAULT_KEY the key it was sealed with?) — enter it again on the single sign-on page'); }
  }
  const redirectUri = (req) => `${resolveBase(req)}/auth/oidc/callback`;
  const enabledConfig = async () => {
    const cfg = await db.getOidcConfig();
    if (!cfg || !cfg.enabled) throw new OidcError('disabled', 'single sign-on is not turned on');
    return cfg;
  };

  async function begin(req, { returnTo } = {}) {
    const cfg = await enabledConfig();
    const disc = await discovery(cfg.issuer);
    const { verifier, challenge } = oidc.pkce();
    const nonce = crypto.randomBytes(24).toString('base64url');
    const browserToken = crypto.randomBytes(24).toString('base64url');
    const state = await db.createOidcFlow({ nonce, verifier, browserToken, returnTo: safeReturn(returnTo) });
    const url = oidc.authorizationUrl(disc, { clientId: cfg.clientId, redirectUri: redirectUri(req), scope: cfg.scopes, state, nonce, challenge });
    return { url, browserToken };
  }

  async function complete(req, { code, state, browserToken }) {
    const cfg = await enabledConfig();
    // The state works once, and only in the browser that began the sign-in (a callback URL planted in someone else's browser finds no cookie).
    const flow = await db.takeOidcFlow(state, browserToken);
    if (!flow) throw new OidcError('state', 'this sign-in was not started here, has expired or was already used');
    const disc = await discovery(cfg.issuer);
    const tokens = await oidc.exchangeCode(fetchImpl, disc, { clientId: cfg.clientId, clientSecret: await clientSecret(), authMethod: cfg.authMethod, code, redirectUri: redirectUri(req), verifier: flow.verifier, allowHttp });
    const claims = await oidc.verifyIdToken(tokens.idToken, { disc, jwks, clientId: cfg.clientId, nonce: flow.nonce, accessToken: tokens.accessToken, now });
    // The e-mail: from the ID token, else from UserInfo (whose subject must be the same).
    let email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null;
    let verified = oidc.emailVerified(claims.email_verified);
    if (!email) {
      const ui = await oidc.userInfo(fetchImpl, disc, tokens.accessToken, claims.sub, { allowHttp });
      if (ui && typeof ui.email === 'string') { email = ui.email.trim().toLowerCase(); verified = oidc.emailVerified(ui.email_verified); }
    }
    const identity = await db.findIdentity(cfg.issuer, claims.sub);
    if (identity) {
      // The allowed domains are an access control, not only a gate for new people: removing a domain closes it for people already linked.
      const known = email || identity.email;
      if (known && cfg.allowedDomains.length && !oidc.domainAllowed(known, cfg.allowedDomains)) throw new OidcError('domain', `the e-mail domain "${oidc.domainOf(known)}" is not allowed to sign in here`);
      const user = await db.findUserById(identity.userId);
      if (!user) throw new OidcError('noaccount', 'the account this identity belonged to no longer exists');
      await db.touchIdentity(identity.id, email);
      return { user, newUser: false, linked: false, returnTo: flow.returnTo };
    }
    if (!email || !oidc.EMAIL_RE.test(email) || email.length > 320) throw new OidcError('noemail', 'the provider sent no e-mail address — ask it to include the "email" claim (scope "email")');
    if (!oidc.domainAllowed(email, cfg.allowedDomains)) throw new OidcError('domain', `the e-mail domain "${oidc.domainOf(email)}" is not allowed to sign in here`);
    const existing = await db.findUserByEmail(email);
    if (existing) {
      if (!cfg.linkExisting) throw new OidcError('exists', 'an account with this e-mail exists and single sign-on is not allowed to link to existing accounts');
      if (!verified) throw new OidcError('unverified', 'the provider does not say this e-mail is verified, so it cannot be linked to an existing account');
      let reset = false;
      if (!existing.email_verified_at) {
        reset = true;
        await db.updatePassword(existing.id, crypto.randomBytes(32).toString('hex'));
        await db.revokeAllSessionsForUser(existing.id);
        await db.markEmailVerified(existing.id);
      }
      await db.createIdentity({ userId: existing.id, issuer: cfg.issuer, subject: claims.sub, email });
      return { user: await db.findUserById(existing.id), newUser: false, linked: true, preLinkReset: reset, returnTo: flow.returnTo };
    }
    if (!cfg.autoProvision) throw new OidcError('noaccount', 'there is no account for this person and single sign-on is not set to create one');
    if (!verified && !cfg.trustUnverifiedEmail) throw new OidcError('unverified', 'the provider does not say this e-mail is verified, so an account cannot be created from it');
    const created = await db.createUser(email, crypto.randomBytes(32).toString('hex')); // a password nobody knows: this account signs in through the provider
    if (verified) await db.markEmailVerified(created.id);
    await db.createIdentity({ userId: created.id, issuer: cfg.issuer, subject: claims.sub, email });
    if (cfg.defaultRoleId && cfg.defaultRoleId !== db.SYSTEM_ROLE_IDS.PLATFORM_ADMIN) {
      try { await db.assignPlatformRole(created.id, cfg.defaultRoleId); } catch { /* the role was deleted since: the account has none */ }
    }
    return { user: await db.findUserById(created.id), newUser: true, linked: false, returnTo: flow.returnTo };
  }

  return { begin, complete, discovery, jwks, clientSecret, redirectUri, safeReturn, clearCaches: () => { discoveries.clear(); jwks.clear(); } };
}

module.exports = { createOidcService, safeReturn };
