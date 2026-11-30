# Architecture

How spectoflow 1.0 is put together. The reasons behind each choice are in `docs/DECISIONS.md` (in French, D1–D90); what is promised to stay
stable is in `docs/compatibility.md`.

## The mental model

Three planes:

- **Project memory** — the SDD artifacts, plain markdown in your repository: specs, plans, `workflow.md`, `policy.md`, `memory.md`.
- **Execution** — a coding agent (Claude Code, Codex, … 13 of them) that reads the memory and does the work, in its own terminal or started
  by the dashboard.
- **Project control** — the dashboard (and, for a team, a server): tasks, runs, questions, costs, approvals.

Two ideas hold it together:

1. **The intelligence is instructions an agent reads**, not a runtime that replaces the agent: `.spectoflow/SPECTOFLOW.md` (the brain, ≤ 12 KB),
   the workflow, and short skills. That is what makes it agent-agnostic and cheap in tokens.
2. **What can be checked by code is checked by code.** A step's tests are run by `spectoflow done`, not on the agent's word; a delivered app
   is asked whether it is healthy; a policy rule, a budget, a forbidden path are enforced by the engine. The instructions steer; the
   code verifies — and where it cannot enforce something, it says so (D87, D88, D90).

## One request, end to end (the solo loop)

```
 you ──► "I want a budget app" ──► your agent (Claude Code, Codex, …)
                                       │ reads .spectoflow/SPECTOFLOW.md  (the router: clarify → classify → run the flow)
                                       │ clarify skill: one question at a time, each with a recommendation
                                       │   (::spectoflow ask {…} when the dashboard started it; the agent's own selectable-question tool + `spectoflow ask` in a terminal)
                                       ▼
                       spectoflow next --request "…" --facts size=…,type=new,target=local
                                       │  lib/flow: plan the graph for THESE facts, begin what is ready, snapshot the folder
                                       │  → "Tell the user: Skipping Brainstorm…" · "Step to do now: Spec — agent, skill, brief"
                                       ▼
        the agent does the step with its skill ──► spectoflow done <step> --summary "…"
                                       │  guard.check (forbidden path? too many files?) · checks.run (the tests, the health URL)
                                       │  a failed check or a rejection loops back to the step it names, at most `max` times
                                       ▼
        gates: `gate:user` (the user validates), `gate:policy` (a person approves — dashboard button or their own terminal)
                                       ▼
        Spec ─► Plan ─► Develop ─► Unit tests ─► Review ─► Deliver (spectoflow deliver: build · up --wait · health · smoke)
                                       ▼
        everything is in .spectoflow/runs/<id>/ (state + JSONL log): the dashboard draws it live, a session that ends resumes it
```

The same engine runs when the **dashboard** drives (Orchestrate, a chat run, an isolated task): one process, one orchestrator state, whoever
clicked.

## Where things live (D64)

**The npm package — all the code, one copy.**

```
lib/
  flow/                 the workflow graph engine (below)
  dashboard/            hub-server.js (HTTP, SSE, /p/<id>) · handlers.js · routes.js (the route table, shared with the server)
                        ops.js (pure operations (root, args, ctx) → result) · runner.js orchestrator.js isolation.js summarize.js files.js
                        connector.js (the machine side of the online link) · public/ (front-end, designs, fonts, Prism)
  store.js              the markdown / config engine (granular writes)         ask.js ask-ledger.js ledger.js ask-cli.js terminal-ask.js surface.js   structured questions
  policy.js run-guard.js budget.js usage.js costs.js sandbox.js permissions.js   governance                       (below)
  deliver.js environments.js platforms.js worktree.js                            delivery and isolation
  adapters.js detect.js modules.js commands.js init.js update.js ownership.js manifest.js   the kit: agents registry, install, update
  brain.js project-memory.js memory-store.js project-card.js mcp-server.js brain-setup.js   the two memories
  workspace.js registry.js global-config.js prefs.js nav.js                     the dashboard's own state
  agent-accounts.js repo-auth.js team-repo.js runner-host.js                     shared with the team server (copied into its image)
  jira.js jira-cli.js …                                                         import
templates/              the canonical kit copied into a project by `init` (core + modules, see lib/modules.js)
server/                 the team server — a separate application with its own dependencies (below)
runner/                 the Docker image of a "runner" machine
eval/                   reference scenarios run by hand against a real agent, never in `npm test`
```

**The project — the framework only, versioned with the project's own code.**

