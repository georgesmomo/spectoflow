# `.spectoflow/` — what this folder is

You're looking at the **spectoflow** framework for this project. spectoflow is an **agent-agnostic,
spec-driven development (SDD)** framework with a **real-time local control plane** (a dashboard). You
talk to your AI coding agent in plain language; spectoflow classifies the intent, runs the right
workflow, and tracks everything as **markdown artifacts** you can diff and own.

Everything the framework needs lives here in `.spectoflow/`, so your project root stays clean and the
framework is swappable/updatable. Your per-agent entry files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`)
sit at the project root and just point back to `SPECTOFLOW.md`, here.

## How you use it

- **Just say what you want** to your agent ("add a login feature", "fix T-042"). The router in
  `SPECTOFLOW.md` classifies it (quick / standard / major), gates it by your **mode** and **policy**, and
  runs the matching workflow — no ceremonial command.
- **When your ask is vague, it clarifies first.** spectoflow behaves like an expert analyst, not an
  order-taker: on an ambiguous request ("login displays badly") it reflects it back and asks **one
  targeted question at a time** (each with a recommended answer) until the need is crisp, recording
  each decision in the spec's `## Decisions` ledger, then executes
  (skill `clarify`, wired into the agent's memory in `SPECTOFLOW.md`).
- **It remembers you, across projects.** What the agent learns about you (role, preferences, working
  style, things to avoid) goes into your **second brain**, `~/.spectoflow/brain.md` — never into this
  folder. Connect your agents once per machine with `spectoflow brain setup`; review it in the dashboard's
  **Second brain** tab.
- **Watch it live** in the dashboard (it starts in the background and hands the prompt back):
  ```
  spectoflow dashboard          # → http://localhost:4319
  spectoflow dashboard status   # is it running? (url + pid)
  spectoflow dashboard stop     # stop it        (alias: spectoflow stop)
  spectoflow dashboard restart  # stop then start
  spectoflow dashboard init --path <dir>   # move the dashboard workspace (default ~/.spectoflow/dashboard)
  spectoflow config             # global defaults + dashboard URL/path
  spectoflow status             # progress + whether the dashboard is running
  ```
- **Five commands** (for every agent that supports project commands): `/sf` (say what you want), `/sf-spec`,
  `/sf-plan`, `/sf-build`, `/sf-check`. Another agent? Write "sf-spec …" in plain words.
- **Light by default, more on demand.** `init` installs the **core** (spec → plan → build → check and the
  agents and skills it needs). Optional modules — `analysis`, `architecture`, `security`, `e2e`, `governance`,
  `customization`, `devops`, `ux` — are one command away: `spectoflow modules` lists them,
  `spectoflow add <module>` installs one, `spectoflow remove <module>` takes it out (a file you modified is
  never deleted). What is installed is in `config.json` (`profile`, `modules`).
- **See what you got:** `spectoflow list` (agents, skills & workflow at a glance), or `spectoflow
  agents` / `spectoflow skills` / `spectoflow workflow`. Append `-h` to any command for its help.
  (These "agents" are spectoflow's own team personas below, not the coding-agent CLI you're typing
  into — see the dashboard's **Documentation** tab for which coding-agent CLIs spectoflow can drive.)
- **Change how it runs** in the dashboard's **Personalize** tab (the **active agent**, always shown
  in the topbar too — switching is verified against what's actually installed before it activates —
  plus autonomy mode, output language, and the dashboard **design**), or by editing `config.json`.
- **Extend spectoflow itself** from Personalize, further down the same tab: describe a project-specific dashboard,
  skill, or agent (or hit **Auto** to have it propose candidates from your project), and it's generated
  for you — a dashboard appears in the nav immediately, a skill/agent follows the same gold-standard
  shape as the shipped ones and is marked `origin: user-generated`. Same thing from the terminal:
  `spectoflow skill create "<description>"` / `agent create` / `dashboard create` (each also takes
  `--auto`).
- **Update the framework** to a newer kit: `spectoflow update` (preserves your edits; a file you
  changed is kept and its new version is written next to it as `*.new` — `--force`/`-f` overwrites it
  in place instead, once you're sure you have nothing worth keeping there).

## Where your work lives

Your **artifacts are markdown, and they live at the project root, not in here**:

- `specs/` — the specifications (intent, decisions, acceptance criteria) — your source of truth.
- `plans/` — checkbox task plans (`- [ ] T-001 Title @owner ~level %status`). The dashboard parses
  these and writes back **one line at a time** (granular), so your agent and the dashboard never
  clobber each other.

## What each file/folder here is

| Path | What it is |
|------|------------|
| `SPECTOFLOW.md` | **The brain** — the intent router, the modes, and the standing rules your agent follows. |
| `workflow.md` | The **single** workflow definition: a graph of one-line steps (capability, skill, and optionally `needs`, `when`, `required`, `gate`, `check`, `on-reject`). `spectoflow next` runs it step by step; the dashboard shows it. |
| `capabilities.md` | The capability palette (intake, analysis, planning, implementation, testing, quality, security, governance…) and how it adapts to the project type. |
| `policy.md` | **Non-negotiable gates** — actions that need explicit human approval regardless of mode (prod deploy, destructive migration, security change, spend, source-of-truth drift at done/Major). |
| `config.json` | Your settings: `mode`, `language`, active `agent`, `runners`, `design`, plans/specs dir. **Yours to edit** — `update` never overwrites it. |
| `agents/` | **Stable team personas** (product-manager, tech-lead, developer, qa-engineer, code-reviewer in the core; more with modules) — the *who*. |
| `skills/` | **Evolving procedures** (clarify, write-spec, write-plan, implement, write-tests, code-review in the core; brainstorm, write-e2e-tests, audit-source… with modules) — the *how*. A workflow step → a capability → its agent → runs a skill. |
| `dashboards/` | (`customization` module) Your generated custom dashboards, one JSON spec per file — the *only* dashboard-related thing that lives in a project; the dashboard's own code is part of the spectoflow package, not vendored here. |
| `lib/` | Helpers of the `governance` module (`spec-drift.js` for the spec-source-guardian). |
| `hooks/` | (`governance` module) Optional Claude Code hooks you can wire in yourself (e.g. `spec-drift.js`, a `Stop` hook that surfaces source-of-truth drift to the Attention tab). |
| `runtime.json` | **Volatile execution state** (running agents, orchestration, group-chat messages, attention items, history). Gitignored — safe to delete; it's rebuilt. |
| `.manifest.json` | Hashes of the framework files at install time, so `update` can tell an untouched file from one you edited. |

## Principles (why it's shaped this way)

- **Artifacts are markdown** in `specs/`/`plans/`; volatile state is `runtime.json`. Writes are granular.
- **The framework lives here**; per-agent entry files are thin shims that point back — never duplicate
  framework content per agent.
- **Agents are stable personas; skills are the evolving procedures.** Workflow → capability → agent → skill.
- **End-to-end tests run headed, in the real browser, by default** (`write-e2e-tests`) — Playwright lib
  with `--headed`, `--ui` for authoring/debugging, stepping down (headless → Playwright MCP → native
  browser tooling → write-and-raise-a-need) only when asked or blocked, always saying why. CI stays
  headless — see the Workflow tab's End-to-end step for the details.
- **Mode ≠ policy.** Mode is routine friction; policy is approvals required regardless of mode.
- **Spec-anchored:** the spec is the intent of record; the code and tests are the enforced reality; the
  `spec-source-guardian` keeps them from drifting apart (it flags, it never silently auto-fixes).
- **Zero runtime dependencies** — native Node only. The dashboard works offline.

## More

Project & docs: https://github.com/georgesmomo/spectoflow · installed via `npm i -g spectoflow`.
