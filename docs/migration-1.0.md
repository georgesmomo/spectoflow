# Migrating to 1.0

For someone who already uses spectoflow 0.x — on one machine, or with a team server. Nothing here is mandatory work: **a project
from any 0.x release keeps working after one command**, and what it means in detail is in [`compatibility.md`](compatibility.md).
This page is what *changed*, what to look at after upgrading, and the few things you may want to do by hand.

## The upgrade

```bash
npm update -g spectoflow          # 1.0.0-rc.1: npm install -g spectoflow@next
cd my-project && spectoflow update
```

Run `update` in each project. Add `--dry-run` first if you want to see the list. It refreshes the kit's own files, never your work:
`specs/`, `plans/`, `workflow.md`, `config.json`, `memory.md`, your own agents and skills and your code are not written. A kit file you
edited is kept and the new version lands next to it as `<file>.new`.

What `update` does to an old project, beyond refreshing files (each is reported in its output):

| If your project is from… | `update` also… |
|---|---|
| before 0.24 | retires the dashboard code that used to be copied into `.spectoflow/dashboard/` and `lib/` (an edited file is kept and listed), moves custom views to `.spectoflow/dashboards/` |
| before 0.28 | renames the brain `.spectoflow/AGENTS.md` → `.spectoflow/SPECTOFLOW.md` (your edits come with it) and repoints entry files and your own agents/skills; appends a `<!-- spectoflow:start -->` section to an existing `AGENTS.md`/`GEMINI.md` |
| before 0.36 | moves per-viewer preferences out of `config.json` (below), writes the five `/sf` commands, turns the old `/spectoflow` command into an alias of `/sf` |
| before 1.0 | adds `.spectoflow/runs/` to `.gitignore` |

A running dashboard is reloaded for that project; otherwise the next `spectoflow dashboard` starts the new hub (an older hub restarts
itself when a newer CLI asks).

## What changed, and what to check

### The install is light — for new projects

`spectoflow init` now installs the **core** (18 files, ~73 KB: spec → plan → build → check, five agents, six skills). Everything else is
a module you add when you want it: `spectoflow modules`, `spectoflow add security`, `add e2e`, `add devops`, `add coolify`…
(`--profile=standard|full` at init gets more at once).

**Your existing project is not slimmed down.** A `config.json` with no `profile` is a *full* install and stays one — and `update` gives it
the full kit of this release. If you want the light one, `spectoflow remove <module>` takes a module out; a module is only its markdown
files.

### Five commands in every agent

`/sf` (anything — it clarifies, then runs the right path), `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check`. They are written for the
agents that support project commands (Claude Code, OpenCode, Gemini CLI, and — as skills — Codex, Antigravity, Cursor, Copilot CLI); the
others read the five phrases in their root file. Your old `/spectoflow` command still works.

### `workflow.md` is a graph — and yours is untouched

Steps are still one line each; the `{…}` part gained optional keys (`needs`, `when`, `required`, `gate`, `check`, `on-reject`, `max`,
`profile`, `id`). **A workflow written before reads, and runs, as the straight line it always was.** The new default workflow
(`templates/workflow.md`) is adaptive: Brainstorm (the clarifying questions) and Analysis run for a new app or a feature of standard size or more, Spec and Plan for a new app or
a standard change that is not a bug fix, a bugfix or a small tweak goes straight to Develop, and every skipped step is announced. Your `workflow.md` belongs to you, so
it is never replaced; to adopt the new annotations, copy the lines you want from `templates/workflow.md` (in the package: `$(npm root -g)/spectoflow/templates/workflow.md`)
— or don't, nothing requires it. `spectoflow workflow suggest` (Workflow tab → *Analyze the project*) still proposes which steps fit.