```
<project>/CLAUDE.md  AGENTS.md  GEMINI.md   thin pointers (a delimited section if the file existed) → .spectoflow/SPECTOFLOW.md
<project>/.claude/commands/sf*.md  …        the five /sf commands per agent that supports them
<project>/specs/  plans/                    markdown artifacts (names configurable)
<project>/.spectoflow/
  SPECTOFLOW.md workflow.md policy.md capabilities.md config.json memory.md README.md
  agents/  skills/                          the installed modules' personas and procedures (+ yours)
  dashboards/                               generated custom views, one JSON spec each
  runtime.json  runs/<id>/                  volatile, gitignored: chat log, usage, run state + log, guard snapshots
  .manifest.json                            the hash of every kit file as installed (what `update` compares with)
```

Nothing under `.spectoflow/` runs the dashboard: the hub reads a project's markdown and config and never `require()`s anything from inside it.

**The user's home — the dashboard's state and the personal parts, outside every project.**

```
~/.spectoflow/
  config.json  brain.md  trusted-runners.json  trusted-platforms.json  jira.json (0600)  worktrees/<repo>-<hash>/<task>
  dashboard/  dashboard.json  projects.json  hub.lock  remote.json (0600)  projects/<id>/{meta.json,prefs.json}
```

## Storage model

- **Artifacts are markdown**, the human source of truth: `specs/*.md`, `plans/*.md` (tasks are checkbox lines), the decision ledger in a
  spec's `## Decisions`, `memory.md`. Writes are **granular**: the engine finds a task's line by id and rewrites only that line, so the
  dashboard and an agent co-edit without clobbering each other (`lib/store.js`).
