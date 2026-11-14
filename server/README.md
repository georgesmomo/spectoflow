# spectoflow server

The relay for spectoflow's online dashboard (sub-project C1 — see
`../docs/online-dashboard-connector-design.md`). A separate application from the `spectoflow` npm
package: it has real dependencies (Fastify, Knex, a database driver), lives in this repo for a shared
front-end and protocol, and is deployed on its own.

## Requirements

- Node ≥ 22
- A database: SQLite (bundled, fine for a single-owner deployment), MySQL (the default target), or
  PostgreSQL.

## Quick start (SQLite, local)

```bash
cd server
npm install
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js migrate
BASE_URL=http://localhost:3000 DATABASE_URL=sqlite:./data/spectoflow.db PORT=3000 node src/index.js
```

Real accounts, not a shared key: open `http://localhost:3000/signup` (or `POST /signup`) and create
an account, sign in at `/login`. Nobody is Platform Admin yet on a real instance — make the first one
explicitly (the first signup is **not** promoted automatically, so whoever finds a fresh public
instance first doesn't own it):

```bash
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js admin create --email="you@example.com"
# asks for a password (hidden); in a script: ... --email=you@example.com --password-stdin < pw.txt
```

It creates the account, or promotes it if it already exists. Under `--insecure-dev` (local only) the
first signup still becomes Platform Admin automatically.

Then create a machine token for the computer running your spectoflow project, either from the
**Account page** (`/account`, once signed in — "Create token" under Machine tokens) or from the
command line (requires the account to already exist — created via `/signup` first):

```bash
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js token create --name="my laptop" --owner-email="you@example.com"
# copy the printed spf_... token
```

Then, from a spectoflow project on that same machine:

```bash
spectoflow dashboard login --url=http://localhost:3000 --token=spf_... --name="my laptop"
spectoflow dashboard publish
```

For a quick local check with no real domain and no email sending at all: `node src/index.js
--insecure-dev` (binds 127.0.0.1 only, `BASE_URL` defaults to `http://127.0.0.1:<PORT>`, emails are
logged to the console instead of sent — never use this on a reachable host).

## MySQL (the default deployment target)

```bash
DATABASE_URL=mysql://spectoflow:password@localhost/spectoflow node cli.js migrate
```

## PostgreSQL

```bash
DATABASE_URL=postgres://spectoflow:password@localhost/spectoflow node cli.js migrate
```

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `mysql://spectoflow:spectoflow@localhost/spectoflow` | `mysql://…`, `postgres://…`, or `sqlite:<path>`/`sqlite::memory:` |
| `BASE_URL` | *(required unless `--insecure-dev`)* | The public origin this server is reached at (e.g. `https://dashboard.example.com`, no trailing slash) — used to build every link this server emails out (email verification, password reset, project invitations). Never derived from a request's `Host` header, which an attacker controls. |
| `PORT` | `3000` | HTTP port |
| `TRUST_PROXY` | unset | set `1` behind a TLS-terminating reverse proxy |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | unset | outbound mail (verification/reset/invitation emails); with `--insecure-dev` and no `SMTP_HOST`, emails are logged to the console instead of sent |
| `SPECTOFLOW_GITHUB_WEB_URL` / `SPECTOFLOW_GITHUB_API_URL` | `https://github.com` / `https://api.github.com` | only for GitHub Enterprise Server (never tried against a real one) |
| `SPECTOFLOW_VAULT_KEY` | unset | the master key that seals the agent API keys, repository tokens and the GitHub App's key members and admins store (32 random bytes, base64: `node cli.js vault key`). Unset: the server runs, but nobody can store an API key (subscription logins still work). A malformed value refuses to boot. `--insecure-dev` without one makes an ephemeral key (what it seals does not survive a restart) and says so. See "Vault" below. |

There is no `SPECTOFLOW_ACCESS_KEY` or `SESSION_SECRET` — those belonged to C1's original
single-shared-key auth, since replaced entirely by real per-user accounts and per-device sessions
(C2). A session is just a random token looked up by its hash in the database; nothing is signed and
there is no shared secret to rotate or lose.

## Reverse proxy (Caddy example, for TLS)

```
dashboard.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Caddy obtains and renews the certificate automatically; the server itself always speaks plain HTTP.
Set `BASE_URL=https://dashboard.example.com` and `TRUST_PROXY=1` alongside it.

## Accounts and machine tokens

Accounts are real: create one at `/signup` (or `POST /signup`), sign in at `/login`. The first
Platform Admin is created from the command line, never by signing up first: `node cli.js admin create
--email=…` (see Quick start; only `--insecure-dev` promotes the first signup automatically). A Platform
Admin uses `/admin` — signup mode, every account, promote/demote. Signup mode (`open` / `invite_only` /
`disabled`) is managed there too.

Every machine (a computer running `spectoflow dashboard`) needs its own token, tied to the account
that owns it — created either from the account owner's own **Account page** (`/account`) or from the
command line, which requires that account to already exist:

```bash
node cli.js token create --name="a machine" --owner-email="you@example.com"   # prints the token once
node cli.js token list
node cli.js token revoke <machine-id>
```

Project sharing (inviting other accounts onto a project, with roles/permissions) is done from the
dashboard itself once a project is published, or via `/api/projects/:id/invite`; see
`../docs/online-dashboard-accounts-design.md`.

**Give write access only to people you trust.** A member who can write to a project can launch agents on the
owner's machine. What they can't do: edit the files that make tools run commands on their own (`config.json`,
hooks, MCP and editor configs — refused online), allow a custom agent command (local only), or touch the owner's
second brain.

## Agent accounts and the Connections screen

Every agent (Claude Code, Codex, …) can run on a member's own credentials. Each member keeps their accounts at
**`/connections`** (linked from `/projects` and `/account`), of two kinds:

- **API key** — the member pastes it once; it is sealed in the vault, shown afterwards only as `…abcd` plus a short
  fingerprint, and never returned by any API. Supported for the agents whose API-key variable was checked against the
  vendor's own documentation: Claude Code (`ANTHROPIC_API_KEY`), Codex (`CODEX_API_KEY`), Cursor (`CURSOR_API_KEY`),
  Gemini CLI (`GEMINI_API_KEY`). For the others a subscription login can be declared, not a key.
- **Subscription login** — the member signs in to the agent's official CLI **themselves, on their machine**; the server only
  records that the login exists, on which machine, and who may use it. spectoflow never collects or relays a subscription
  token (Anthropic's terms forbid it). Declaring one shows a short vendor-rules reminder with the official link, and sharing it
  on a project asks the member to acknowledge it. A subscription login lives on one machine: it can only be shared on a project
  that runs on that machine.

A member holding `project.use_shared_accounts` (Editors, Admins, Owners) may **share** one of their accounts on a project; members
then use the shared account or their own. Under **Forbid personal accounts** (a switch for `project.manage_accounts`: Owner and
Admin), only shared accounts may run agents, and a run with none available is refused with a message saying so.

Which account a run uses: the member's saved choice for the project, otherwise their own account for the project's agent, otherwise
a shared one, otherwise — when personal accounts are not forbidden — whatever the agent's CLI on that machine is already signed
into (nothing is recorded). For an API key the server decrypts it only when the run starts and sends it over the machine's
authenticated WebSocket to **that machine only**; the local hub puts it in that one agent process's environment, never on disk or
in a log, and the browser never sees it. The machine still decides whether it accepts runs from the online dashboard at all
(`remoteRuns` in its `config.json`, off by default). Note that an agent with a shell tool can read its own environment: the key is
the agent's credential for that run.

## Repositories (GitHub and GitLab) and the runner

The **Repositories** section of `/connections` connects GitHub and GitLab. A Platform Admin (`platform.manage_integrations`) sets each up
once: for GitHub, **one click** creates a GitHub App for this instance (the server builds the App's manifest from `BASE_URL`, GitHub asks
for confirmation, and the App's keys are sealed in the vault); for GitLab, the admin pastes the id and secret of an OAuth application
(scope `api`, redirect URI `<BASE_URL>/connect/gitlab/callback`). Members then click **Connect** (an OAuth sign-in with state and PKCE),
browse a **repository picker**, and **link** a repository to a project, or paste an access token instead. With a repository linked, a
finished task becomes a **pull request / merge request**: the work is squashed into one commit authored by the app with the member as
`Co-authored-by`, pushed to `spectoflow/<task-id>` only, and the server opens the PR through the provider's API. Tokens are minted when
a call needs them, handed to one machine for one git operation, and never stored or shown. Step by step, with what was checked and what
was not: **[`docs/repositories.md`](docs/repositories.md)**.

**Single sign-on (0.8.0, tried against a real Keycloak in 0.8.1).** Sign people in with any OpenID Connect provider (Google Workspace, Microsoft Entra, Okta, Keycloak, GitLab…) from
the **Single sign-on** page (`/admin/sso`, permission `platform.manage_sso`): authorization code + PKCE + state + nonce, the ID token validated
with Node's own crypto (RS256 / ES256 from the provider's JWKS), allowed e-mail domains, auto-provisioning, linking an existing account only by a
verified e-mail, "SSO only" with a break-glass administrator (`node cli.js admin break-glass --email=…`), every sign-in audited. Setup, what is
checked, and the limits: **[`docs/oidc.md`](docs/oidc.md)** (run for real against Keycloak 26 in 0.8.1, with a step-by-step Keycloak recipe).

The **runner** is an optional container (`runner/Dockerfile`, the `runner` profile of `docker-compose.yml`) with git, the spectoflow CLI,
Claude Code and Codex, that connects to this server with a machine token and hosts projects: the server asks it to clone a linked
repository, members work on it from the online dashboard, and it can deploy over ssh. Setup, the agents' sign-in (done by the operator
inside the container; spectoflow never handles that token), and the security notes: **[`docs/runner.md`](docs/runner.md)**.

## Vault

```bash
node cli.js vault key                       # a fresh key — put it in SPECTOFLOW_VAULT_KEY
node cli.js vault status                    # which key the environment holds; how many stored secrets it opens
SPECTOFLOW_VAULT_KEY=<current> node cli.js vault rotate --generate    # or SPECTOFLOW_VAULT_KEY_NEW=<new>
```

Secrets are encrypted with AES-256-GCM. Each envelope names the key that sealed it and is bound to its own record, so a ciphertext
copied to another account, or damaged, is refused rather than decrypted. Keep the key out of database backups — that separation is
what the vault is for — and back it up somewhere else: without it the stored keys are gone (members re-add them). **Rotation**
re-seals every secret in one transaction (all or nothing; one that cannot be opened with the current key aborts it): stop the
server, rotate, set `SPECTOFLOW_VAULT_KEY` to the new key, start it. With Docker, `docker-compose.yml` reads `server/vault.env` for the
`server` service alone (MySQL and Caddy read all of `server/.env`, so the key is better kept out of it):
`echo "SPECTOFLOW_VAULT_KEY=$(node cli.js vault key)" > server/vault.env && chmod 600 server/vault.env` (Compose 2.24+).

## Audit log

Every sign-in (and failed one), sign-out, password change or reset, session and machine-token change, role and sharing change,
invitation, agent-account change, project policy change, vault rotation, and every operation that **writes or starts an agent**
through the relay is recorded with the actor (user id), the project, a target, and a few harmless facts. Never a prompt, a file's
content, a password or a key: details go through a redactor, the client address is kept as a salted hash. Owners and Admins
(`project.view_audit`) read a project's log at **`/projects/:id/audit`** or `GET /api/projects/:id/audit?limit=50&before=<id>&action=<prefix>`;
whoever manages accounts reads the platform-wide one at `GET /api/admin/audit`. On the machine, each run started from the online
dashboard records `startedBy` (the user id) and the account's id and kind in `runtime.json`.

## Project permissions

`project.run_agents` (start agents) is now separate from `project.write` (edit tasks and files); migration `0011` keeps existing
roles working (whoever could write can still run agents). New: `project.use_shared_accounts`, `project.manage_accounts`,
`project.view_audit`, `project.deliver` (deliver from the online dashboard: **active since 0.6.0**) and `project.manage_budgets` (0.7.0, migration `0013`: Owner and Admin, and any custom role that could manage both settings and members). Defaults: Owner and Admin hold all
of them, an Editor holds `run_agents` and `use_shared_accounts`, a Viewer none. The platform permission `platform.manage_integrations`
(Platform Admin) sets GitHub and GitLab up.

## Budgets

Project admins (`project.manage_budgets`: Owner and Admin) set what agent runs on a project may spend — per run, per UTC day and month, in
USD and tokens — for the project and, inside it, for each **shared agent account**, at **`/projects/:id/budgets`** or
`GET|PUT /api/projects/:id/budgets` (every member may read; every change is audited as `budget.set` / `budget.remove`). The ledger is what
the machines report back: each finished run's usage (its `run-end` event, and the run records of every snapshot — one row per run, never
counted twice; who started it and on which account stays on the server and is not sent to browsers). A run that would start over a
ceiling is refused with **402** (`budget-exceeded: …`, audited as `run.refused`) — before any key is decrypted; so is approving a gate that
would let the next step's agent run. The op frame sent to the machine carries what is left (`budget: { perRunUsd, remainingUsd,
remainingTokens }`), which the machine turns into a cap: an agent that crosses it is stopped mid-run. A cost counts as the agent reported it
(a run stopped before it could report counts with an estimate). A machine that was offline reports a run when it reconnects (its snapshot).
`project.read` carries `serverBudget` (limits and what was spent) for the shared dashboard's Costs tab.

## Delivering from the online dashboard

A member with `project.deliver` presses **Deliver** on an environment in the project's Delivery section. The relay carries the operation
(audited as `op.deliver.run`, with the actor and the environment); the **machine** decides what may run: only when its owner allowed
remote runs (`remoteRuns`), only for a **named** environment, and only for an `ssh` environment (or `compose` on a team runner). The deploy
uses the machine's own ssh keys; the result, with who started it, shows in the Delivery section.

## Deployment

**[`docs/deploy-vps.md`](docs/deploy-vps.md)** — Docker + Caddy on a VPS, with automatic HTTPS via
Let's Encrypt. The server needs a host where you control the whole machine: it holds long-lived
WebSocket connections, which shared hosting (cPanel and the like) doesn't support, and the HTTP
long-poll fallback that used to cater to it was removed in 0.4.0.

Cross-account project sharing and roles landed in C2 (see
`../docs/online-dashboard-accounts-design.md`).
