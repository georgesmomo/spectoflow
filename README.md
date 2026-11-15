<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/georgesmomo/spectoflow/main/logo-spectoflow-white.png">
    <img src="https://raw.githubusercontent.com/georgesmomo/spectoflow/main/logo-spectoflow.png" alt="spectoflow" width="112">
  </picture>
</p>

<h1 align="center">spectoflow</h1>

<p align="center"><em>Say what you want. Your coding agent asks the right questions, builds it, tests it, and delivers it — with a dashboard to watch and a team server when you are more than one.</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/spectoflow"><img src="https://img.shields.io/npm/v/spectoflow.svg?color=e6a54b" alt="npm version"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22-5fb2cc" alt="node >= 22">
  <img src="https://img.shields.io/badge/dependencies-0-4caf72" alt="zero dependencies">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/georgesmomo/spectoflow/main/docs/screenshot-board.png" alt="spectoflow dashboard — Board overview" width="880">
</p>

spectoflow is a spec-driven development framework that works with **whichever coding agent you already use** (Claude Code, Codex, Cursor,
Gemini CLI, OpenCode… [13 of them](#supported-coding-agents)). You speak in plain language; it classifies the intent, asks what it needs to know
**one question at a time**, proposes a stack fitted to where the thing will run, then runs the spec → plan → code → tests → review → **delivery**
path — with the things that can be checked **checked by code**, not by the agent's word. Everything it writes is markdown you own.

- [Solo, in five minutes](#solo-in-five-minutes) · [What you stay in control of](#what-you-stay-in-control-of) · [Supported coding agents](#supported-coding-agents)
- [The dashboard](#the-dashboard) · [Delivery](#delivery) · [Memory](#memory)
- [For a team: the server](#for-a-team-the-server)
- [Install, update, CLI](#install-and-update) · [Compatibility](#compatibility-and-upgrading) · [Docs](#docs)

## Solo, in five minutes

```bash
npm install -g spectoflow            # 1.0.0-rc.1: npm install -g spectoflow@next
mkdir budget && cd budget
spectoflow init                      # light install, fitted to the folder; detects your agents; one first git commit (--no-commit to skip)
spectoflow dashboard                 # optional: http://localhost:4319 — watch it work
```

Then open your agent in that folder and say what you want:

> **I want a budget management app.**

What happens next is the whole point. This is a real run (Claude Code with Sonnet, an LLM playing a non-technical user, from
[`docs/eval-1.0.md`](docs/eval-1.0.md)):

1. **It asks, one question at a time, each with a recommendation.** *"Who uses it and where does it run?"* — recommendation: one household,
   on the home computer, nothing in the cloud. The user answered more than was asked (two phones, home wifi); it took that and did not ask again.
   *"What should the first version do?"* — a short scope, and what is left out for later (bank import, recurring bills…).
2. **It puts the stack to you in plain words**, with the reason, at the moment you sign off the spec: *"Node.js and SQLite, packaged in
   Docker — light, it starts by itself, one folder to back up."* Your "yes" is also the go-ahead to build. You can pick another stack.
3. **It builds, with no further question.** Plan, code, unit tests (written, and *run by spectoflow itself*, not reported by the agent), a
   self-review, a Dockerfile and compose file with a health check.
4. **It delivers.** `spectoflow deliver` builds the image, starts it, waits for it to be healthy, and checks that it answers — and a plain
   report says what was *not* verified ("nobody opened it on a phone").

That run asked 3 questions, wrote 18 tests, delivered a healthy container and took 5 minutes 22 seconds, for $1.06 of API usage. It is
**one run**: agents are not deterministic, and the same document says what still goes wrong (an agent that bundles two questions into one turn
now and then; no long-running server under the agent's permission profile, so "the page works in a browser" is never checked before delivery;
Codex and the other agents were not run end to end).

An existing project works too: *"add a login"* — it reads the code and the project memory first and asks only what they cannot answer, names
a contradiction with an earlier decision instead of silently following the last instruction, and fixes a bug through the same checked path.

**Slash commands, if you like them.** `/sf` (say anything), `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check`, in every agent that supports project
commands — otherwise just write "sf-spec …" in plain words.

## What you stay in control of

- **How much it asks.** Mode: `manual` (confirms each step) · `semi` (the default: confirms what is borderline and every Major change) ·
  `autopilot` (stops only for your sign-off and policy gates) · `yolo` (no questions once launched — recorded assumptions instead; confirmed when
  you switch it on, and only in an isolated, sandboxed copy of the project).
- **What it may never do without you.** `.spectoflow/policy.md` has a rules block the engine enforces in **every mode, yolo included**: ask for
  approval before delivering to a server, require a security review when a task touches auth or payments, forbid writing `.env*` or CI files,
  cap the number of files a run may change. A rule that cannot be read refuses the run — `spectoflow policy` checks it ahead of time.
- **Approving a gate is yours, not the agent's.** When a flow reaches a policy gate it stops and tells you, in these words: press **Approve**
  in the dashboard (a card in the chat and in the Workflow tab), or in a terminal window of your own run
  `cd <project> && spectoflow flow approve <step>`. The agent cannot do it for you — its shell has no terminal, and neither does a `!` command
  typed inside Claude Code or Codex (both were checked), so those are refused. Then tell the agent, and it carries on.
- **What it may spend.** Budgets per run, per day and per task, in USD or tokens (`config.json → budgets`, or the Costs tab): a run with no room
  does not start, and an agent that crosses its cap is stopped. Tokens are exact; Claude Code reports its cost only when a run ends, so during a
  run it is an estimate, marked as one.
- **What it runs.** A custom agent command in `config.json` runs only after you allow it once on this machine. A sandbox (Claude Code's, Codex's, or
  `docker run` with only the project mounted) contains yolo runs and runs started online when it can; otherwise yolo falls back to a narrower profile.
- **What it tells you.** When it skips steps it says so in one line ("Skipping Brainstorm and Analysis: small change."); when it switches a step
  on, it says why. It never turns a step off on its own, never records something you cannot see and edit, never approves a gate for you.

None of this is a guarantee against a *hostile* agent running as you: the checks stop honest mistakes and leave a trace, and where only a process
that owns the agent could enforce something, [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and the decisions say so.

## Supported coding agents

| Coding agent | Headless run | Docs |
|---|---|---|
| Claude Code | ✓ | [code.claude.com/docs/en/cli-reference](https://code.claude.com/docs/en/cli-reference) |
| Codex | ✓ | [developers.openai.com/codex/cli/reference](https://developers.openai.com/codex/cli/reference) |
| Cursor CLI | ✓ | [cursor.com/docs/cli/overview](https://cursor.com/docs/cli/overview) |
| Gemini CLI | ✓ | [github.com/google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli) |
| OpenCode | ✓ | [opencode.ai/docs/cli](https://opencode.ai/docs/cli/) |
| Kiro CLI | ✓ | [kiro.dev/docs/cli/headless](https://kiro.dev/docs/cli/headless/) |
| Antigravity | ✓ | [antigravity.google/docs/cli/headless](https://antigravity.google/docs/cli/headless/) |
| GitHub Copilot CLI | ✓ | [docs.github.com/copilot/…/about-copilot-cli](https://docs.github.com/copilot/concepts/agents/about-copilot-cli) |
| Factory Droid CLI | ✓ | [docs.factory.ai/droid-exec/overview](https://docs.factory.ai/droid-exec/overview) |
| Auggie CLI (Augment Code) | ✓ | [docs.augmentcode.com/cli/overview](https://docs.augmentcode.com/cli/overview) |
| Goose CLI (Block) | ✓ | [block.github.io/goose](https://block.github.io/goose/) |
| Kimi CLI | detectable, manual only | [github.com/MoonshotAI/kimi-cli](https://github.com/MoonshotAI/kimi-cli) |

Claude Code and Codex are the first rank (session resume, exact usage, permission profiles, a sandbox); OpenCode and Antigravity come next; the
others are best effort. "Headless run" means spectoflow can spawn it non-interactively (Run / Orchestrate / Summarize work); Kimi CLI has no
confirmed one-shot mode, so it is detected and selectable but never spawned. `init` auto-detects what is installed (it probes PATH and the
agents' own folders) and writes the right entry file for each; the dashboard's topbar always shows the **active agent** and verifies a switch
before activating it. The same table, with your own install status, is the dashboard's **Documentation** tab (opt in, like Requests, Backlog and the Second brain page: Personalize → Navigation tabs). Missing one you use?
`config.json → runners` takes any custom command by hand (see [`templates/README.md`](templates/README.md)).

> "Agent" is overloaded here on purpose. This table is about **coding-agent CLIs**; spectoflow's own **team personas** (developer, qa-engineer…)
> are a different use of the word — see [Agents vs skills](#agents-vs-skills).

## The dashboard

`spectoflow dashboard` starts **one hub for all your projects** (a second project just joins it) at http://localhost:4319, live over SSE, zero
dependencies. It answers **this machine only**: it listens on loopback and refuses a foreign `Host` or a cross-site request, because it can launch
agents and write your files. To reach a project from another device, use the [team server](#for-a-team-the-server).

A new project shows every page (Notes and Daily meeting are opt-in, in Personalize). The main ones: **Board** (KPIs, a scope-vs-delivered curve, phases as a list or a Kanban), **Chat** (the group
chat of the agents' messages; the question cards; slash commands; Summarize / Clear), **Workflow** (the pipeline with the **run drawn on it
live**: done, running, asks you, skipped and why, loops, cost per step; click a step to switch it on or off), **Files**, **Costs** (what agents
*reported* — Claude Code both tokens and cost, Codex tokens, the others "not reported", never a made-up zero) and **Personalize** — and the rest: Attention, Requests, Backlog, Agents & Skills, Info, Documentation, Second brain.
Reorder or hide any of them in Personalize; six designs, each light and dark.

- **Questions with choices.** An agent the dashboard started puts a question as one line, `::spectoflow ask {"question":…,"options":[…]}`; you
  get a card with its recommendation preselected, several choices when it asks for them, a field of your own, or *You decide*. Your answer
  **resumes the same agent session** (`claude --resume`, `codex exec resume`), so the conversation goes on, billed once, and the decision is
  written to the spec's `## Decisions` ledger. In a terminal your agent asks with **its own selectable-question tool** (Claude Code `AskUserQuestion`,
  Codex `request_user_input` in Plan mode, OpenCode `question`, Gemini `ask_user`, Kimi `AskUserQuestion`…; numbered options if it has none) and records it
  with `spectoflow ask`, so the same question shows here as a card — read-only ("asked in your terminal") unless the agent waits for your click here
  (`spectoflow ask --wait`). No `::spectoflow` line is printed in your terminal.
- **Approvals.** A run your own agent started with `spectoflow next` that stops at a policy gate shows an Approve / Cancel card here and a
  browser notification when the tab is in the background.
- **Isolated work on a task.** In a git project, *Work on it in isolation* gives the agent its own copy (a worktree on `spectoflow/<task>`):
  your tree stays untouched, several tasks run at once, you review the diff, then **Merge**, **Open a PR** (with `gh`), send feedback or
  **Discard**. A merge that conflicts is aborted and nothing changes.
- **Customize.** Add a dashboard (a small declarative block spec, so it matches whatever design is active), a skill or an agent by describing it
  (or *Auto* to have the agent survey the project), from Personalize or `spectoflow skill|agent|dashboard create "…"`; generated ones cite real
  standards (OWASP, WCAG, C4/ADR…).

A custom agent command, an agent's permission profile (`read` / `build` / `deliver`, picked by spectoflow from the mode and the step — never from
`config.json`) and the sandbox are described under [What you stay in control of](#what-you-stay-in-control-of).

## Delivery

`spectoflow env add local --url=http://localhost:3000 --health=/health`, then `spectoflow deliver`: build the compose project, bring it up with
`--wait`, check `/health`, smoke-test (your Playwright `*smoke*.spec.*` if you have one). A server over ssh works the same
(`env add vps --host=… --user=… --path=…`: `rsync`, then `docker compose up --build --wait` there, with your own ssh keys — nothing secret in
`config.json`). The `deploy` skill (module `devops`) writes the Dockerfile and compose file when they are missing, starting from what is in the
project (defaults or a generated secret kept in the volume, never a file the policy forbids writing).

**Platforms** (opt-in modules, each brings `devops`): `spectoflow add coolify|dokploy|vercel`, then `env add prod --api=… --uuid=…`
(Coolify, token in `$COOLIFY_TOKEN`), `--application=<id>` (Dokploy, `$DOKPLOY_API_KEY`) or `--type=vercel [--prod]` (`$VERCEL_TOKEN`).
spectoflow asks the platform to deploy, follows it until it says it finished, then runs the usual health and smoke checks. The credential is
never in `config.json`, and a platform environment must be allowed once per machine (`env add` does it; a cloned one needs `env trust <name>`).
These three are tested against a fake platform over real HTTP and a fake CLI, not a live account: try yours on a throwaway project first.

**Jira.** `spectoflow import jira login --site=https://your-team.atlassian.net --email=you@example.com`, then `import jira --project=PROJ` (or
`--epic`, `--filter`, `--jql`): issues become tasks in `plans/jira.md`, an Epic becomes a phase, descriptions become `specs/jira/<KEY>.md`;
idempotent, local to the machine that has the project, Jira Cloud only.

## Memory

- **Second brain** — what spectoflow learns about *you* (role, preferences, working style, what to avoid), shared by all your projects, in one
  file, `~/.spectoflow/brain.md`, never in a repository. Agents reach it through a small MCP server registered at user level by `spectoflow
  brain setup` (once per machine; `--dry-run` shows what it would change). Durable facts only — never secrets. Facts an agent records through MCP
  land directly by default (`spectoflow config set brain.autoAdd false` to review them first); `::spectoflow learn` lines from a headless run
  always wait in *To confirm*. Local only: the online dashboard never sees it.
- **Project memory** — facts about *one project* (conventions, pitfalls, glossary, constraints) in `.spectoflow/memory.md`, **committed with the
  code** so your team and their agents share it. A **project card**, written by code (stack, install / run / test / build commands, modules,
  how it is deployed), sits at the top: `spectoflow context` shows it, `--refresh` rewrites only the lines spectoflow wrote. `spectoflow done`
  reads the card's test command to run the tests itself.

## A workflow that fits the project

`workflow.md` is a graph of one-line steps — Brainstorm · Analysis · Spec · Plan · Develop · Unit tests · Review · Deliver, plus optional
integration / end-to-end tests and a security review — each optionally annotated: `when:` (run only for matching facts: size, type, what it
touches, where it is delivered), `needs:`, `gate:`, `check:test|health|artifact` (verified by code), `on-reject:` (a negative verdict loops back, at
most n times). A file with none of them runs as a straight line, so every older workflow still works.

- **At `init`** the files are looked at: an empty folder is a *new* project with the whole build flow on; documents but no code is a design phase;
  tests, an E2E setup (Playwright, Cypress), infrastructure or data switch the matching steps. `init` says what it did and why; an existing
  `workflow.md` is never touched.
- **At the first session** your agent reviews it with you, and as the project moves on it asks before it switches on a step you turned off (or does
  it itself with `workflowAutoEnable`). `spectoflow workflow suggest` (or *Analyze the project*) re-runs the analysis.
- **Light by default.** `init` installs the **core** — 18 files, ~73 KB: spec → plan → build → check. `spectoflow modules` lists what to add:
  analysis, architecture, security, e2e (with Playwright MCP), governance, customization, devops, ux, and the platforms. A step whose module is
  not installed stays off, and your agent installs the module itself when a request needs it (it only adds markdown files).

### Agents vs skills

`.spectoflow/agents/` are **stable team personas** (Product Manager, Developer, QA Engineer…); `.spectoflow/skills/` are the **evolving procedures**.
A step → a capability → its agent → a skill. Improve a skill without touching the agent. Both follow real, cited standards — TDD, OWASP ASVS / Top 10,
C4 / ADR, INVEST, Playwright E2E, Conventional Commits — not generic one-liners. End-to-end tests run **headed, in the real browser** by default
(and say why when they step down), and a `governance` module adds a Spec Source Guardian that flags drift between spec and code in both directions.

### Clarify before acting

spectoflow is an expert analyst, not an order-taker. When a request is vague, the always-on **clarify** reflex reflects it back and asks one
targeted question at a time, each with a recommended answer and a reason — until the need is crisp. Every decision lands in the spec's `##
Decisions` ledger (`D-001 … source: user|assumption`; a replaced one is struck through, never deleted), every answer is checked against the
ledger, the project memory and the existing specs (a conflict is named and you choose which rule wins), and a stack is never imposed. After
about seven questions it offers to carry on with recorded assumptions.

## For a team: the server

When more than one person is involved — or you want to open a project from another device — you run **`server/`**: a separate application (Node +
a database: MySQL by default, SQLite or PostgreSQL) that **executes nothing itself**. Each member's machine (or a **runner** container) keeps one
outbound WebSocket to it; a browser's click becomes an operation sent to the machine that owns the project, with the member's permission, agent
account and budget checked first. Only projects you explicitly publish (`spectoflow dashboard publish`) are ever visible.

```
 browser ──► server (accounts, roles, vault, audit, budgets) ──op──► a machine / a runner ──► your project (markdown + git + agents)
```

- **Accounts and roles** — real accounts (argon2id), per-device sessions, project and platform roles with fine permissions (run agents, deliver,
  manage budgets, view the audit…), invitations by email, flat project groups. The first administrator is created on purpose
  (`node cli.js admin create`), not by whoever signs up first.
- **Single sign-on** — OpenID Connect (authorization code + PKCE) with domain rules, account linking only on a verified email, "SSO only" with a
  break-glass administrator. Exercised against a real Keycloak; other providers are configured, not yet proven (see the roadmap).
- **Agent accounts** — a member keeps their own (an API key sealed in a vault, or a declared subscription login) and may share one on a project; a
  project admin can forbid personal accounts. Spectoflow never collects or relays a subscription token.
- **Repositories** — a GitHub App created through GitHub's manifest flow, GitLab OAuth, or a token; commits as the app with the member as
  co-author, and the server opens the pull / merge request. The **runner image** (`runner/Dockerfile`, compose profile `runner`) is a machine in a
  container with git, ssh, Claude Code and Codex that the server can provision from a repository.
- **Budgets, audit, deploy** — team budgets per project and per shared account; an audit log of everything that writes or starts an agent, with
  the actor; deliveries to an ssh server from the online dashboard behind their own permission.

Run it locally to try it (SQLite, `--insecure-dev`), or in production with Docker and automatic HTTPS: [`server/README.md`](server/README.md),
[`server/docs/deploy-vps.md`](server/docs/deploy-vps.md), [`oidc.md`](server/docs/oidc.md), [`repositories.md`](server/docs/repositories.md),
[`runner.md`](server/docs/runner.md). From a machine: `spectoflow dashboard login --url=<server> --token=<spf_…>` once, then `spectoflow
dashboard publish` in a project.

## Install and update

```bash
npm install -g spectoflow            # or, from a clone, no global install:
git clone https://github.com/georgesmomo/spectoflow && node spectoflow/bin/spectoflow.js init /path/to/project
```

`init` scaffolds `.spectoflow/` (the brain, `workflow.md`, `policy.md`, `config.json`, the core agents and skills), `specs/` and `plans/`, the
entry file each of your agents reads natively (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md` — thin pointers to `.spectoflow/SPECTOFLOW.md`; an
existing one is kept, with a delimited section appended) and the five `/sf` commands. `.spectoflow/runtime.json` and `runs/` are gitignored.

```
spectoflow init [dir] [--agent=a,b] [--profile=core|standard|full] [--no-commit]    spectoflow modules · add <m> · remove <m>
spectoflow update [--dry-run|--force]       spectoflow status       spectoflow config [get|set]
spectoflow dashboard [status|stop|restart|init|login|logout|publish|unpublish|create|validate]        spectoflow projects
spectoflow task start|finish|done|block|todo <T-001 …>      spectoflow tab [list|enable|disable] <tab>
spectoflow next · done <step> · flow status|resume|abort|approve|skip|log      the workflow, step by step, for an agent
spectoflow deliver [--env] · env [add|trust|remove]      spectoflow policy      spectoflow import jira
spectoflow context [--refresh]    spectoflow workflow [suggest|enable]    spectoflow brain [setup]    spectoflow list|agents|skills
spectoflow skill|agent|dashboard create "…"            spectoflow -v · -h  (append -h to any command for its help)
```

Plans are plain markdown with checkbox tasks, written back **one line at a time** so the dashboard and your agent never clobber each other:

```
## Phase 1 — Login
- [ ] T-001 Add login form @dev ~standard %in_progress
  - note: waiting on design tokens
- [x] T-002 Set up auth routes @dev
```

`[x]` done · `~level` quick | standard | major · `%status` in_progress | to_validate | to_analyze | blocked · `@owner`.

## Compatibility and upgrading

**A project from any 0.x release is brought to the current one by `spectoflow update`, without losing an edit.**

```bash
npm update -g spectoflow  &&  spectoflow update          # or: npx spectoflow@latest update
```

`update` refreshes the kit's own files against a hashed baseline in `.spectoflow/.manifest.json`, and **never** touches `config.json`,
`workflow.md`, `specs/`, `plans/`, `memory.md` or your own agents and skills; a kit file you edited is kept and its new version is written next
to it as `<file>.new`. `--dry-run` previews, `--force` overwrites diverged kit files. It is tested against what the real `init` of 0.23, 0.27, 0.31,
0.36 and 0.43 wrote.

From 1.0 on spectoflow follows semver: the markdown formats, the command line, the config keys, the `::spectoflow` protocol and the relay's
operation names are stable across 1.x, and a removal happens only in a major release, announced a minor release ahead —
[`docs/compatibility.md`](docs/compatibility.md). Coming from 0.x: [`docs/migration-1.0.md`](docs/migration-1.0.md) (what changed, what to look
at after upgrading).

## Docs

[`ARCHITECTURE.md`](docs/ARCHITECTURE.md) (how it is built) · [`compatibility.md`](docs/compatibility.md) (what 1.0 guarantees) ·
[`migration-1.0.md`](docs/migration-1.0.md) · [`ROADMAP.md`](docs/ROADMAP.md) (what is next, and what it will not become) ·
[`eval-1.0.md`](docs/eval-1.0.md) (the promise, run for real) · [`CHANGELOG.md`](CHANGELOG.md) · [`DECISIONS.md`](docs/DECISIONS.md) (every
decision and its reason, in French) · [`templates/README.md`](templates/README.md) (what `init` leaves in a project).

## Language

`.spectoflow/config.json` → `language` (default `en`, including code comments) sets the language of everything the agent writes; the dashboard
UI is available in English, French, Spanish, German, Portuguese and Italian (Personalize, or the topbar select).

## Studied, not copied

spectoflow's design was informed by three open-source projects worth knowing about in their own
right — credit where it's due:

- **[GitHub spec-kit](https://github.com/github/spec-kit)** — the spec-driven workflow itself
  (spec → plan → tasks) and its own multi-agent integration list, which shaped how spectoflow thinks
  about agent-agnosticism.
- **[OpenSpec](https://github.com/Fission-AI/OpenSpec)** by Fission AI — markdown as the source of
  truth and the per-agent adapter pattern (a thin native entry file per coding agent, pointing back
  to one canonical brain) that `lib/adapters.js` is built on.
- **[BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD)** — stable, named agent personas
  (PM, Architect, Developer, QA, …) as the right way to give an AI coding agent a consistent role,
  rather than one undifferentiated prompt.

spectoflow keeps what worked, drops the ceremony each of those needs from you, and adds what none of
them had: a real-time local dashboard (board, chat, live agent-run tracking), a workflow engine that checks
by code what an agent only claims, delivery to a running, health-checked app, a team server — and a genuinely
exhaustive, individually-verified agent-CLI compatibility list — see [Supported coding
agents](#supported-coding-agents) above.

If you use spec-kit, OpenSpec, or BMAD-METHOD today, spectoflow is worth a look; if you're evaluating
spectoflow, those three are worth a look too.

## License & author

MIT © 2026 [Georges MOMO](https://github.com/georgesmomo). No telemetry.
