# Spectoflow 1.0 — redesign plan

Source: two review rounds with the owner (2026-11-12). Round 1 report: https://claude.ai/artifact/AjoEceaBJjM96KQ2e6sYyL
(decisions d01–d15), round 2: https://claude.ai/artifact/VktfkUDxjHeHknsMDsswBB (decisions r01–r14). This file is
the single implementation plan; `docs/DECISIONS.md` D80 records the decisions.

## Target in one sentence

One person, on their own machine, goes from a vague idea ("a budget app for my household") to a running, verified
application, asked the right questions on the way — and the same engine scales to a team server in Docker.

## Settled decisions (summary)

| Topic | Decision |
|---|---|
| Install | `init` installs **Core** by default; profiles/modules for the rest (d01). Five commands `/sf`, `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check` for every agent (d02). |
| Workflow | **Declarative graph in `workflow.md`**, one engine (`lib/flow/`) called by the agent (`spectoflow next`), the dashboard and the server; read-only graph view in the dashboard (d03, r03). Adaptive by default, skipped steps announced (d04). |
| Clarification | One question at a time; decision ledger (`D-001…` in the spec); hidden coverage rubric; consistency check on every answer; soft cap ≈7 then recorded assumptions (r01). |
| Stack for a new project | Never a fixed stack: ask about usage context (who, where it runs), then **propose the best stack for that context** and let the user override (r02). |
| Modes | Two axes behind presets — autonomy (guided / assisted / autonomous / **YOLO**) × rigor (prototype / product / critical). YOLO = no questions once launched; confirmed at activation, user may give initial specs first (r04, r05). Autonomous stops at brief validation + policy gates (r05). |
| Agent permissions | Derived from the autonomy mode **and** the step (read / build / deliver profiles); YOLO = full trust inside the isolated worktree (r07). |
| Project context | **No new file**: the factual project card (stack, run/test/build commands, modules, deploy) becomes a code-maintained section of the existing project memory `.spectoflow/memory.md` (see D80). |
| Delivery | Local Docker → remote VPS over SSH → platforms (Coolify, Dokploy, Vercel, clouds) as modules (r06). |
| Agents | First rank: Claude Code + Codex, then OpenCode + Antigravity; others best effort (r09). Amazon Q removed (superseded by Kiro). |
| Agent accounts | Subscription login **or** API key for every agent, local and server, with a short vendor-rules reminder + official link (d07). Team: a member adds an account in their settings and may share it on a project; members use the shared account or their own; a project admin may forbid personal accounts (governance) (r08). |
| Repos | GitHub (manifest-created App) + GitLab (admin-pasted OAuth app) from the start, "Connect" button, repo picker, token fallback (d11). Commits as the app, member as co-author (r10). |
| Hosting | Shared hosting/cPanel dropped. Node on a machine (solo, with the existing remote access through the online relay) or Docker (team) (d14, r11). |
| Dashboard | Reduced core, the rest as opt-in modules (r12). |
| Licence | Everything MIT, no telemetry (r13). |
| Team server | Two-stage isolation (d05), specs/plans in git + execution in DB (d06), Org → Space → Project (d08), remote runs on a member's machine off by default (d09), internal cost accounting + optional gateway (d10), Jira import first (d12), OIDC (d13). |

## Phases (order r14 = A)

Each phase ends with: tests green, `docs/DECISIONS.md` updated, a version bump, a commit.

0. **Hardening** — security findings of the round-1 audit, dependency upgrades, CI on every PR, removal of the
   cPanel guide and the HTTP long-poll transport. → 0.35.0 / server 0.4.0
1. **Measurement** — reference scenarios (greenfield budget app with a simulated user, brownfield "add login",
   bugfix, contradictory request) runnable against Claude Code and Codex; capture real usage (tokens/cost) from
   `--output-format json` / `codex exec --json`. Nightly/manual, not per PR.
2. **Simple core** — light `init` + profiles/modules, five commands for every agent, project card in memory,
   clarification ledger + rubric + consistency check, slimmer `SPECTOFLOW.md`, per-viewer prefs out of the
   committed `config.json`.
3. **Graph engine** — annotations (`needs`, `when`, `required`, `gate`, `check`, `on-reject`, `max`), engine with
   persisted run state + JSONL log, `spectoflow next`, modes/presets incl. YOLO, step hand-off summaries,
   resume after interruption, backward compatible with existing `workflow.md`.
