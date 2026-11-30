# Changelog

From 1.0 on, spectoflow follows [semver](https://semver.org); what is stable, and how things are retired, is in
[`docs/compatibility.md`](docs/compatibility.md). Moving from 0.x: [`docs/migration-1.0.md`](docs/migration-1.0.md). The reasoning behind each
step of the 1.0 redesign is in `docs/DECISIONS.md` (D80–D90, in French) and `docs/refonte-1.0-plan.md`.

The command-line package (`spectoflow`) and the team server (`spectoflow-server`, in `server/`) are versioned separately; both are
`1.0.0-rc.1` at this release.

## 1.0.0-rc.10 — fixes from the real end-to-end test of rc.9 (D101)

- One thing to click at the spec sign-off: while an approval question is pending, the gate's own Approve/Cancel (chat card, banner, Workflow run bar) point to the question instead; no gate card flashes while the chat agent is still working.
- "Show them" and the gate buttons read the current state when clicked (no stale task after a validation); the To-validate filter clears when nothing is left.
- Repository status refreshes on its own; a Commit action for a project that already has a remote (secret-looking files never committed).
- Build/deliver runs may start the project's own start scripts and probe them with curl on loopback only; harmless version probes (`node -v`, `docker --version`…) allowed, so compound lines pass.
- Phase progress shows "%".
- From the rc.10 retest: the agent is told to start the app with its shell tool's background option (a trailing `&` is refused by Claude Code) and to probe without `curl -o`; an option labelled "(Recommended)" / "(Recommandé)"… becomes the recommended one; repository creation takes its lock before anything is awaited.

## 1.0.0-rc.9 — repository, CI and three deploy targets from the dashboard; small fixes (D100a–c)

- **Repository**: `spectoflow repo [status|create]` and a Repository block in Connections — create a private GitHub (`gh repo create --push`) or GitLab repository and push, commit first if asked (secret-looking files never committed), commands shown before they run; later pushes through a `git-push` Run-button card (the agent still cannot push). Info tab shows the remote, branch and push state.
- **CI**: `spectoflow ci init [--provider github|gitlab] [--dry-run] [--new]` and a dashboard button write `.github/workflows/ci.yml` / `.gitlab-ci.yml` from the detected stack (Node, Python, Go, Rust, Playwright); an existing file is never overwritten.
- **CI secrets**: a password field runs `gh secret set` / `glab variable set --masked` with the value on stdin — never shown, logged or stored.
- **Deploy targets**: `netlify`, `cloudflare-pages`, `render` environments (opt-in modules, trusted once per machine, preview by default, static build detection, health check).
- **Fixes**: Playwright output gitignored; the project's Playwright MCP server allowed in build/deliver runs; a sign-off asked with `"kind":"approval"` also opens the waiting Plan gate (one Approve, not two); `data-theme` stamped server-side; help on the floating chat and the popover keeps off the rail; clearer Integration / End-to-end step labels; the four other designs reviewed at 1440 and 390.
- **CI of spectoflow itself**: a prerelease is published under the `next` dist-tag; the eval harness keeps the test totals (Node 24).

## 1.0.0-rc.8 — help on every screen, layout QA (D99a, D99b)

- **Contextual help**: a "?" button next to section titles and settings opens a popover (what it is, why it matters, examples, what to do) — 85 topics in six languages, on every tab including each Second brain category; keyboard accessible, stays inside the viewport.
- **Costs**: the run history is paginated (20 per page, Prev/Next, "21–40 of 87"); `project.read` carries the newest 20 + `runsTotal`, op `costs.runs {offset, limit}` (relayed with `project.read`) serves older pages.
- **Layout**: banners and the fullscreen chat no longer slide under the Console rail; clicking a page while the chat is fullscreen leaves fullscreen; long words, code blocks, tables and the per-day cost bars no longer widen the page on narrow windows and phones.

## 1.0.0-rc.7 — fixes from the real end-to-end test of rc.6

- A dashboard chat run gets the `deliver` permission profile while the agent's flow run still has Deliver ahead (docker, `spectoflow env`, `spectoflow deliver` no longer refused).
- Approving a gate in the dashboard during a chat run tells the agent to carry on (no more typing "continue").
- `spectoflow env add` uses the compose file that is really in the project; the Start Docker card uses `systemctl --user start docker-desktop` on a Docker Desktop machine; `npx playwright install` is allowed in the build profile.
- After a catch-up run the Board shows the run it completed; the Costs "no earlier cost" notice clears once a cost is reported; `flow skip` names the tasks still in progress.

## 1.0.0-rc.6 — after the owner's fifth real run (D97a–d, D98a–c)

- **Models**: `config.json → models` (`default` per agent, `byPersona`, `byStep`); applied to dashboard runs (`--model` / `-m`), written into the agent's own project file for terminal sessions (`.claude/settings.local.json`…), `spectoflow model show|list|set|unset`, a Personalize card with dynamic lists (aliases, `codex debug models`, `opencode models`, models seen, the API when a key is there) and a custom id, a model chip in the chat. `models` is a governance key.
- **The dashboard's agent can work**: the spectoflow agent CLI, local git and test runners are allowed (never `flow approve`, `git push`); the chat runs where the work is (the followed worktree) and gets a short project state; the session survives a failed or stopped run; lean runs (`leanRuns`, default on) skip the person's global MCP servers and settings (≈ −45 % tokens measured).
- **Costs**: every run counts (stopped / killed ones as partial), terminal sessions imported read-only from Claude Code / Codex transcripts, tokens split by kind, "cost at API list price" with the subscription note, runs attributed to the flow step, learned price ratios.
- **A step switched on mid-project**: a check step (tests, E2E, review, security, deliver) is caught up — in the run, or in a one-step catch-up run at the next `next`; a design step applies to the next request; Deliver is offered again, never repeated by itself.
- **Live chat**: streamed answer and visible steps, Enter to send / Shift+Enter for a new line, voice dictation, expand / fullscreen / open in the Chat page, a Terminal view, progressive history (`chat.history`).
- **One detail panel** (resizable, expandable to a centred modal, phone sheet) for tasks, steps and agent files; new nav icons; the Console rail labelled and grouped.
- **Run button and Connections tab**: commands spectoflow knows show with a Run button (terminal or administrator prompt on a permission error); the agent may suggest one with `::spectoflow suggest`; the Connections tab shows GitHub, GitLab, Vercel, Netlify, Cloudflare and Docker with Install / Connect.

## 1.0.0-rc.5 — after the owner's fourth real run (D96a, D96b, D96c)

- Global progress shows what is built (done + waiting for your validation) as the headline, with the validated share beside it (ring, top meter, phase bars, Info); `stats()` adds `built` / `builtPct`, `pct` unchanged.
- A step can be added to the run in progress when the request really needs work no existing step covers: `spectoflow flow add-step "<Name>" --reason "<why>" [--after|--before <step>] [--cap] [--skill] [--keep] [--json]`; a reason is required, at most `maxAddedSteps` per run (default 2), `dynamicSteps: false` turns it off, an existing step is refused; `next` tells the agent to say so; the dashboard shows an "Added" badge and the reason.
- "Bring the work into my project" no longer fails when the dashboard left unsaved settings in `.spectoflow/config.json`: they are set aside, the merge runs, and they are laid back on top (yours win); a merge that would overwrite other edited files says which, in plain words.

## 1.0.0-rc.4 — after the owner's third real run (D95a, D95b)

- A step switched on in the dashboard installs its module; a step switched on or off before it starts joins or leaves the run in progress; a re-plan (`next --facts`) prepares FACT_DRIVEN steps too.
- `spectoflow next "<request>"` (positional) starts a run.
- Every native tab is visible by default again (Agents & Skills, Backlog, Requests, Info, Documentation, Second brain…), except Notes and Daily meeting.
- One task at a time: `maxParallelTasks` (default 1, Personalize) — the engine's net, `task start` and isolated task runs respect it; `task finish` names the next task.
- "Your turn": a Board banner and a task-drawer panel for tasks waiting for validation (why, what was done, what to check, how) with Validate / Send back (op `task.validate`); a task sent back is handed to the agent on the next `next`.

## 1.0.0-rc.3 — after the owner's first two real runs (rc.2 = D91, D92; rc.3 adds D93, D94; `.claude/worktrees/` gitignored)

### The agent's own git worktree, task history, who is working (D94)

### Added
- **The dashboard follows an agent into the git worktree it made for itself** (Claude Code's auto mode builds in `.claude/worktrees/<name>` and used to leave the dashboard empty): its plans, specs, run, memory and files show, under a banner in plain words, with a **Bring the work into my project** button (a merge that is cancelled on any conflict, refused while the agent still works or your project has unsaved edits; local only). `spectoflow bring` does the same from the agent's side; `next` tells an agent working in a worktree to say so and to bring the work back.
- **A task keeps its history in the plan** (`- log: <time> from → to @who · one line`), with a timeline in the task drawer; `spectoflow task … --note "<what was done / what to check>" [--by <agent>]`.
- **Who is working**: `spectoflow next --by claude-code --model <id>` — shown in the live bar, the run, the step and the task drawers, with the step's persona and skill.
- **The step that is running stands out**: the Board's workflow strip follows the run (done ticked, "In progress" pulsing, upcoming dimmed, skipped crossed out with the reason); same on the Workflow page's run view.
- **Capabilities in plain words** in the dashboard (`intake` → "Understanding the request"…), in six languages, with a sentence on hover and in the step drawer. The ids in your files are unchanged.

### Questions you pick, in any agent; the terminal and the dashboard agree (D93)

### Added
- **Selectable questions in every agent that has the tool.** The brain, the `clarify` skill, the `/sf*` commands and each agent's own root file tell it to put a question as a choice — Claude Code `AskUserQuestion`, Codex `request_user_input` (Plan mode), Kimi `AskUserQuestion`, OpenCode `question`, Gemini `ask_user`, Copilot `ask_user`, Cursor `AskQuestion` (model-dependent) — one at a time, 2–4 options, recommended first with its reason; numbered options when there is no tool. `spectoflow ask --how` names yours.
- **`spectoflow ask`**: a question asked in a terminal session shows in the dashboard (a card that says "asked in your terminal"), and its answer is recorded — also in the spec's decision ledger. `--wait` lets the user answer in the dashboard instead (a browser click on that machine only).
- A step that waits at a gate while the agent asks about it in its terminal is one card, with the Approve button; `flow approve` after a click in the dashboard says "already approved".

### Changed
- A terminal session no longer prints `::spectoflow …` lines (the dashboard's own runs still do): `next` says which surface the agent is on (`SPECTOFLOW_DASHBOARD_RUN=1` marks a run the dashboard started).
- "Let the agent switch workflow steps on and off" is **on by default** (a project whose config.json says `false` keeps it; never disables a step alone).
- A chat run started by the dashboard is told never to use its own question tool, and reminded on every message of a resumed session to put questions through the `::spectoflow ask` line.

### Engine, brain, init (D91)

### Added
- **`spectoflow init` leaves one commit** of its own files (a repository with no commit yet, or none at all — it runs `git init`): without one an agent
  cannot start isolated work (a git worktree needs a commit). Never your files, never a repository that has commits; `--no-commit` opts out.
- **`spectoflow task start|finish|done|block|todo`** moves plan tasks (one line edit; several ids or `T-001..T-005`); `finish` = "to validate" in manual / semi,
  done in autopilot / yolo. The engine does the same at the edges of the implementation step, so statuses stay true even if the agent never calls it.
- **`spectoflow tab [list|enable|disable] <tab>`** switches a dashboard tab on or off ("the task list with statuses" = Backlog).
- `next` names the facts it assumed (an empty project is `type=new`) and hints at what the words of the request suggest (bug fix, auth, payment).
- `spectoflow dashboard|skill|agent create … --print` shows the instructions an agent would get.

### Changed
- **Brainstorm is a visible step of the light install**: it runs the core `clarify` skill (it used to be switched off, its skill being in a module, while the
  questions were asked invisibly inside Spec). An older install whose workflow.md still says `skill:brainstorm` runs it with `clarify`.
- Spec and Plan are skipped for a bug fix, whatever its size.
- "Add a dashboard / a skill / an agent" gives the agent the exact format from the package (no module needed), checks the result by code, carries out a clear
  request instead of proposing, and switches on an existing tab instead of building a copy.

### Dashboard: the agent's work shows, nothing blinks (D92)

### Added
- **The dashboard shows a run your agent drives from its own terminal, live** (D92): a "work in progress" bar (step, who drives it, started / last activity, the Approve buttons when a gate waits, a notification when it ends), the sync indicator, and the *In progress* card naming the running step. The hub now watches `.spectoflow/runs/<id>/`.
- **The Workflow tab shows the run's plan** when a run exists — each step planned / running / done / skipped, the real reason (in your language), the hand-off note, duration and files — with a switch to the workflow-file view and a label saying which one you are looking at.
- **A step drawer** replaces the step popover: what the step does, who does it, how, its rules in plain words, and what happened in this run.

### Fixed
- **The dashboard no longer blinks.** Every refresh rebuilt the whole page (percentage bars counted up from 0 again, animations restarted, tabs were taken out and put back). An unchanged payload now re-renders nothing and a change touches only the nodes that differ; the hub ignores scratch / lock files.
- Plan lines written with `%in-progress`, `%doing`, `%review`, `%to-validate`… are counted as the statuses they mean; *In progress* no longer reads 0 while a step is running.

## 1.0.0-rc.1 — root 1.0.0-rc.1 / server 1.0.0-rc.1 (phase 8b)

Release candidate: stabilisation, docs, compatibility. Install it with `npm install -g spectoflow@next`.

### Added
- **A person can approve a policy gate for a run their own agent started** (D90). `spectoflow next` now tells the agent the exact words
  to say — the dashboard's Approve button, or `cd <project> && spectoflow flow approve <step>` in a terminal window of the user's own —
  and not to approve it itself. A `!` command typed inside Claude Code or Codex has no terminal (measured in both, through a pty), so it
  is refused like an agent's shell. The dashboard gets an Approve / Cancel card in the chat and in the Workflow run bar (the button only
  worked for runs the dashboard itself drove), a notification, and the local-only `flow.approve` operation, which accepts a browser
  page's click and refuses a script.
- **`next` announces what it skips** in one plain sentence to relay ("Skipping Brainstorm and Analysis: small change."): a `when` that does
  not hold (explained by the facts, not the raw condition), a module that is not installed (light install), a step switched off that the
  request would have used. `--json` carries `announcement`.
- **Upgrade compatibility tests** against five generations of real installs (0.23.5, 0.27.2, 0.31.1, 0.36.0, 0.43.0), with the fixtures
  recorded from the release tags by `scripts/record-legacy-fixtures.js`.
- `docs/compatibility.md` (what 1.0 guarantees and the deprecation policy), `docs/migration-1.0.md`, this changelog.

### Changed
- README rewritten around the solo path first (install → `init` → "I want a budget app" → questions → a delivered app), then the team server;
  `docs/ARCHITECTURE.md` and `docs/ROADMAP.md` rewritten for 1.0.
- `demo/` refreshed with `spectoflow update`.

### Fixed
- `spectoflow update` now adds `.spectoflow/runs/` to `.gitignore` (found by the compatibility tests: for every project older than 0.37 each
  run's folder showed up in `git status` and counted against the policy's `limit files`).

## 0.44.0 — phase 8a: the promise, run for real (D89)

- The four reference scenarios were run with Claude Code (`docs/eval-1.0.md`): greenfield budget app all the way to a Docker image delivered
  and health-checked ($1.06, 5m22s, 3 questions), brownfield login, bugfix, contradictory request.
- Fixed what the real runs broke: an empty folder is a *new* project (build steps on from `init`); the agent enters through `spectoflow
  next`, a bugfix included; the stack is proposed at the spec's sign-off; a local delivery is no longer a policy gate; `next --facts
  target=local` prepares the run (Deliver, Security review); `spectoflow flow skip <step>`; `spectoflow workflow enable "<step>"`; the deployed
  stack starts from what is in the project; the project card finds a hand-written test command.
- Eval harness: a per-run budget, `--model`, `--shell`, harness-verified delivery, costs counted once.

## 0.43.0 / server 0.8.0 — phase 7b: enterprise (D88)

- `next` / `done` enforce governance for an agent that drives the flow itself: a spent budget, a policy gate, a forbidden path or too many
  files refuse the call; a snapshot of the folder is compared at `done`; approving a policy gate needs a person at a terminal.
- **Platform deploy modules**: Coolify, Dokploy and Vercel (`spectoflow add coolify|dokploy|vercel`; credentials by environment variable
  only, a platform environment trusted once per machine).
- **`spectoflow import jira`**: Jira Cloud issues → tasks, epics → phases, descriptions → specs; idempotent.
- Server: **OpenID Connect single sign-on** (authorization code + PKCE, discovery, JWKS, a break-glass administrator, "SSO only"); 0.8.1
  fixed a JWKS refetch allowance found against a real Keycloak.

## 0.42.0 / server 0.7.0 — phase 7a: governance (D87)

- **Machine-checked policy**: a fenced ` ```policy ` block in `policy.md` (`gate`, `require`, `signoff`, `forbid path:`, `limit files:`),
  enforced in every mode, yolo included; an unreadable rule refuses the run; `spectoflow policy` lints it.
- **Enforced budgets** (`budgets` per run / day / task, USD and tokens): a run with no room does not start, a run over its cap is stopped.
- **A per-run sandbox** (`sandbox: auto|agent|docker|off`): Claude Code's, Codex's, or `docker run` with only the worktree mounted.
- Server: team budgets per project and per shared account (HTTP 402 over budget), migration `0013`.
- Test hygiene: temp folders are removed when a test process exits; `npm test` fails on a leak.

## 0.41.0 / server 0.6.0 — phase 6b: team repositories, runner, remote deploy (D86)

- **Repositories**: a GitHub App created through the manifest flow, GitLab OAuth, token fallback; commits as the app with the member as
  co-author; the server opens the pull / merge request.
- **The runner image** (`runner/Dockerfile`, compose profile `runner`): a machine in a container with git, ssh, rsync, Claude Code and
  Codex, which the server can provision from a repository.
- **Remote deploy** from the online dashboard (`deliver.run` behind `project.deliver`, ssh or a runner's compose).

## 0.40.0 / server 0.5.0 — phase 6a: team first tier (D85)

- **Agent accounts** (an API key sealed in a vault, or a declared subscription login), shared per project, with a project option to forbid
  personal accounts; the **Connections** page; the vault (`SPECTOFLOW_VAULT_KEY`, AES-256-GCM, key rotation).
- **Audit log** (every relayed op that writes or starts an agent, with the actor) and **finer permissions** (`project.run_agents` split
  from `project.write`, `use_shared_accounts`, `manage_accounts`, `view_audit`).

## 0.39.0 — phase 5: the Studio (D84)

- **Structured questions**: an agent started by the dashboard asks with one `::spectoflow ask {…}` line; the dashboard shows a card with
  the recommended option preselected, and **resumes the same agent session** with the answer. The decision lands in the spec's ledger.
- A live graph on the Workflow tab, a **Costs** tab (what agents reported, never an estimate), a reduced default navigation.

## 0.38.0 — phase 4: local delivery (D83)

- **Agent permission profiles** (`read`, `build`, `deliver`, `yolo`) derived from the mode and the step, for Claude Code and Codex.
- **`spectoflow deliver`**: build, `compose up --wait`, retried health check, smoke test — locally or on a VPS over ssh; `spectoflow env`;
  the `deploy` skill; `check:health` asks the delivered app.

## 0.37.0 — phase 3: the graph engine (D82)

- **`workflow.md` is a graph** run by one engine (`lib/flow/`): `needs`, `when`, `required`, `gate`, `check`, `on-reject`, `max`,
  `profile`, `id`; adaptive by default, bounded reject loops, persisted run state, resume after an interruption. A workflow written before reads
  as the same straight line.
- **`spectoflow next` / `done` / `flow …`** for an agent in its own session, no dashboard needed; the dashboard's Orchestrate uses the same engine.

## 0.36.0 — phases 1 and 2: measurement, a simple core (D81)

- **Light install**: `init` installs the core (18 files, ~73 KB); profiles (`core`, `standard`, `full`) and modules (`spectoflow modules`,
  `add`, `remove`); `update` only handles what is installed.
- **Five commands** `/sf`, `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check` for every agent that supports project commands.
- **Per-viewer preferences** out of the committed `config.json`; `yolo` in the mode selectors.
- A code-maintained **project card** in the project memory; the `clarify` skill keeps a decision ledger and a consistency check;
  `SPECTOFLOW.md` is capped at 12 KB.
- Agent output is decoded (tokens, cost per run); reference scenarios under `eval/`, run by hand.

## 0.35.0 / server 0.4.0 — phase 0: hardening (D80)

- The redesign was decided (`docs/refonte-1.0-plan.md`) and the security findings of its audit fixed: the file explorer normalises paths and
  refuses escaping symlinks; remote callers cannot start agents unless the machine opted in; a safe markdown renderer; anti-framing headers;
  `update` ignores manifest paths outside the project; `dashboard login` refuses plain http except localhost; a lock on `runtime.json`.
- Server 0.4.0: relay replies bound to the target machine, an explicit administrator bootstrap (`node cli.js admin create`), no privilege
  escalation through sharing or roles, revocation closes live connections, limits and rate limits, uniform auth responses, security
  headers, a redacting logger, dependencies upgraded. The long-poll transport and the cPanel guide were removed.
- CI on every push and pull request.

## Before 0.35

See `docs/DECISIONS.md` (D1–D79) and the "What exists" entries in `CLAUDE.md`.
