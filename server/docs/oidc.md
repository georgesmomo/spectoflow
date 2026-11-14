# Single sign-on (OpenID Connect)

The team server can sign people in with any standard **OpenID Connect** provider: Google Workspace, Microsoft Entra ID, Okta, Keycloak,
GitLab, Auth0, Authentik, Zitadel… Configure it once, from the **Single sign-on** page (`/admin/sso`) or `PUT /api/admin/oidc`.

What you need first:

- `BASE_URL` set to the server's public **https** address. The redirect URI given to the provider is built from it, never from a request's
  `Host` header.
- `SPECTOFLOW_VAULT_KEY` set (see the main README, "Vault") if your provider gives a client secret: it is stored sealed, shown to nobody,
  and never returned by an API. Without a vault key the server refuses to store it (a public client that relies on PKCE alone needs none).
- Someone with the platform permission **`platform.manage_sso`** (Platform Admin by default).

## At the provider

Create an **OIDC web application** (a "confidential client" with a secret, or a public client with PKCE only) and register this redirect URI,
exactly (the page shows it):

```
<BASE_URL>/auth/oidc/callback
```

Give it the scopes `openid email profile`, and note the **issuer URL** — exactly as the provider publishes it, a trailing slash included
(the server compares it character for character with the `issuer` of the provider's discovery document and with the `iss` of every ID
token):

| Provider | Issuer URL |
|---|---|
| Google Workspace / Google | `https://accounts.google.com` |
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant id>/v2.0` |
| Okta | `https://<your-org>.okta.com` (or `…/oauth2/default`) |
| Keycloak | `https://<host>/realms/<realm>` |
| GitLab (gitlab.com or self-managed) | `https://gitlab.com` |
| Auth0 | `https://<tenant>.auth0.com/` (with the slash) |

These are the usual shapes; the page's **Check the provider** button reads `<issuer>/.well-known/openid-configuration` and says what it found
(its signing algorithms, token endpoint authentication methods) before anything is saved. The provider must offer the authorization code
flow, PKCE with `S256`, and sign ID tokens with **RS256** or **ES256** (every provider listed does; HS256 and `none` are refused on purpose).

## What you set

| Setting | Meaning |
|---|---|
| Turn single sign-on on | Shows the provider's button on the login page. |
| Issuer, client id, client secret | From the provider. The secret is sealed in the vault. "Client authentication" is chosen from what the provider supports (`client_secret_basic`, `client_secret_post`, or `none` for a public client). |
| Allowed e-mail domains | Plain domains (`example.com`), matched exactly (`sub.example.com` is not `example.com`). **Required to create accounts.** When set, it also limits who is linked, and removing a domain closes it for people already linked. |
| Create an account on first sign-in | Auto-provisioning, for people from the allowed domains. The new account has no password anyone knows and the **default platform role** you pick (never Platform Admin). Independent of the *signup mode*: a closed sign-up page does not stop single sign-on from creating accounts, the domains do. |
| Link to an existing account | When someone signs in through the provider and an account with the same e-mail exists, link them — **only if the provider says the e-mail is verified** (`email_verified` is `true`). Off by default. |
| Create accounts from unverified e-mails | For providers that do not send `email_verified` (Microsoft Entra often does not). Used to **create** accounts only, never to link an existing one, and needs allowed domains. Only turn it on for a provider whose users are all yours. |
| Single sign-on only | Turns password sign-in, sign-up and password reset off. See below. |

## How a sign-in goes

1. `GET /auth/oidc/start`: the server reads the provider's discovery document (cached for an hour), makes a one-time `state`, a `nonce` and
   a PKCE verifier (kept server-side for ten minutes; only the hash of the state is stored), puts a random value in an HttpOnly
   `spf_oidc` cookie that ties the sign-in to **this browser**, and redirects to the provider.