4. **Local delivery** — permission profiles per mode × step in the agent registry, `deploy` skill, Docker build +
   `compose up --wait` + health check + Playwright smoke test, environments in config.
5. **Studio** — structured questions with options in the dashboard (awaiting-answer state, session resume for
   first-rank agents), graph view, Costs tab, reduced core + modules.
6. **Team, first tier** — runner image with agents, Connections screen + vault, account sharing per project,
   GitHub + GitLab, actor identity, audit log, fine permissions, remote deploy. → **6a shipped** (Connections screen + vault,
   agent accounts shared per project, actor identity, audit log, fine permissions; D85, 0.40.0 / server 0.5.0); 6b = runner
   image, GitHub + GitLab, remote deploy. → **6b shipped** (GitHub App by manifest + GitLab OAuth + token fallback, commits as the app
   with the member as co-author, the runner image, `deliver.run` online behind `project.deliver`; D86, 0.41.0 / server 0.6.0).
7. **Governance & enterprise** — policies, enforced budgets, per-run sandbox, OIDC, Jira import, platform deploy
   modules. → **7a shipped** (machine-checked policy in `policy.md`, enforced budgets locally and on the team server, a per-run sandbox;
   D87, 0.42.0 / server 0.7.0); 7b = OIDC, Jira import, platform deploy modules. → **7b shipped** (governance for an agent that drives
   `next` / `done` itself; OpenID Connect sign-in with a break-glass administrator; `spectoflow import jira`; Coolify, Dokploy and Vercel as opt-in modules;
   D88, 0.43.0 / server 0.8.0).
8. **1.0** — stabilisation, docs, compatibility guarantees. → **8a shipped** (the promise run for real with Claude Code on the four reference scenarios, what broke fixed:
   a new project builds, the agent enters through `spectoflow next`, a local delivery is not a policy gate, `target` prepares the run; `docs/eval-1.0.md`, D89, 0.44.0). → **8b shipped** (a person can approve a policy gate for a run their agent started — dashboard button or their own terminal; `next` announces what it skips; upgrade-compatibility tests against five generations of real installs and `docs/compatibility.md`; README, ARCHITECTURE, ROADMAP, `docs/migration-1.0.md`, CHANGELOG; `demo/` refreshed; **1.0.0-rc.1** / server 1.0.0-rc.1, nothing published; D90).

## Phase 0 — detail

Local package (`lib/`):
- C1 `files.js`: normalise the path before the `EXEC_CONFIG` / `.git` checks (`./.git/hooks/x` bypass).
- C2 remote `project.write` → code execution: remote callers cannot choose a non-default runner, and `run.start`
  from a remote caller is gated (off unless the machine opted the project in — d09).
- E1 XSS in `mdLite` (`public/app.js`): escape before formatting, safe links only (`https?:`, relative).
- E2 write through a symlink (`files.js`): refuse when the resolved real path leaves the root or the target is a
  symlink.
- M2 `brain_learn` auto-confirm for remote-started runs; M3 `orchestrate.approve` remote; M4 clickjacking
  (`X-Frame-Options: DENY` + CSP `frame-ancestors 'none'` on the hub); M6 manifest path traversal in `update.js`;
  M7 `dashboard login` refuses plain `http://` except localhost.
- Concurrency guard on `run.start` per group; `runtime.json` write lock.

Server (`server/`):
- Relay response spoofing: a `reply` frame is accepted only from the machine the request was sent to.
- First signup: no automatic Platform Admin when signup is open; bootstrap admin through `node cli.js admin
  create` (or the first signup only when `SIGNUP=closed` was never changed and no user exists *and*
  `--bootstrap` is set) — choose the simplest safe variant and document it.
- Self-promotion through project sharing; `manage_users` cannot grant platform admin.
- Revoked sessions/tokens close live connections; body size limits; rate limits on auth routes; security headers;
  argon2 timing-safe login (no user enumeration).
- `npm audit` high findings: upgrade `nodemailer`, `@fastify/static`, `fastify`.
- Remove long-poll transport (server + `lib/dashboard/connector.js`) and `server/docs/deploy-cpanel.md`.

CI: `.github/workflows/ci.yml` — root `npm test` + `server` tests on push/PR, Node 22 and 24.