An agent without the dashboard now runs the workflow itself: `spectoflow next` starts a run and lists the steps to do now, `spectoflow done
<step>` reports one (the tests are run by code, not on the agent's word), `spectoflow flow …` looks at, resumes or ends the run. The
dashboard's Orchestrate button drives the same engine.

### `policy.md` has teeth

Before, `policy.md` was prose an agent was asked to respect. It still is — and it now carries a fenced ` ```policy ` block that spectoflow
itself enforces in **every mode, yolo included**. If you never edited `policy.md`, the update gave you the four default rules:
delivering to a server or platform needs your approval; a task touching auth, payment or secrets requires a security review; a
critical-rigor review is signed off by a person; and agents may not write `.env*`, `.github/workflows/**`, private keys. If you had
edited it, you keep your file and get the new one as `policy.md.new`; a prose-only policy simply has no machine-checked rule. Look
at `spectoflow policy` after upgrading.

An approval a rule asks for is **yours to give** — an agent cannot, whatever you tell it in the chat. In the dashboard it is the
**Approve** button (a card in the chat and in the Workflow run bar); otherwise it is a command typed in a terminal window of your own:
`cd <project> && spectoflow flow approve <step>`. (A `!` command inside Claude Code or Codex has no terminal either, so it is refused too.)
When a flow stops at a gate, your agent tells you exactly this.

### Budgets, sandbox, trust

None of these is on until you set it, except where noted:

- **Budgets** (`config.json → budgets`, or the Costs tab): per run, per day, per task, in USD or tokens. A run with no room left does not start.
- **Sandbox** (`sandbox: auto|agent|docker|off`): yolo and runs started online run contained when they can; yolo needs a usable sandbox
  or falls back to the `deliver` permission profile.
- **A custom agent command in `config.json → runners`** runs only after you allow it once on this machine (0.31.1). The default
  commands, and the legacy ones earlier releases wrote, are recognised.
- **The hub answers this machine only** (0.30): it listens on loopback and refuses a foreign `Host` or a cross-site request. To reach a
  project from another device, use the online dashboard.
- **Runs started from the online dashboard** need `remoteRuns: true` in the project's own `config.json`, and then only run the
  registry's command with the `build` profile.

### Preferences left `config.json`

Per-viewer settings — theme, design, active tab, chat open, side panel, board view, expanded phases — are no longer written to the
committed `config.json`; they live in your dashboard workspace (`~/.spectoflow/dashboard/projects/<id>/prefs.json`). `update` moves
yours. Navigation: a new project shows the six tabs of the loop (Board, Chat, Workflow, Files, Costs, Personalize) plus what its modules
call for; **a project that already saved its tab list keeps it exactly**. *Personalize → Navigation tabs → Use the suggested tabs*
forgets your choice.

### Things that went away

- The **HTTP long-poll transport** between a machine and the server, and the **cPanel guide**: WebSocket only. Run the server in Docker
  or with Node on a machine (`server/docs/deploy-vps.md`).
- **Amazon Q Developer CLI** in the agent registry (superseded by Kiro CLI).
- The dashboard code copied into projects (before 0.24, above).

## If you run a team server

```bash
cd server && npm install --omit=dev
DATABASE_URL=… node cli.js migrate          # forward-only; 0.x databases upgrade in place (migrations 0011 – 0014 are new)
```

- **The first administrator is created on purpose**, not by the first sign-up: `node cli.js admin create` (it asks for a password).
  Nobody becomes Platform Admin by signing up first any more (server 0.4.0).
- **`SPECTOFLOW_VAULT_KEY`** (`node cli.js vault key` makes one) is needed for members to store agent API keys; without it the server runs
  but refuses to store a secret. Keep the key — and back it up with the database.
- **`BASE_URL`** is required (every emailed link is built from it, never from a request's `Host`).
- New in the 0.x → 1.0 stretch, all optional: agent accounts and the **Connections** page, shared accounts per project, audit log,
  finer project permissions (`project.run_agents` is split from `project.write`; the migration keeps existing roles working),
  repositories (a GitHub App by manifest, GitLab OAuth, token fallback), the **runner image** (`docker compose --profile runner`),
  remote deploy (`project.deliver`), team budgets, and **OIDC sign-in** with a break-glass administrator (`server/docs/oidc.md`).
- Sessions still have no expiry; removing someone at your identity provider does not end their open sessions. A person can revoke their
  own sessions from their account page; an administrator has no button for it yet (see the roadmap).
- A machine reaches the server over WebSocket only: the long-poll fallback is gone, so a host that cannot pass WebSockets cannot connect.

## If something looks wrong

- `spectoflow update --dry-run` lists what an update would do without writing anything.
- A `.new` file next to a kit file is the new version of something you edited: merge it by hand, or delete your copy and run
  `spectoflow update` (or `--force` to overwrite all diverged files at once — it never touches `config.json`, `workflow.md`, `specs/`, `plans/`).
- A run in progress across the upgrade may need `spectoflow flow abort`; volatile state is not migrated (nothing else is lost).
- `spectoflow status` and `spectoflow dashboard status` tell you which version each side runs.