2. The provider authenticates the person and sends the browser to `/auth/oidc/callback?code=…&state=…`.
3. The server checks that the state exists, is unused, unexpired and belongs to the browser holding the cookie (a callback URL planted in
   someone else's browser finds no cookie and fails), exchanges the code at the token endpoint with the PKCE verifier and the client's
   authentication, and **validates the ID token** (OpenID Connect Core 1.0 §3.1.3.7): the signature against the provider's JWKS (RS256 or
   ES256, key chosen by `kid`; keys carried inside the token are never used; the key set is cached as the provider says, 5 minutes to
   24 hours, and read again — at most once a minute — when a token names an unknown key, which is how a rotation is picked up); `iss`
   equal to the configured issuer; `aud` containing the client id (and `azp` equal to it when there are several audiences); `exp`, `iat`,
   `nbf` with 60 seconds of clock skew; `nonce` equal to the one this sign-in sent; a non-empty `sub`; `at_hash` when present.
4. The person is resolved to an account: an identity already linked to `(issuer, sub)` → that account (the `sub`, not the e-mail,
   identifies a person: an e-mail can change hands); else the domain check, then link-or-create as configured. When an e-mail is missing
   from the ID token, the UserInfo endpoint is asked (its `sub` must match).
5. A session starts exactly like a password sign-in, and the browser lands on the page it asked for (a local path only).

Every failure ends on the login page with one of a fixed set of messages (nothing the provider says is echoed back) and an
`auth.oidc_failed` entry in the audit log carrying the reason, never a token. Successful sign-ins are `auth.oidc_login`
(plus `auth.oidc_provisioned` or `auth.oidc_linked`); the configuration is `oidc.config_set` / `oidc.config_removed`.

**A security detail worth knowing.** Anyone can sign up with someone else's e-mail address before that person ever comes (the address is
verified by mail only afterwards). When single sign-on links an account whose own e-mail was **never verified**, the account's password is
thrown away and its sessions are closed first: whoever set that password is not the person the provider just identified.

## Single sign-on only, and the break-glass administrator

With **Single sign-on only** on, `POST /login` accepts a password for the *break-glass administrator* alone, sign-up is closed, and password
reset mails are not sent to anyone else. For everyone else the refusal is the same `401 Incorrect email or password` as for a wrong password
(the response says nothing about which accounts exist or which password was right; the audit log records `ssoOnly`). The login page hides the
password form and keeps a small *Administrator sign-in* link (`/login?breakglass=1`).

The server refuses to save "Single sign-on only" until a break-glass administrator exists — it is the way back in when the provider is down:

```
node cli.js admin break-glass --email=root@example.com          # must already be a Platform Admin
node cli.js admin break-glass --email=root@example.com --off    # refused while it is the last one and SSO only is on
```

Keep that account's password offline, and sign in with it only when you must: its sign-ins are audited (`breakGlass: true`).

## Limits, said plainly

- **Removing someone at the provider stops new sign-ins, not existing sessions.** Sessions here have no expiry other than being revoked
  (30-day cookie, no back-channel logout), and there is no administrator button yet to revoke someone else's sessions. To cut someone off
  at once, take them out of the provider and revoke their sessions in the database (`sessions.revoked_at`); the allowed domains are checked
  on every sign-in, but an open session keeps working.
- One provider per instance.
- The server does not map provider groups or claims to roles: new accounts get the one default platform role; project roles come from sharing,
  as before.
- Only the authorization code flow with `RS256` / `ES256`. Providers that can only sign with HS256 or `none` are refused when you save.
- The provider's endpoints are fetched by the server over https (http only for `localhost` under `--insecure-dev`), without following
  redirects, with a 10-second timeout and a 1 MB cap. The issuer is set by a Platform Admin, who is trusted with it: there is no
  protection against a provider URL pointing at an internal address.
- Verified against the specifications and a local test provider with real RSA and EC keys. **Not run against a real Google, Entra, Okta,
  Keycloak or GitLab** from the test suite — each has quirks (Entra's missing `email_verified`, Auth0's trailing-slash issuer) that the
  settings above are there for; try yours with the **Check the provider** button and a test account before turning "Single sign-on only" on.
