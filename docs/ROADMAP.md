# Roadmap

What spectoflow is for, what is next after 1.0, and — just as important — what it deliberately won't become.

## The principle: simple, no ceremony

Spec-driven frameworks tend to grow heavy: mandatory phases, stacks of templates, commands to learn, documents that exist to feed other
documents. spectoflow's promise is the opposite. You talk to your agent in plain language; the framework asks the questions that matter
one at a time, picks the right amount of process for the request, keeps its artifacts as plain markdown you own, and shows everything live.

Every item below is judged against that: it ships only if it removes work or risk for the user, it stays optional when it adds a concept,
and it never adds a mandatory step, a new file to maintain by hand, or a command you must remember.

## Where things stand (1.0.0-rc.1)

The redesign planned in `docs/refonte-1.0-plan.md` is built (phases 0–8; the rationale is `docs/DECISIONS.md` D80–D90). One person, on
their own machine, goes from a vague idea to a running, verified application: asked adaptive questions, a stack proposed for where it
will run, spec → plan → code → tests → review → a Docker image delivered and health-checked locally — and the same engine, plus a
dashboard, scales to a team server (accounts, roles, shared agent accounts in a vault, GitHub/GitLab repositories, a runner image,
budgets, audit, OIDC). What 1.0 promises to keep stable is in `docs/compatibility.md`.

What the real runs showed, honestly (`docs/eval-1.0.md`): with Claude Code the promise held on the four reference scenarios — the
greenfield one delivered and re-delivered in five minutes for about a dollar — but it is **one real run per configuration**, not a
statistic; Codex, OpenCode and the other agents were not run end to end; the team server's repository and runner paths were tested against
scripted providers, not a live GitHub or GitLab.

## After 1.0

Ordered by what most limits someone today. Sizes are rough: S (days), M (a week or two), L (more). Each comes from a "known limit" written
down in `docs/DECISIONS.md` (D84–D90) — nothing here is new ambition.

### 1. Closing what the 1.0 runs left open
- **Questions asked one at a time, every time** (M). The skill says never to bundle; a model still does sometimes (an approval and a
  choice in one turn). Measure it over many runs per agent, then tighten the skill or add a check in `done` / the ask protocol.
- **More than one real run per scenario, and the other agents** (M). Codex first (it could not be run: no model its account accepts), then
  OpenCode and Antigravity. Report a rate, not an anecdote.
- **A long-running server under the agent's permission profile** (M). Today an agent cannot start a dev server, so "the page works in a
  browser" is never verified before delivery — only the health URL and one HTTP 200.
- **A human approval from inside the agent's own chat** (M). Today a policy gate is approved in the dashboard or a terminal window of the
  user's own — a `!` command inside Claude Code or Codex has no terminal (D90). A host-side confirmation (a Claude Code hook that forces
  its own permission prompt, the Codex approval flow) would make it one step shorter without letting the agent approve itself.
- **Terminal questions recorded by the agent's own hook, not by the agent** (S–M, D93). Today the agent calls `spectoflow ask` before and after its native question tool; a forgetful agent leaves the dashboard blind. Claude Code can do it with no cooperation: a `PreToolUse` hook on `AskUserQuestion` that only RECORDS the
  question (no decision, so the terminal prompt stays) and a `PostToolUse` hook that records the answer — wired into the user's `.claude/settings.json` on request (`spectoflow hooks install claude`). Codex, Gemini, Kimi and OpenCode have no hook that sees the question tool; their sync stays agent-driven.
- **A hard guarantee for an agent that drives `spectoflow next` itself** (L). Without a process that owns the agent, spectoflow checks at
  the two moments it is called; stopping an agent mid-step, metering a session, resisting one that deliberately cheats needs the
  dashboard's runner, the sandbox, or a git hook / CI on the repository. A shipped git hook and a CI check are the cheap half (S).

### 2. The team server, hardened
- **Session expiry and back-channel logout** (M). Sessions have no `expires_at`; removing someone at the identity provider does not end their
  open sessions, and an administrator has no button to revoke them. Add an idle/absolute expiry, OIDC back-channel logout, and an
  admin-side revoke.
- **Group → role mapping and more than one OIDC provider** (M). One provider per instance today, no mapping of identity-provider groups to
  platform or project roles, default role only.
- **MySQL and PostgreSQL migration tests** (S–M). Every migration is tested on SQLite; `0011`–`0014` have not been run against the other two
  drivers in CI. Add a CI matrix with real databases (the team deployment target is MySQL).
- **A real GitHub App, GitLab and Keycloak/Entra/Okta in the loop** (M). The repository flows and the SSO were exercised against scripted
  providers (and Keycloak for SSO); each real provider has particularities the settings exist for but nobody has tried.
- **Dashboard "started by"** (S). The server records who started a run (`startedBy`), but the shared dashboard does not show it yet.
- **Environment files per service in the Docker compose stack** (S). Caddy and MySQL both receive the whole `server/.env`; one file to fill
  in was the simple choice, splitting it shrinks the blast radius.
- **A project's group is one value per project** (S). On a multi-member project the last person to set a group imposes it on everyone.

### 3. Specs you can trust
- `spectoflow validate`: spec ↔ plan ↔ tasks consistency, JSON output for CI (M).
- Acceptance criteria in a light WHEN/THEN form, linked to tasks and tests, coverage shown in the dashboard (M).
- Onboarding an existing codebase into the project memory (M).

### 4. Integrations
- GitHub Issues → task, then Linear; Jira Data Center and the legacy "Epic Link" field (the importer reads Jira Cloud's `parent` only) (M).
- A team version of the Jira import (it hands a member the owner's Jira account: needs its own decision) (L).
- Scheduled runs — nightly tests, weekly drift audit (S–M).
- Windows: agent CLIs installed as `.cmd` shims, and a Windows CI job (M). `cmd.exe` would expose the prompt to shell interpretation, so
  this needs a real design, not a flag.
- Real accounts for the deploy platforms (Coolify, Dokploy, Vercel, Netlify, Cloudflare Pages, Render) in a smoke test (S): they are tested against a fake platform and a
  fake CLI.

## What we deliberately don't do

- **No mandatory ceremony.** No required phase, template, or document for a quick change. The router decides; the user can always override.
- **No framework-specific vocabulary to learn** (constitutions, story shards, personas-as-rituals). Concepts from other frameworks come in
  only as plain, optional files — e.g. project principles would live in the project memory, not in a new artifact type.
- **No command zoo.** A handful of CLI commands; everything else is plain language to the agent or a click in the dashboard.
- **No lock-in.** Markdown in your repo, any of 13 agents, the dashboard reads your files — delete spectoflow and your specs and plans are
  still just markdown.
- **No hidden automation.** The agent enables workflow steps only when you allowed it; it never disables one, never records something you
  can't see and edit, never runs a custom command you didn't allow, and never approves a policy gate for you.
- **No telemetry.** Everything is MIT and local; the only thing that leaves your machine is what you publish to a server you chose.
- **No pretending a check is a guarantee.** Where only a process that owns the agent can enforce something, the docs say so instead of
  claiming it.