- **Volatile state is JSON, gitignored, machine-local**: `runtime.json` (messages, usage, delivery, worktrees, sessions) behind a lock
  (`store.updateRuntime`), bounded; `runs/<id>/state.json` + `log.jsonl` (the flow engine's runs).
- **Config**: `.spectoflow/config.json` (committed, the team's) vs. per-viewer preferences in the dashboard workspace. Governance keys in
  config are guarded (below).

## The flow engine (`lib/flow/`, D82)

`workflow.md` is a **graph** — the same one-line steps, with optional `{needs when required gate check on-reject max profile id}`; a file
without any is a straight line.

- `parse.js` reads it (errors with line numbers); `expr.js` is the no-`eval` condition language over `size type touches target rigor mode`.
- `engine.js` is **pure**: `plan` (which steps run for these facts: active / skipped with a reason), `next`, `begin`, `approve`, `complete`,
  `answer`, `replan`, `skip`, `interrupt`/`resume`, `abort`. States: pending · running · awaiting_approval · awaiting_answer · done ·
  skipped · failed · blocked. Adaptive by default, `strict` ignores `when`; bounded reject loops; rigor presets; gates by mode — and by
  policy, which no mode relaxes. The policy rules are copied into the run when it starts: editing the file mid-run changes nothing.
- `runs.js` persists a run (locked, atomic) with its JSONL log; `checks.js` verifies `check:test|health|artifact`; `index.js` is the service
  every driver goes through (`startRun`, `prepareSteps` — which switches on the steps the *facts* call for and installs their module —,
  `finish`, `view`, `overview`).
- **A step added to a run (D96b).** `spectoflow flow add-step "<Name>" --reason "…"` (`engine.addStep`, pure; `flow.addStep` is the service) inserts a step into the run in progress when the request needs
  work no step covers (a research phase). It goes before a step that has not started (default: the next one), rewires `needs` (what followed the anchor now follows the new step), never touches
  the past (`too-late`), and joins the plan like any other: the run's facts, mode, rigor and policy rules apply (a `gate` / `signoff` rule that matches it holds it). The node carries
  `added: { by, reason, at }`, the log a `step-added` event, `syncWorkflow` / `replan` leave it alone (it is not in `workflow.md` unless `--keep` wrote its line there, in place, rewired like the run).
  Guardrails: `config.json → dynamicSteps` (default on), `maxAddedSteps` (default 2, 0–10), a reason of a few words, no twin of an existing step (`step-exists`: enable it instead). `next` says it once
  (`addedSteps` in `--json`); the Workflow tab, the Board strip and the step drawer show it with an "Added" badge and the reason (`fvStripSteps` in `flow-view.js`).
- **Two drivers.** `cli.js` — `spectoflow next | done | flow …` for an agent in its own session; and `lib/dashboard/orchestrator.js`. A run is the same
  run whoever advances it. `announce.js` makes the one-sentence "Skipping …" the agent relays; `agent-guard.js` is the governance of the
  first driver (below).

## Governance (D87, D88, D90) — none of it negotiable by mode

| Piece | What it is |
|---|---|
| **Policy** (`lib/policy.js`) | A fenced block in `policy.md`: `gate`, `require`, `signoff`, `forbid path:`, `limit files:`, selected with `on:` / `when:`. Parsed fail-closed. Loaded into the run. |
| **Run guard** (`lib/run-guard.js`) | Watches what ONE run writes: fingerprints the files a `forbid` rule matches (gitignored ones too), `git status` + commits for the file count, the governance keys of `config.json`. Under the dashboard it runs around the agent process; for an agent driving `next` it is a snapshot at `next` compared at `done`. |
| **Budgets** (`lib/budget.js`, `usage.js`, `costs.js`) | `perRun / perDay / perTask`, USD and tokens. The runner works out the room before a run and SIGTERMs an agent at its cap (tokens exact; USD mid-run is an estimate from the unit price earlier runs reported); `next` refuses when the day or task ceiling is already reached. |
| **Permission profiles** (`lib/permissions.js`, registry in `adapters.js`) | `read` / `build` / `deliver` / `yolo` → CLI arguments for Claude Code and Codex, from the mode × the step; yolo only inside an isolated worktree and only with a usable sandbox. Never from `config.json`. |
| **Sandbox** (`lib/sandbox.js`) | Claude Code's own, Codex's `workspace-write`, or `docker run` with only the worktree mounted. |
| **Trust** (`runner-trust.js`, `platforms.js`) | A custom runner command, and a platform environment's address + credential variable, run only after the user allowed them once on this machine. |
| **Approval** | A policy gate or sign-off is a *person's*: the dashboard's Approve button (a click from a browser page; `flow.approve` for an agent-driven run, `orchestrate.approve` for a dashboard-driven one) or `spectoflow flow approve` typed in a real terminal. An agent's shell — and a `!` command inside Claude Code or Codex — has no terminal and is refused; `next` tells the agent what to relay. |

The honest limit: these stop honest mistakes and leave a trace. An agent that owns your account can fake a terminal or abort and restart a
run; only a process that owns the agent (the dashboard's runner), the sandbox, or a git hook / CI on the repository can hold one back.
That is written in the code, the brain and D88 / D90, not hidden.

## Structured questions (D84)

An agent started by the dashboard asks with one line, `::spectoflow ask {"question","options":[{label,description,recommended}],"multi",
"allowOther","ledger","spec","role"}` (`lib/ask.js`: bounded, ids assigned by us, answers built from option ids only). `runner.js` turns it
into a card (a chat run leaves `runtime.ask`; a workflow step goes `awaiting_answer`). The answer (`ask.answer`) is recorded in the spec's
ledger (`ask-ledger.js`) and the **same agent session is resumed** (`claude --resume <id>`, `codex exec resume <id>`, from the registry)
when it is the same agent, command and folder and under 48 h old; otherwise a fresh run gets a compact hand-off.

**In a terminal (D93)** the agent asks with its OWN selectable-question tool (the registry `ask` entry of each agent: Claude Code `AskUserQuestion`, Codex
`request_user_input` in Plan mode, Kimi `AskUserQuestion`, OpenCode `question`, Gemini `ask_user`…; numbered options when there is none), wrapped by
`spectoflow ask "<q>" --option …` before and `--answer` after (`lib/ask-cli.js`, `lib/terminal-ask.js`, state in `runtime.json → terminalAsk`). The
dashboard draws it as the same card, read-only ("asked in your terminal"); `--wait` makes it answerable by a click (`ask.answer`, a browser page on that
machine only). Which surface an agent is on is the environment variable `SPECTOFLOW_DASHBOARD_RUN=1` set by the launcher (`lib/surface.js`): a terminal
session prints no `::spectoflow` line.

## Delivery (D83)

`config.json → environments` (`compose`, `ssh`, `coolify`, `dokploy`, `vercel`; an implicit `local` when a compose file exists) →
`lib/deliver.js` (no shell, injectable exec / http): preflight → `compose build` → `up -d --wait` → retried health check → Playwright smoke
spec or an HTTP smoke; ssh is `rsync` (no `--delete`, no `.env`) + a remote `compose up`; a platform is asked to deploy and followed until it
says it finished. Failures carry codes. The result is kept in `runtime.delivery`; `check:health` asks the app. The `target` fact of a run (`none |
local | vps | platform`) says where it goes, and the shipped policy gates the remote ones.

## The dashboard (D58, D64, D74)

One **hub** process per machine serves every registered project (`/p/<id>/…`, `?p=<id>`), live over SSE from file watching. It answers
**this machine only**: loopback socket, local `Host`, no cross-site `Sec-Fetch-Site`, matching `Origin`. `handlers.js` is a thin route →
`ops.js` layer; `ctx.remote` marks a caller that is not the local user (the online relay, or a request failing that gate) and `ctx.browser` a
click from a hub page. `runner.js` spawns agents (one chat run at a time, tracked per group; isolated tasks in their own worktree via
`isolation.js`), turns `::spectoflow` lines into messages / questions / learn lines, and meters usage. The front-end is zero-dependency
vanilla JS shared byte-identically with the server; per-viewer preferences and tab layout live in the workspace (`prefs.js`, `nav.js`).

**Help on every screen (D99b).** A "?" button next to a title or a label opens one popover (`public/help.js`, styles in `help.css`): what it is, why it matters, one to
three examples, what to do. The words are `public/help-text.js` — one entry per id (`help.<id>.t|what|why|ex|do`), six languages, merged into `I18N`;
a button is `<button class="help-btn" data-help="<id>">?</button>` in the markup or `helpAdd(node, '<id>')` in `app.js`. One delegated listener serves them all (a
re-render that patches the DOM never loses a click), the popover is placed below / above the button and clamped to the viewport, and `test/help.test.js`
fails when an id a page uses has no words in one of the six languages. The Costs tab's run history is read a page at a time: `project.read` carries the newest 20
runs and the total, op `costs.runs` (relayed with `project.read`) the others.

**What the page shows of a run an agent drives (D92).** The hub also watches `.spectoflow/runs/` and each run's own folder (ignoring the
`*.tmp` / lock / swap files of a write-then-rename), so `spectoflow next` / `done` from a terminal reach the tabs live. `project.read` →
`flow.run` carries the newest run with its plan (order, per-step state, plain skip reason + code, hand-off note, artifacts, times, check) and
the tail of its log. `public/stats.js` (`flowActivity`) turns it into what the "work in progress" bar, the sync indicator and the *In progress*
KPI say; `public/flow-view.js` draws the bar, the Workflow tab's run plan (the workflow-file view is the other half of a switch) and the step
drawer. Refreshes do not blink: an identical payload re-renders nothing, and each section is built into a hidden twin that `public/dom-patch.js`
merges into the live page, touching only what differs.

**When the agent works in its own git worktree (D94).** Claude Code's auto mode builds in `.claude/worktrees/<name>`, so the folder the dashboard
is registered on stays empty. `lib/follow.js` lists the project's worktrees (`git worktree list --porcelain`), picks the one whose unmerged spectoflow work
is newer than the checkout's and `viewRoot()` makes `project.read`, the Files / memory / task ops and the hub's project list read and write there; the hub
watches it live. The page says so in a banner and offers **Bring the work into my project** (op `follow.bring`: a `--no-ff` merge, cancelled on any conflict,
refused while the agent works or the checkout has edited tracked files; local only). `spectoflow bring` is the agent's way; `next` reminds an agent in a
linked worktree to say so and to bring the work back. A task keeps its history as `- log:` sub-bullets under it in the plan; `next --by --model` says
which agent and model work (`state.by`), shown in the run bar and the drawers.

**Capabilities in plain words.** A workflow step asks for a *capability*, a persona implements it, a skill is the procedure. The ids are how the files talk;
the dashboard shows these names (`public/caps.js`, six languages):

| id | shown as | what it is |
|---|---|---|
| `intake` | Understanding the request | listening, asking the right questions, writing the need down before anything is built |
| `research` | Looking at the options | how others solve it, which tools or libraries fit |
| `analysis` | Working out the need | precise requirements, "it works when…" criteria, early risks |
| `architecture` | Designing the structure | how the parts fit (technology, data, boundaries) and why |
| `planning` | Planning the work | the spec cut into small, ordered, testable tasks |
| `testing` | Testing | tests that prove each requirement works |
| `implementation` | Building it | the code, one small committed change at a time |
| `security` | Checking security | how it could be attacked or leak data, before it goes live |
| `quality` | Reviewing quality | a second pair of eyes: correct, readable, maintainable |
| `design` | Designing the experience | how it looks and feels: screens, flows, accessibility |
| `operations` | Putting it online | packaging, starting it (Docker), checking it answers, delivering it |
| `governance` | Keeping spec and code in step | watching that what is written and what is built still match |
| `customization` | Tailoring spectoflow | your own dashboard, skill or agent, in the right format |

## The two memories

- **Second brain** — about the *user*, shared by all their projects: `~/.spectoflow/brain.md` (fidelity-first parser, locked), reached by agents
  through `spectoflow mcp` (`brain_read`, `brain_learn`, registered at user level by `spectoflow brain setup`). Local only, never relayed.
- **Project memory** — about *one project*: `.spectoflow/memory.md`, committed, with a code-maintained project card (stack, commands, modules,
  deploy) that `done` reads to run the tests. Both are instances of one generic store (`memory-store.js`).

## The team server (`server/`, a separate application)

Not zero-dependency (Fastify, Knex, a database driver — MySQL by default, SQLite or PostgreSQL). It shares nothing with the hub but the
front-end and the route table; **it executes nothing itself**.

```
 browser ──HTTP──►  relay.js ──op frame──► the machine's hub (connector.js) ──ops.js──► the project on that machine
   ▲  cookie session  │ checks the member's permission for THAT op, resolves the agent account, the budget room, the audit entry
   └──── events / snapshots ◄──── frames from the machine ────────────────┘   (a machine = one outbound WebSocket, a token)
```

- **Accounts, sessions, roles** (`auth.js`, `models/`): argon2id passwords, per-device revocable sessions (hash-lookup tokens, no expiry
  yet), platform and project roles with a permission catalog; Owner and Admin hold the same permissions (the Owner is protected by a
  *status*); sharing and invitations by email-locked links built from `BASE_URL`, never a `Host` header; the first administrator is made by
  `node cli.js admin create`.
- **Agent accounts and the vault** (`vault.js`, `accounts-resolve.js`, routes `connections.js`): an API key sealed AES-256-GCM under
  `SPECTOFLOW_VAULT_KEY` (never returned, logged or audited), or a declared subscription login; shared per project; which account a run
  uses is decided at the relay (the member's choice → their own → a shared one → the machine's) and the key travels to that one machine only,
  for that one child process.
- **Repositories** (`repos.js`, `providers/`): a GitHub App created through the manifest flow, GitLab OAuth, token fallback; installation
  tokens minted on demand; commits as the app with the member as co-author; the server opens the PR / MR. Machine-side git is
  `lib/team-repo.js`; `runner-host.js` clones a repository onto a **runner** (`runner/Dockerfile`) when the server sends a `provision` frame.
- **Governance online**: permissions split by what they allow (`project.run_agents`, `project.deliver`, `project.manage_budgets`,
  `view_audit`, …), team budgets (HTTP 402 before a key is decrypted), an audit log of every op that writes or starts an agent with the
  actor, and `config.remoteRuns` on the machine as the last word.
- **Single sign-on** (`oidc.js`, `oidc-login.js`): authorization code + PKCE, discovery, JWKS with rotation, ID-token validation with
  `crypto` (RS256 / ES256 only), account linking rules, "SSO only" with a break-glass administrator.
- **Migrations** (`server/migrations/0001…0014`) are forward-only. **Deployment**: `docker compose` (app + MySQL + Caddy for automatic
  HTTPS) per `server/docs/deploy-vps.md`; Node on a machine for a small team.

## Extension points

- **Agents** — `lib/adapters.js` is the one registry (detection, shims, runner command, output format, resume arguments, permission
  profiles, docs link). Adding an agent is one entry plus its verified headless invocation.
- **Modules** — `lib/modules.js` assigns every agent, skill and hook of the kit to the core or a module; `add` / `remove` copy or delete markdown.
- **Skills and agents of your own** — files under `.spectoflow/`; `spectoflow skill|agent create` generates them against cited standards.
- **Custom dashboards** — a declarative 7-block JSON spec rendered by the dashboard's own components, so it matches every design.
- **Environments** — a new platform is a type in `environments.js` + a driver in `platforms.js` + an opt-in module with a short skill.

## Invariants (do not break)

- Artifacts are markdown; volatile state is gitignored JSON; writes are granular.
- The canonical framework lives in `.spectoflow/`; per-agent entry files are generated pointers. Agents are stable personas, skills the evolving
  procedures; the workflow has one source; mode ≠ policy.
- The installed framework has **zero runtime dependencies**; only `server/` has any.
- A rule that cannot be read fails closed; an update never writes what the user owns; a secret is never in `config.json`, a log, an audit
  entry or a response.
- Everything in English (code comments too); the output language is configurable (`config.language`). Semver, with `docs/compatibility.md`.
