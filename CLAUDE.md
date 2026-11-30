# CLAUDE.md — developing spectoflow

This repository is the **source of spectoflow**, an agent-agnostic spec-driven development (SDD)
framework with a real-time local control plane. This file orients you to **build spectoflow itself**
(it is not a spectoflow-managed project). Read `docs/` before making changes:
`docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (the full rationale, D1–D90), `docs/compatibility.md` (what 1.0 guarantees — read before changing a format, a flag or a config key), `docs/ROADMAP.md` (what's next).

## What exists (v1.0.0-rc.10 — D101 fixes from the rc.9 real test; rc.8 + repository/CI/secrets (D100a: `lib/repo-publish.js`, `lib/ci-gen.js`, `dashboard/repo-ops.js`), Netlify / Cloudflare Pages / Render (D100b: `platforms-extra.js`, `static-build.js`), small fixes (D100c); rc.7 + contextual help (D99b, `public/help.js` / `help-text.js`, op `costs.runs`) and layout QA (D99a); see DECISIONS D91–D94, D95a, D95b, D96a–c, D97a–d, D98a–c, D99a–b, D100a–c; rc.8 published on npm `next`)

**D100b — three more deploy targets.** `netlify`, `cloudflare-pages`, `render` environment types (`lib/platforms-extra.js`, same trust / `tokenEnv` rules as Vercel; Netlify and Cloudflare tokens are OPTIONAL — the CLI's own login from the Connections tab is used), `lib/static-build.js` (install + build + find `dist|build|out|_site|public|.output/public`; never the project root; Next.js without export says `not-static`), modules `netlify` / `cloudflare-pages` / `render` (opt-in, `requires: ['devops']`, skills `deploy-<platform>`). Cloudflare Pages: preview = a non-production BRANCH (`spectoflow-preview`). Render: REST API with bearer key, no deploy hook, no preview/production. Fingerprints of coolify / dokploy / vercel are unchanged. See DECISIONS D100b. Not tried against real accounts.

**D101 — after rc.9's real end-to-end test (a real Claude Code driving the dashboard).** One thing to approve at the spec's sign-off: `agentGate()` (app.js) steps aside while the agent's own `kind:"approval"` question is pending (`gateQuestionPending()`) or the chat agent is still working (`sseBusy`); the banner / run bar then point to the question. Handlers that `patchKids` keeps read the list / gate AT CLICK (`flowGateButtons`, the "Show them" button, `filterByBar`). Connections: repo state re-read every 6 s while shown + on file events, **Commit** (`repo.commit`, local only, browser click, never a secret-looking file, `lib/repo-publish.js commit()`). `lib/permissions.js`: version probes allowed exactly, the project's start scripts (`startCommands`, from package.json — never `node:*`), `curl` to loopback only with deny rules for the forms that talk past a wildcard (`c.exact` / `c.rules` / `c.denyRules` in the adapters registry; rules measured with a real `claude -p`), `ask.js TRY_NOTE`. Phase bars carry "%". Language is not auto-detected (D101 §7). Caps unchanged: `SPECTOFLOW.md` 11,974 / 12,000.

**D97–D98 — after the owner's fifth real test.** (D97a) `config.models` {default, byPersona, byStep} per agent → `runner.modelFor` + `adapters.applyModel` (registry command only; prompt last), `lib/models.js` dynamic lists, `spectoflow model …` writes one key in the agent's project file (`.claude/settings.local.json`, `.gemini/settings.json`, `opencode.json`), governance key. (D97b) `permissions.js` allows the spectoflow agent CLI + local git + detected test runners (never `flow approve`/`git push`); chat runs in `follow` 's worktree (`chatCwd`) with a `project-state.js` preamble; sessions kept unless lost; `agent-text` messages; `leanRuns` (`--setting-sources project,local --strict-mcp-config` + project `.mcp.json`). (D97c) partial usage for killed runs, `lib/terminal-usage.js` (read-only import of Claude Code / Codex transcripts, workspace state), `lib/pricing.js`, `flow/attribute.js`. (D97d) `flow/kind.js` design vs check steps, `catchUp` / `enabledLate` / `staleAfter`, `flow/catchup.js` one-step catch-up run. (D98a) `lib/agent-stream.js` → `run-delta` SSE, `chat-ui.js` / `chat-logic.js`, `chat.history` (project.read sends the last 40 messages). (D98b) `drawer.js` (one panel, `drawerWidth` pref), `nav-groups.js`, 24px nav icons. (D98c) `command-catalog.js` + `dashboard/run-command.js` (signed one-time offers, no shell, local only, `terminal-launch.js` escalation), `suggest.js` (`::spectoflow suggest`), `connections.js` + `connections` tab, `cmd-ui.js`. Caps unchanged: `SPECTOFLOW.md` 11,974 / 12,000.

**D100a — repository, CI and secrets without a command line (local only).** Connections tab blocks **Repository / Automated checks (CI) / CI secrets** (`public/repo-ui.js`) + an Info "Repository" section; `spectoflow repo [status|create]` and `spectoflow ci init`. `lib/repo-publish.js`: `gh repo create … --push` / `glab repo create` then a plain push of HEAD to origin, private by default, never forced, never a second remote, uncommitted work stops it unless `--commit` (files that look like secrets are never committed for the person), a dry run shows the exact commands; the CLI needs a terminal (an agent has none). Catalog entry `git-push` (a signed Run-button card; pushing stays denied to the agent). `lib/ci-gen.js`: `.github/workflows/ci.yml` / `.gitlab-ci.yml` from package.json / lock files / python / go / rust / Playwright, actions pinned to a major, never overwrites (`.new`). `lib/ci-secrets.js` + op `secret.set`: `gh secret set NAME` / `glab variable set NAME --masked` with the VALUE ON STDIN, in no answer / event / audit line / file; the form is built once and emptied before the request. Ops `repo.status|repo.create|ci.detect|ci.write|secret.set` are local-only (`lib/dashboard/repo-ops.js`; writes need a browser click). `lib/safe-exec.js` is the shared no-shell exec with stdin. See DECISIONS D100a.

**D96 — the owner's fourth real test.** (a) Global progress = built share (done + to_validate) with the validated share beside it (`stats.js` `built` / `builtPct`; `pct` kept for custom dashboards); the hub landing cards still show done/total. (b) `spectoflow flow add-step "<Name>" --reason …` (`engine.addStep`, `step-added` event, `node.added`): a step added to the run in progress when really needed, `dynamicSteps` / `maxAddedSteps` (default 2, governance keys in `run-guard.js`), `--keep` writes it to `workflow.md`, `syncWorkflow` / `replan` keep it, `next` announces it once (`addedSteps`), "Added" badge in the dashboard; not available to dashboard-driven runs. (c) `follow.js` `mergeKeepingSettings`: Bring sets the checkout's unsaved `config.json` keys aside, merges, lays them back (checkout wins), restores the file byte for byte on failure; `GitError.detail` / `.files` for "would be overwritten". Caps: `SPECTOFLOW.md` 11,974 / 12,000, core install 79,937 / 80,000.

**D95b — one task at a time, and "Your turn".** `config.json → maxParallelTasks` (1–50, default 1; `lib/tasks.js` `maxParallel` / `startable` / `limitProblem` / `sentBack`): the engine's net (`task-sync.js`) starts only that many tasks (plan order, a `- note: depends on T-x` waits, owner `ops` never), `spectoflow task start` refuses beyond it (`--json` code `limit`), `task finish` prints "Next: spectoflow task start …", `done <implementation>` reminds of tasks still to do, `worktree.start` answers 409; Personalize has the number input. `lib/validate.js` → `project.read.validation[<id>]` for each "to validate" task (why, the agent's note, REQ ids resolved in the spec named by the plan's `Spec:` line, the card's Run / Test): Board banner `#validateBar` + drawer panel **Your turn** (`yourTurn` in `app.js`), op `task.validate` (relayed, `project.write`): Validate → done `@me`, Send back (comment required) → todo with the comment as history note + task note; `next` / `done` tell the agent what to say to the user, and `next` mentions a task sent back. Caps: `SPECTOFLOW.md` 11,965 / 12,000, core install 79,928 / 80,000.

**D94 — the dashboard follows an agent into its own git worktree.** Claude Code's auto mode builds in `.claude/worktrees/<name>`; `lib/follow.js` (`git worktree list --porcelain`, `worktree.listAll`) picks the worktree whose unmerged
spectoflow work is newer than the checkout's (rule in the file header and D94; task worktrees `spectoflow/<id>` never) and `viewRoot` makes `project.read`, the Files / memory / task ops and the hub's project list read and write there
(config, prefs, runtime stay put); the hub watches it too (4 s poll + watchers). Banner `#followBar` (`flow-view.js`) + **Bring the work into my project** (op `follow.bring`, local only, page's own fetch, `LOCAL_ONLY`): merge `--no-ff`,
aborted on conflict, refused while the agent works / the checkout has edited tracked files; runs copied. `spectoflow bring` (agent side) and `next` / `done` detect a linked worktree and say so (brain item 7). **Task history**: `- log: <time> <from> → <to> @<who> · <note>` sub-bullets
(`store.setTaskStatus`, `task.history`; `task … --note --by`; the engine's net logs `@spectoflow` + the step's `--summary`); drawer timeline. **Who works**: `next --by <agent> --model <id>` → `state.by` / `node.by` (`lib/flow/who.js`), shown in the run bar, step and task drawers.
The Board's strip and the run plan follow the run (done ticked, running pulsing + "In progress", upcoming dimmed, skipped crossed). **Capabilities in plain words** (`public/caps.js`, `cap.<id>` keys, six languages; glossary in `docs/ARCHITECTURE.md`). Caps: `SPECTOFLOW.md` 11,940 / 12,000, core install 79,976 / 80,000.

`init` makes ONE commit of its own files in a repo with no commit yet (`git init` first when there is none; `--no-commit`; `lib/init-git.js`) — a worktree needs a commit. **Brainstorm is a core step**
(`skill:clarify`; installs from before fall back to it in `resolve.js`; `brainstorm` is in `FACT_DRIVEN`). `next` **infers `type=new`** for a project with no code and lists the facts it assumed + hints
(`lib/flow/infer.js`); Spec / Plan skip a bug fix. **Task statuses**: `spectoflow task start|finish|done|block|todo` (`lib/tasks.js`, `task-cli.js`) + the engine's net at the edges of the `implementation`
step (`lib/flow/task-sync.js`). **Customize**: `customize-prompts.expand()` turns the short sentences into full briefs (format from `custom-dashboard.js`, validate, no proposals), applied in `runner.startRun`;
`spectoflow tab list|enable|disable` (`lib/tab-cli.js`; `NATIVE_TABS` and `TAB_INFO` live in `lib/nav.js`); `dashboard create` validates what the run wrote. Caps: `SPECTOFLOW.md` 11,984 / 12,000, core install 79,847 / 80,000.

**The dashboard shows an agent-driven run (D92).** The hub watches `.spectoflow/runs/` and each run folder (ignoring `*.tmp` / lock / swap, `handlers.isNoise`); `project.read` → `flow.run` carries the plan
(`order`, per step `name` / times / `summary` / `artifacts` / `check` / `when` / `why` + `whyCode`, the log tail). `public/flow-view.js` (loaded before `app.js`): the work-in-progress bar (`#liveBar`, hidden on Workflow),
sync indicator, end-of-run notification, the Workflow tab's **This run | Workflow file** switch (`fvRunPlan`), and the **step drawer** (`openStepDrawer`) that replaced the popover; `stats.js` `flowActivity` / `normalizeStatus`.
**No more blinking**: `load()` skips an identical payload, `smartRender()` builds each section into a hidden twin and `public/dom-patch.js` (`patchKids`) merges only the differences (a listener-bearing node is reused
only if identical), `countUp` plays once, nav tabs are not re-inserted. New UI strings go in all six languages (`test/dashboard-live-run.test.js` checks them).

**Questions you pick, in any agent; terminal and dashboard agree (D93).** `lib/adapters.js` registry: per agent `ask: {tool, how}` (Claude Code `AskUserQuestion`, Codex `request_user_input` — Plan mode only, Kimi `AskUserQuestion`, OpenCode `question`,
Gemini `ask_user`, Copilot `ask_user`, Cursor `AskQuestion` — sources in the comment above `ASK`) and `shellEnv` (which agent runs this shell); the root shims say it (CLAUDE.md / GEMINI.md their own tool, the shared AGENTS.md lists them), as do the brain, `clarify`, `/sf`, `/sf-spec`. **`spectoflow ask`**
(`lib/ask-cli.js`, `lib/terminal-ask.js`): record the question BEFORE the native tool, `--answer` AFTER (ledger line via `ask-ledger`), `--wait` = the dashboard can answer (a browser click, local only; the card shows buttons only while a process polls); the card (`app.js` `currentAsk` → `askCard`,
`terminalAskNow`) says "asked in your terminal", read-only; with a gate waiting, ONE card with the Approve button; `flow approve` after a click = "already approved". **No `::spectoflow` lines in a terminal** (`lib/surface.js`: the launcher sets `SPECTOFLOW_DASHBOARD_RUN=1`; `next` prints the surface;
`next --json` → `surface`). `workflowAutoEnable` on by default (absent = on). Caps: `SPECTOFLOW.md` 11,959 / 12,000, core install 79,935 / 80,000. **Not two-way**: a question the agent asked without `spectoflow ask`; a Claude Code `PreToolUse` hook could answer or record (researched, ROADMAP). Not verified with real agents' native tools.

**D95a — the owner's third real test.** `workflow.toggle` ON installs the step's module (`modules.enableSteps`; remote callers refused; the drawer says "Enable step (installs <module>)"); a run follows `workflow.md` for steps not started yet (`engine.syncWorkflow`, `flow.sync` at each `next`, `workflow-synced` event, the dashboard shows the synced view); `flow.replan` runs `prepareSteps` (Deliver after `next --facts target=local`); `spectoflow next "<text>"` = the request; every tab is on by default but `notes` / `meeting` (D84's reduced nav is gone).

## What exists (v1.0.0-rc.1 — see DECISIONS D90)

**Phase 8b, stabilisation: the release candidate.** Root and server are both `1.0.0-rc.1`; nothing is published (npm would take it as `@next`, no tag, no GitHub release).

**A person can approve a policy gate for a run their own agent started.** Measured with real TUIs driven through a pty: a `!` command typed inside Claude Code 2.1.322
and inside Codex 0.166.0 runs with NO terminal (all three streams are pipes), exactly like an agent's shell — so `! spectoflow flow approve` is refused by the terminal
check (`lib/flow/cli.js` `ttyApprove`, unchanged). What works: a terminal window of the user's own, and now the dashboard — whose Approve button only resolved the in-memory
gate of a *dashboard-driven* orchestration (`orchestrate.approve` → `orchestrator.submitDecision`) and answered 409 for a run started by `spectoflow next`. New: op `flow.approve`
(`POST /api/flow/approve`, `ops.js`; **local only**, in `LOCAL_ONLY` of `test/relay-ops.test.js`): reads the stored run, acts only on `driver:'agent'`, approves or cancels the waiting
step, takes the folder snapshot `done` compares with (`agent-guard.takeBase`), refuses a remote caller and any request that is not a browser page's own fetch
(`Sec-Fetch-Site: same-origin` → `ctx.browser`, `handlers.js` — a speed bump against an agent's `curl`, not a wall against a hostile one, said so). UI (`public/app.js`):
`agentGate()` → an Approve / Cancel card in both chat surfaces (`renderApproval`) and in the Workflow run bar, a notification, nothing online. `next` / `done` / the refusal of
`flow approve` hand the agent **the words to say** (`approvalLines`: the dashboard button, or `cd <project> && spectoflow flow approve <step>` in a second terminal window; do not
approve it yourself; then `next`); `next --json` → `refused[].say` and `.approve.command`; the person at the terminal reads "go back to your agent and tell it to carry on".

**`next` announces what it skips** (`lib/flow/announce.js`): ONE sentence at the start of a run — "Skipping Brainstorm and Analysis: small change." — for a `when` that does not hold
(explained by the facts that failed, not the raw condition), a step off that the facts call for whose module is not installed ("optional, not installed in this project") or that is
switched off ("switched off in your workflow"); `FACT_DRIVEN` steps (Deliver, Security review) keep their own "ask" message; an off step the facts do not call for is not mentioned.
`--json` → `announcement` + `announcementItems` (`announce` kept). The brain and `/sf`, `/sf-build` say to relay it. Caps: `SPECTOFLOW.md` 11,899 / 12,000 bytes, core install 79,839 / 80,000.

**Compatibility guarantees.** `docs/compatibility.md` (the contract: markdown formats, the update model and its four migrations, CLI + exit codes + `--json` keys only ever added, config keys,
the `::spectoflow` protocol and ask protocol, relay op names and frames, server migrations; what is NOT guaranteed; deprecation policy: removals only in a major, announced one minor ahead).
`test/upgrade-compat.test.js` upgrades five fixtures with the real `spectoflow update` — the trimmed output of the REAL `init` of 0.23.5, 0.27.2, 0.31.1, 0.36.0 and 0.43.0
(`test/fixtures/legacy/`, recorded from the tags / commits by `scripts/record-legacy-fixtures.js`; before a release changes a format, record the previous release and add it): each
gets a user's work and edits and must end working (`project.read`, `spectoflow policy`, `next` / `done` through its old `workflow.md` to the end) with all of it intact. Found and
fixed: `update` never added `.spectoflow/runs/` to `.gitignore` (every run showed in `git status` and counted for `limit files`); a `workflow.md` of bare step names (the oldest format,
what `demo/` had) gave steps with no persona — `lib/flow/resolve.js` `KIT_STEPS` now maps a step with no capability and a kit name to the kit's capability and skill (the file is not
rewritten); the dashboard's update banner compared `1.0.0-rc.1` as `1.0.0` (`semverLess` understands a prerelease).

**Docs.** README rewritten around the solo path (install → `init` → "I want a budget app" → questions → delivered app, with the real numbers of `docs/eval-1.0.md`), then the team server;
`docs/ARCHITECTURE.md` rewritten (flow engine, governance, ask protocol, delivery, hub, memories, server); `docs/ROADMAP.md` (post-1.0 from the known limits of D84–D90);
`docs/migration-1.0.md`; `CHANGELOG.md` (0.35 → 1.0.0-rc.1). `demo/` refreshed with `spectoflow update` (0.31.0 → 1.0.0-rc.1; its `workflow.md` is the kit's now, `agents: ["claude"]` pinned in its config).

**Verified:** root 1060/1060, server 269/269, leak guard green; the approve card, its click and its removal in headless Chrome; a real hub over HTTP (a script is refused, a page's fetch accepted); `!`
under real Claude Code and Codex TUIs. A real run after these changes (Claude Code with Sonnet, a Haiku user, the brownfield-login scenario: PASS, 4 questions, $0.70, 3m20s): the agent relayed the announcement sentence, installed the security module and switched the review on because the task touches auth, stopped at the Plan gate for the spec's sign-off, and at the Security review's policy gate said — nearly word for word — what `next` hands it (the dashboard button, or `cd <project> && spectoflow flow approve security-review` in a second terminal) without running `flow approve` itself; one run, not a statistic, and the scorer still flagged 2 turns with several questions at once. **NOT verified:** Codex end to end, MySQL / PostgreSQL, a live GitHub / GitLab, a real agent following the new approval wording over many runs.
Open issues are in `docs/ROADMAP.md`: session expiry / back-channel logout, group → role mapping, several OIDC providers, MySQL / PostgreSQL migration tests, dashboard "started by", bundled
questions, a long-running server under the permission profile, a host-side approval confirmation.

## What exists (v0.44.0 — see DECISIONS D89)

**Phase 8a, the promise run for real.** The four reference scenarios (`eval/`) were run with Claude Code (Sonnet agent, Haiku simulated user),
the greenfield one all the way through `spectoflow deliver`: 19 scored runs, **$11.57** of the $12 cap, results in `eval/results/` (gitignored) and
the table + fixes in `docs/eval-1.0.md`. Last runs: greenfield **PASS** (3 questions, stack proposed at the spec's sign-off, 6/6 steps through
`next`/`done`, 18 tests, Docker delivered and re-delivered by the harness, $1.06, 5m22s), brownfield-login PASS ($0.56, stops at the Security review's
policy gate), bugfix PASS ($0.23), contradiction PASS ($0.35). Codex could not be run (no model its account accepts).

**Harness** (`eval/run.js`, `score.js`, `agents.js`): `--budget` (Claude's own cap per turn + `budgets.perDay` + usage recorded per turn),
`--model` / `--sim-model`, `--shell=none|build|deliver` (the product's permission profile widened for the spectoflow loop; Docker = compose / build /
inspection only), this checkout's `spectoflow` first on the agent's PATH and a throwaway `SPECTOFLOW_HOME`; a resumed session's cumulative cost counted once
(`agent-output.parseAll` returns `sessionCost`); the simulated user reads a message that does not end on a "?" and says whether the agent waits (an answer =
a counted question) or not (`CONTINUE:` = a counted nudge, then `stalled`); a `deliver: true` scenario is verified by the harness itself (`spectoflow deliver
--json` replayed + HTTP probe + `compose down`); scores: ledger by source, bundled questions, stack proposed, tool calls, refused commands, flow steps and
skip reasons, CLI usage. **Fixes the real runs forced:** an empty folder is a NEW project (`workflow-detect` phase `new`: build steps on from `init`;
documents without code stay the design phase; the devops module leaves Deliver on); the brain enters through `spectoflow next` (it was never called), says what
`target` is, forbids bundled questions, makes the spec's sign-off the Plan gate's answer, never Quick for a new app, installs modules without asking
(`SPECTOFLOW.md` 11,987 bytes, core install 79,923 of 80,000); the kit's Deliver step lost its blanket `gate:policy` (D88 had made a local delivery impossible for an
agent), Spec and Plan `when:size>=standard||type=new`; `next --facts target=local` prepares the run (`flow/index.js` `prepareSteps`: Deliver and Security
review, their module installed, while the first workflow review is pending or `workflowAutoEnable`; else the plan flags `wanted` and `next` says to ask);
`spectoflow workflow enable "<step>"` (`modules.enableSteps`); `spectoflow flow skip <step>` (`engine.skip`: one step turned down, the run goes on); the
deploy skill: the stack starts from what is in the project (`env_file` `required: false`, generated secrets in the volume — a run deleted its `.env` to obey the
policy and the stack could not restart); the card's `Test:` part is found in a hand-written line. **Still failing:** a policy gate needs the user's terminal (the
brownfield flow stops there); bundled questions still happen; skipped steps are not always passed on; no long-running server under this permission profile.
Root 1023/1023 (985 before), leak guard green.

## What exists (v0.43.0 / server 0.8.0 — see DECISIONS D88)

**Phase 7b, enterprise: governance for an agent that drives the flow itself, OIDC single sign-on, Jira import, platform deploy modules.**

**`next` / `done` enforce what they can** (`lib/flow/agent-guard.js`; the simple local mode has no supervising process, so this happens at the two moments
spectoflow is called). `next` refuses when the day / task budget recorded so far is spent (`budget-exceeded`, exit 1, a log line, nothing starts), does not
hand out a step behind a **policy gate** (it stays `awaiting_approval`; the text and `--json` carry the question for the user; exit 1 when nothing else can
proceed — NOT `awaiting_answer`, which is the free-text state), and when a step starts it keeps a **snapshot of the folder** in `runs/<run>/guard-<step>.json`
(`lib/run-guard.js` now has `snapshot()` / `begin({base})`: base commit, fingerprints of the files `forbid` matches — gitignored `.env` included —, files
already modified, the governance keys of `config.json`). `done` compares: a forbidden path, `policy.md`, a governance key, or more files than `limit files:`
→ refused, the step stays `running`, `policy-refused` in the log. `flow approve` of a policy gate / sign-off needs a person at a terminal (`main(argv,
{approve})` is injectable; `--deny` needs none). `done --tokens N --usd X` records agent-reported usage as the `agent-session` agent. Not possible without
a process that owns the agent: stopping mid-step, metering a session, resisting an agent that aborts and restarts the run (it moves the base) or fakes a
terminal — said in the code, `SPECTOFLOW.md` and D88.

**Platform deploy modules** (`lib/platforms.js`, `lib/environments.js`, `lib/deliver.js`): environment types `coolify`, `dokploy`, `vercel`; modules
`coolify` / `dokploy` / `vercel` (`requires: ['devops']`, a short `deploy-<platform>` skill each, `modules.add` brings `devops` along). Coolify: `POST
/api/v1/deploy?uuid=…`, then `GET /api/v1/deployments/<uuid>` until finished / failed / cancelled-by-user (bearer, abilities deploy + read). Dokploy:
`POST /api/application.deploy | compose.deploy` (`x-api-key`; the answer has no deployment id, so the list is read before and the NEW deployment followed until
done / error / cancelled). Vercel: `vercel pull --yes --environment=…`, `vercel build [--prod]`, `vercel deploy --prebuilt [--prod]` (a preview unless
`production: true`; the token reaches the CLI through `VERCEL_TOKEN`; without a configured `url` the printed deployment URL is health-checked). The
**credential is never in config.json**: `tokenEnv` names the variable; and because config.json is committed and the address decides where a token goes, a
platform environment must be **allowed once per machine** (`~/.spectoflow/trusted-platforms.json`, bound to type + address + variable + resource ids;
`spectoflow env add` allows, `env trust <name>` for a cloned one; `lib/platforms.js` `credentials()`). `target=platform` (the shipped gate asks), never offered
from the online dashboard. `deliver.run` takes injectable `api` / `exec`; `defaultExec` now returns `stdout` apart. Codes: `untrusted-platform`,
`platform-auth|-not-found|-unreachable|-failed`, `deploy-failed|-timeout`, `vercel-missing`, `pull-failed`.

**Jira import** (`lib/jira.js`, `lib/jira-cli.js`, `spectoflow import jira`): a LOCAL CLI (markdown written on the machine; no server page, no relayed op,
no dashboard UI — a team version would hand a member the owner's Jira account and needs its own decision). Jira Cloud REST v3 `GET /rest/api/3/search/jql`
(token-paged, JQL must be bounded), Basic email:token kept in `~/.spectoflow/jira.json` (0600) or `JIRA_*`; `login`, `projects`, `filters`, `--project`,
`--epic`, `--filter`, `--jql`, `--pick`, `--all`, `--as=request`, `--update`, `--dry-run`, `--limit`. Tasks go to `plans/jira.md`, an Epic parent is the phase,
the ADF description becomes `specs/jira/<KEY>.md` (`adfToMarkdown`), status CATEGORY → todo/in_progress/done (+ review/blocked names, `config.json →
jira.statusMap`), and the note `source: KEY <url>` is the link AND the idempotency key (key + host); `--update` only moves forward. Jira text is data: titles
cannot carry `@owner ~level %status`, links are http(s)/mailto only, keys are validated.

**Server 0.8.1 (0.8.0 — OIDC, run for real against Keycloak 26, D88: the JWKS refetch allowance no longer counts the first read)** (`server/src/oidc.js` protocol, `oidc-login.js` account resolution, `routes/oidc.js`, migration `0014`: `oidc_config`,
`user_identities`, `oidc_flows`, `users.break_glass`, permission `platform.manage_sso`; docs `server/docs/oidc.md`). Authorization code + PKCE S256 + state +
nonce; discovery (issuer must match exactly), JWKS cache with one rotation refetch per minute; the ID token is validated with `crypto` — RS256 / ES256 only,
`none` / HS* / `crit` refused, `iss` / `aud` / `azp` / `exp` / `iat` / `nbf` / `nonce` / `sub` / `at_hash`. A sign-in is tied to the browser that began it
(`spf_oidc` cookie, hashed state in `oidc_flows`, consumed on first use). Account: `(iss, sub)` identity → else allowed domain (required to create or link) →
link an existing account only if the admin allowed it AND `email_verified` (an account whose e-mail was never verified loses its password and sessions) →
auto-provision (needs domains; default platform role, never Platform Admin) → refuse; `trustUnverifiedEmail` creates (never links). Admin page `/admin/sso`
+ `/api/admin/oidc` (discovery read before saving; client secret sealed in the vault — `SECRET_COLUMNS` — never returned). "SSO only" turns password
sign-in / sign-up / reset off except for the **break-glass** administrator (`node cli.js admin break-glass`; the server will not save SSO-only without one;
everyone else gets the same 401 as a wrong password). The login page has the provider button, a `viewport` meta and a phone-safe layout; failures end on
`/login?sso=<code>` with fixed messages. Audit: `auth.oidc_login|_provisioned|_linked|_failed`, `oidc.config_set|_removed` — the audit redactor masks any key
containing `passw`, so the field is `preLinkReset`. Request logs scrub `code` / `state`. Existing tests that pinned the migration chain and the permission
catalog (16 rows) were updated.

**Verified:** root 985/985, server 268/268, leak guard green; the real binary in a real git repo (`next` / `done` refusals, the gate, approval without a
terminal); the REAL server process + a fake OIDC provider with real keys + **headless Chrome** doing a full sign-in (user, identity and audit rows checked;
screenshots of the login page desktop / phone, a forged-token failure, SSO-only); Coolify's HTTP transport against a local server; the Jira CLI against a fake
Jira over real HTTP. **NOT verified:** a real Google / Entra / Okta / Keycloak / GitLab, a real Jira, Coolify, Dokploy or Vercel account, MySQL / PostgreSQL
for `0014`. Known limits: removing someone at the provider does not end their open sessions (no expiry, no back-channel logout, no admin revoke button);
one provider per instance; no group → role mapping.

## What exists (v0.42.0 / server 0.7.0 — see DECISIONS D87)

**Phase 7a, governance: machine-checked policy, enforced budgets, a per-run sandbox.** None of it is negotiable by mode: yolo asks the
same questions. **Policy** (`lib/policy.js`): `.spectoflow/policy.md` keeps its prose and gains a fenced ```` ```policy ```` block of rules, `- <kind> key:value`:
`gate` (approval before a step, every mode — a policy gate), `require` (the step cannot be skipped by its `when`, runs even when switched
off in `workflow.md`; a `require` that picks no step refuses the run), `signoff` (the step finishes, then waits in `awaiting_approval` with
`stage:'signoff'` until a person signs it off), `forbid path:<glob>,…`, `limit files:<n>`. `on:` selects steps (`cap`, `profile`, `skill`, `step`
— `expr.STEP_FACTS`), `when:` selects tasks (the `expr` facts); `lib/flow/expr.js` gained a schema parameter. A rule that cannot be read is an
error with its line, and `runner.startRun` / `flow.startRun` refuse (fail closed; `spectoflow policy [--json]` lints). The engine takes the rules
as `plan(…, {policy})`, keeps them in `state.policy.rules` (a mid-run edit of the file cannot relax the run), and `begin`/`complete`/`approve`/
`interrupt`/`resume` know the sign-off stage (the orchestrator asks again after a restart). `lib/run-guard.js` watches what ONE run writes —
a walk fingerprints the files a `forbid` pattern matches (it sees gitignored `.env` files; exact-file patterns are stat'ed, not walked), `git status` +
commits give the file count, and `config.json`'s governance keys (`budgets`, `sandbox*`, `remoteRuns`, `runners`) are compared — and the run fails
with `run.policy` (`run-end.policy`; the step fails with `policy: …`); `isolation.js` re-checks the branch's own diff before merge / PR / push
(`policyCheck`, 409) and the drawer's diff carries `policy`. `.spectoflow/policy.md` is a built-in forbidden path. `spectoflow deliver` asks a
person for a gated target (a TTY prompt; no terminal = refused, `policy-approval`). The shipped template carries four default rules. Prose-only files
behave as before.

**Budgets** (`lib/budget.js`, `config.json → budgets {perRun, perDay, perTask, tokens:{…}}`, local only — `settings.save` ignores it from a remote caller
and refuses invalid values with 400). `runner.startRun` works out the room (today's and the task's spend from `runtime.usage.byDay/byTask`, the
server's `budget` from the op frame) and refuses with `budget-exceeded` when there is none; `agent-output` parsers gained `progress()` (Claude: usage
of each API message, once per message id; Codex: per turn) fed to a meter that SIGTERMs the agent at the cap. Tokens are exact; Claude Code reports
its cost only in the final `result`, so USD mid-run is an ESTIMATE from the unit price this project's earlier runs of the same model reported
(`rateFor(byModel)`; the ratios output 5× / cache read 0.1× / cache write 1.25× or 2× were confirmed on real runs and predict a real run exactly);
no earlier report = no live USD stop, said once. A stopped run is `stopped` + `stopReason`, its usage is `partial` with `costEstimated` (kept
in `usage.estUsd`, never in `costUsd`, never in `byModel`); `engine.complete({budget})` makes the step `blocked` (`budget-exceeded: …`; `resume`
retries). Agents that report nothing: said once (`runtime.budget.warned`). `runtime.budget.last`, `costs.summarize(rt, {budgets})` → the Costs tab
budget card (bars, last stop, warnings, a form shown locally only) and `project.read.costs.budget`. Summaries and meeting notes check the day budget.

**Sandbox** (`lib/sandbox.js`, `config.json → sandbox: auto|agent|docker|off`, `sandboxNetwork`, `sandboxAllowDomains`, `sandboxDocker`). `decide()` →
want / kind / refuse; `permissions.resolveProfile` makes yolo need a usable sandbox (else `deliver`, reason `sandbox-unavailable`); a remote run in a
yolo project with none is refused; an explicit `agent`/`docker` that cannot be honoured refuses every run. Claude Code: `--settings` JSON
(`sandbox.enabled`, `failIfUnavailable`, no unsandboxed retries, `denyRead` of credential folders, a registry-only allow-list; Bash allow-list
stays the authority below yolo). Codex: `--sandbox workspace-write` (yolo = contained, not `--dangerously-bypass…`). Docker: `docker run --rm` with the
worktree at the same path, the repository read-only except the worktree's own git folder, named env vars only, host uid, `--cap-drop=ALL`, image
`spectoflow-runner` (phase 6b) by default. Availability: Claude needs bwrap + socat + a user namespace (probe `unshare -Ur`; found with a real run
— this machine has the first two and no namespace, and `failIfUnavailable` made every command refuse), Codex `codex sandbox -- true`, docker
`info` + `image inspect`. The run record keeps `sandbox:{kind,reason,code?}`; a missing sandbox is said once in the chat.

**Server 0.7.0.** Migration `0013`: permission `project.manage_budgets` (Owner, Admin, admin-like custom roles), `project_budgets` (per project and per
shared account: per-run USD, per-day/month USD, per-day/month tokens) and `usage_ledger` (one row per finished run, unique `(project, run)`, by UTC day
and month). The relay records `run-end` events and the run records of every snapshot (the copy sent to browsers loses `startedBy`/`account`), refuses
`RUN_OPS` and a non-cancelling `orchestrate.approve` over budget with **402** before any key is decrypted (audit `run.refused`), and puts the room
left on the op frame (`budget`). `routes/budgets.js`: `GET|PUT /api/projects/:id/budgets`, `DELETE …/:scope`, page `/projects/:id/budgets`
(`budget.set|remove` audited — as text: the audit redactor masks any key containing "token"); `project.read` carries `serverBudget`.

**Test hygiene.** `test/helpers/tmp.js` `tmpDir()` removes what a test file made when its process exits (80 files migrated; a copy for `server/`);
`scripts/test.js` (what `npm test` runs, both packages) fails a run that leaves a new `stf-*` entry in the temp dir;
`test/tmp-hygiene.test.js` guards the helper, the wrapper and any new test file that makes a temp folder another way.
Verified with the real thing: a real `claude -p` (haiku) stopped mid-run by a $0.001 per-run budget after the first model message (estimated
$0.0052 against the $0.0057 the earlier run really reported), the day ceiling refusing the next run; a real docker container (alpine) running a fake agent
as the host user, seeing only the mounted folder; a real Claude run told by the policy note not to write `.env` complied; headless Chrome of the Costs and
Info tabs. NOT verified: Claude's own sandbox working (this kernel forbids the user namespace — only its fail-closed behaviour), a full Codex run, a
Docker image built from `runner/Dockerfile` used as the sandbox, MySQL/PostgreSQL for migration `0013`, a real team server fed by a real machine
(tested with the relay driven by frames).

## What exists (v0.41.0 / server 0.6.0 — see DECISIONS D86)

**Phase 6b, team: repositories, the runner image, remote deploy.** Repositories (`server/src/repos.js` + `routes/repos.js`, UI =
the "Repositories" section of `/connections`, `routes/repos-page.js`; docs `server/docs/repositories.md`): a **GitHub App per
instance** created through the manifest flow (the server builds the manifest from `BASE_URL`, the admin's browser posts it to
GitHub, the callback converts the code and seals app id / private key / client secret / webhook secret in the vault); members
**Connect** through the App's OAuth sign-in (state + PKCE, one-time `oauth_states`) — the `installation_id` of the setup redirect is
never trusted, it must be listed by `GET /user/installations` for that member and the user token is thrown away; installation
tokens are minted on demand (JWT RS256 via Node `crypto`, narrowed to one repository, contents + pull requests, never stored).
**GitLab** (gitlab.com or self-managed): the admin pastes an OAuth application (scope `api`), members connect with PKCE, access
+ refresh token sealed, refresh rotated and stored first, serialised per connection. **Token fallback** for both (validated against the
provider, sealed). Tables `integrations`, `repo_connections`, `project_repos`, `oauth_states` (migration `0012`, new platform
permission `platform.manage_integrations`); `vault.js SECRET_COLUMNS` lists the new sealed columns (rotation covers them).
**Commits as the app, member as co-author**: `lib/repo-auth.js` (shared, zero-dep, copied into the server image — the credential
shape a machine accepts, `Co-authored-by` trailer, the git auth header) and `lib/team-repo.js` (clone / ff-sync / `pushTask`: the task
branch becomes ONE commit by the app on top of where it started, pushed to `spectoflow/<id>` only, never forced over commits it did
not push). The co-author's email is the member's only when verified, else a noreply address. The server opens the PR/MR through the
provider API and tells the machine (`repo.pr`). Server → machine frames: `op` frames now carry an optional `repo` credential
(`hub-server.js execOp`, `ops.js` `repo.sync` / `repo.push` / `repo.pr` — remote-only, NOT routes, absent from `OP_PERMISSIONS`; the
relay's new `callMachine` sends them) and a new `provision` frame. **The runner**: `runner/Dockerfile` (Node 22, git, ssh, rsync,
spectoflow from this checkout, Claude Code 2.1.311 and Codex 0.168.0 pinned, user `node`, volumes `/workspace` and `/home/node`), a
`runner` profile in `docker-compose.yml`, `spectoflow dashboard --foreground`; configured by `SPECTOFLOW_SERVER_URL` +
`SPECTOFLOW_MACHINE_TOKEN` (`hub-server.js effectiveRemote`, same https rule as `dashboard login`), `SPECTOFLOW_RUNNER=1` makes the
hello say `runner:true` and lets `lib/runner-host.js` accept `provision` (clone with a short-lived credential, `spectoflow init` if
needed, `remoteRuns: true` kept out of git, register + publish). Subscription logins are the operator's own (`docker compose exec
runner claude login`). **Remote deploy**: `deliver.run` is relayed with `project.deliver` (audited with the actor); the machine allows
it only with `remoteRuns`, a named environment, and type `ssh` (or `compose` on a runner); `runtime.delivery.startedBy`;
`project.read` → `delivery.remote`; the shared dashboard offers Deliver online for those and "Open a pull request" in the task drawer
(`project.read` carries `repo`). Verified: the real runner image built and connected to a real `--insecure-dev` server, headless
Chrome of the section (desktop/phone), real `git` for clone/sync/push; NOT with a real GitHub or GitLab (no credentials: the server's
side is tested against a scripted one), a real agent login or a real ssh deploy.

## What exists (v0.40.0 / server 0.5.0 — see DECISIONS D85)

**Phase 6a, team first tier: agent accounts, vault, audit, fine permissions.** A member keeps agent accounts at the server page
`/connections` (`server/src/routes/connections.js`): an **API key** (sealed in the vault, shown afterwards only as `…abcd` + a
fingerprint) or a declared **subscription login** (a record of "signed in to the official CLI on machine M" — spectoflow never
collects or relays a subscription token; sharing one shows the vendor-rules reminder and needs `acknowledged: true`, and only works
for a project on that machine). A member with `project.use_shared_accounts` shares an account on a project; `project.manage_accounts`
(Owner/Admin) removes others' shares and forbids personal accounts (`projects.forbid_personal_accounts`). Vault: `server/src/vault.js`,
AES-256-GCM under `SPECTOFLOW_VAULT_KEY` (envelope `v1.<keyId>.<iv>.<tag>.<ct>`, AAD binds it to `agent-account:<id>`; no key → the
server runs but refuses to store; malformed key → refuses to boot; `--insecure-dev` → ephemeral key), `node cli.js vault key|status|rotate`
(rotation is one transaction; `SECRET_COLUMNS` is where 6b's repo tokens register). Secrets are never returned by an API, page, log
(Fastify `hooks.logMethod` scrubs, `server/src/audit.js` `redact`) or audit entry — `server/test/no-secret-leak.test.js` greps responses,
logs and every table. **Which account a run uses** (`server/src/accounts-resolve.js`, called by the relay for `RUN_OPS`): the member's saved
choice (`project_members.preferred_account_id`) → their own account for the project's agent → a shared one → the machine's own login;
forbidden personal accounts with no shared one = 403. The op frame to the machine now carries `actor:{userId}` always and, for a run,
`account:{id,kind,agent,secret?}` (key decrypted only then, sent to that machine's socket only). Hub side: `lib/agent-accounts.js` (shared,
zero-dep, copied into the Docker image — `server/test/docker-image.test.js` guards the COPY list; the image used to lack
`inject-design.js`) holds the verified API-key variables (`claude` ANTHROPIC_API_KEY, `codex` CODEX_API_KEY, `cursor` CURSOR_API_KEY, `gemini`
GEMINI_API_KEY — other agents take a subscription declaration only), `fromOpFrame` validates the wire reference, `hub-server.js execOp` →
`ops.js runIdentity` (also refuses an account for another agent) → `runner.childEnv(remote, account)` puts the key in that ONE child's env
(never `process.env`, disk, events) and `startRun` records `startedBy:{userId,via:'online'}` + `account:{id,kind,agent}` on the run (also per
orchestration step, isolated work, summaries). `config.remoteRuns` still gates everything. **Audit**: `audit_log` + `server/src/audit.js`
(auth events, role/sharing changes, account/secret/policy changes, vault rotation, every relayed op that writes or starts an agent with
status, a short target and harmless facts — never a prompt/file content/key; salted IP hash), read at `/projects/:id/audit` /
`GET /api/projects/:id/audit?limit&before&action` (`project.view_audit`) and `GET /api/admin/audit`. **Permissions**: `project.run_agents`
split from `project.write` (the relay needs it for `run.start`, `chat.summarize`, `orchestrate.*`, `ask.answer`, `worktree.start/feedback`
— `ask.answer` is no longer `project.write` as the 0.39.0 entry says), plus `use_shared_accounts`, `manage_accounts`, `view_audit`,
`deliver` (6b); migration `0011` keeps existing roles working. Repo connections (GitHub/GitLab), the runner image and remote deploy are
6b. Verified with the real server process + a real hub + a fake `claude` + headless Chrome (desktop/phone); not with a real `claude`/`codex`
key, MySQL/PostgreSQL, or a full `docker compose up`.

## What exists (v0.39.0 — see DECISIONS D84: phase 5, the Studio)

**Structured questions, session resume, live graph, Costs, reduced nav.** `lib/ask.js` is the protocol: an agent started by
the dashboard prints ONE line `::spectoflow ask {"question","options":[{label,description,recommended}],"multi","allowOther",
"ledger","spec","role"}` (bounded, options numbered `o1…` by us, idempotent normalisation, answers built from option ids only;
the plain final-"?" line stays as a free-text fallback). `runner.js` parses it: a chat run leaves `runtime.ask`, a workflow step
goes `awaiting_answer` with `n.ask` (`lib/flow/engine.js`). Op `ask.answer` (route `/api/ask/answer`, in the relay's
`OP_PERMISSIONS` as `project.write`; `test/relay-ops.test.js` forces every op to be relayed or local-only on purpose) validates,
records the choice in the spec's `## Decisions` through `lib/ask-ledger.js` (only a `.md` under the specs folder), then resumes.
Sessions: `lib/agent-output.js` captures `session_id` / `thread_id` (validated, never an option) and the model; the registry
(`adapters.resumeArgs`) holds `claude --resume <id>` / `codex exec <opts> resume <id>`; `runner.usableSession` resumes only the
same agent + registry command + same cwd, < 48 h, else a fresh run with a compact hand-off. The chat continues its session by
default (`runtime.sessions.chat`; Clear/Summarize reset it); a step resumes after an answer (`n.session`). A resumed Claude run
reports the session's CUMULATIVE `total_cost_usd`, so its own cost is the difference. Costs: `runtime.usage` gains
`byModel/byStep/unreported/costRuns`, steps keep books (`engine.recordRun`), `lib/costs.js` → `project.read.costs` → the **Costs**
tab (honest "not reported", never an estimate). Workflow tab: live run bar, `?` on the asking step, `↺ n/max`, skip reasons on the
step, per-step cost. Nav: `lib/nav.js` (→ `P.nav`) — a new project shows every tab but the opt-in Notes and Daily meeting (D95a; D84 had reduced it to six); `templates/config.json` no longer carries `navTabs`, a saved list is kept (new tabs are inserted after
their predecessor), `settings.save {navTabs:null}` resets. `NATIVE_TABS` is now 15 (`ops.js` + `app.js` + `ROUTES`).
Verified with a real `claude -p` (same session id after the answer) and a real headless Chrome; not with a full Codex turn.

## What exists (v0.38.0 — see DECISIONS D83: phase 4, local delivery)

**Agent permission profiles + `spectoflow deliver`.** The agent registry (`lib/adapters.js`) maps `permissions:
{ read, build, deliver, yolo }` to extra CLI args for Claude Code (`--allowedTools` allow rules, `--permission-mode
dontAsk|acceptEdits|bypassPermissions`, never ending on a variadic flag) and Codex (`--sandbox`, `approval_policy="never"`,
`--dangerously-bypass-…`); `lib/permissions.js` picks the profile (step `profile:` × `config.mode`; yolo only when the cwd is a
real isolated worktree — `worktree.isIsolated`; else deliver; remote callers capped at build; a `read` step stays read) and
`runner.startRun({ profile })` applies it only to the registry's own command (custom runners untouched; project commands for the
allow-list come from manifests, never `memory.md`). `lib/environments.js` validates `config.json → environments` (`compose` |
`ssh`, hostile-input safe; an implicit `local` when a compose file exists); `lib/deliver.js` (no shell, injectable exec/http):
docker/compose preflight → `compose build` → `up -d --wait` → retried HTTP health → Playwright smoke spec or HTTP smoke; ssh =
`rsync` (no `--delete`, no `.env`) + remote `docker compose up --build --wait`; failures carry codes (`docker-missing`,
`docker-daemon`, `compose-missing`, `no-compose-file`, `build-failed`, `up-failed`, `health-failed`, `smoke-failed`,
`ssh-failed`…); last result in `runtime.delivery`. `check:health` now asks the app (`lib/flow/checks.js` → `deliver.checkHealth`)
and the run's `target` fact comes from the environments. CLI: `spectoflow deliver [--env] [--json]`, `spectoflow env
[list|add|remove]` (`lib/deliver-cli.js`). Skill `templates/skills/deploy` lives in the `devops` module (opt-in, not core or
standard). Info tab: *Delivery* section + a **local-only** Deliver button (`deliver.run`, absent from the relay's
`OP_PERMISSIONS`; online deploy is phase 6). Project card gains a `Deliver:` line. Verified with real Docker, real `claude -p`;
not with a real ssh server or a real Codex run (see D83).

## What exists (v0.37.0 — see DECISIONS D82: phase 3, the graph engine)

**`workflow.md` is a graph, run by one engine.** Same one-line steps; `{…}` gains optional keys (`needs`, `when`, `required`,
`gate:user|policy`, `check:test|health|artifact`, `on-reject` + `max`, `id`, `profile`) — an old file is the same straight
line. `lib/flow/`: `expr.js` (no-eval condition language over size/type/touches/target/rigor/mode), `parse.js` (graph +
errors with line numbers; `store.readWorkflow` keeps its shape, `readWorkflowGraph` adds the rest), `engine.js` (pure
state machine: plan/next/begin/approve/complete/answer/replan/interrupt/resume; adaptive vs strict, rigor presets, gates by
mode, bounded reject loops), `runs.js` (`.spectoflow/runs/<id>/state.json` + `log.jsonl`, gitignored, locked), `checks.js`
(test = the card's `Test:` line run without a shell; artifact; health = asks the delivered app, since 0.38), `index.js` (the service), `cli.js` →
`spectoflow next|done|flow` for an agent with no dashboard. `dashboard/orchestrator.js` drives the same engine (mirror in
`runtime.orchestration`, briefs between steps, `awaiting_answer`, `orchestrate.resume`, `config.flowParallel`); the Workflow
tab draws the graph. (`orchestrate.resume` is relayed like the other run ops.)

## What exists (v0.35.0 — see DECISIONS D80)

**Redesign 1.0 decided; phase 0 (hardening) shipped.** The plan is `docs/refonte-1.0-plan.md` (phases 0–8:
hardening → measurement → simple core → graph engine → local delivery → Studio → Team → governance → 1.0).
Phase 0: file explorer normalises paths and refuses escaping symlinks; remote callers cannot start agents unless
`config.remoteRuns` is set locally (then only the registry command); `public/md-lite.js` is the safe markdown
renderer; remote-run learns always go to "To confirm" (`SPECTOFLOW_REMOTE_RUN=1`); hub anti-framing headers;
`update` ignores manifest paths outside the project; `dashboard login` refuses plain http except localhost;
`lib/lock.js` guards `runtime.json` (`store.updateRuntime`), one chat run at a time (409); CI on push/PR.
`server/` 0.4.0: relay replies bound to the target machine, explicit admin bootstrap (`node cli.js admin create`),
no privilege escalation through sharing/roles, revocation closes connections, limits/rate limits, uniform auth
responses, security headers + Origin check, redacting logger, deps upgraded. Long-poll transport and the cPanel
guide removed — WebSocket only, Docker or Node on a machine.

## What exists (v0.36.0 — see DECISIONS D81: phases 1 and 2)

**Also in 0.36.0.** Phase 1: `lib/agent-output.js` decodes Claude Code `stream-json` and Codex `--json` output
(text still flows to the sentinel pipeline), `lib/usage.js` records tokens/cost per run and in `runtime.usage`;
`eval/` holds reference scenarios run by hand (`node eval/run.js --agent=claude --scenario=bugfix`), never in
`npm test`. Phase 2a: `lib/project-card.js` writes a code-maintained **Project** section at the top of
`.spectoflow/memory.md` (`spectoflow context [--refresh]`); the `clarify` skill keeps a decision ledger
(`## Decisions`, `D-001…`, helpers in `lib/ledger.js`), a hidden coverage rubric and a consistency check;
`SPECTOFLOW.md` cut to ~10 KB (capped at 12 KB by a test); `mode: yolo` accepted.

**Light install, five commands, per-viewer prefs out of config.json.** `init` installs the core only (18 files, ~73 KB;
`--profile=core|standard|full`, `--modules=a,b`); `lib/modules.js` is the one place that assigns every agent/skill/hook
of the kit to the core or a module (a test fails on an orphan) and implements `spectoflow modules|add|remove`;
`config.json` records `profile`/`modules` (none = full, for older projects); `update` only handles what is installed;
a step without its module stays off with reason `module-missing`. `lib/commands.js` renders `lib/commands/*.md`
(`/sf`, `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check`) into the Claude / OpenCode / Gemini / Agent-Skills formats
(`adapters.syncCommands`, called by `generate` and `update`; marker `spectoflow:command`). `lib/prefs.js` keeps
theme/design/activeTab/chatOpen/sideHidden/boardView/expandedPhases in the dashboard workspace
(`projects/<id>/prefs.json`); `project.read` merges them into `config`, `update` migrates old keys. `yolo` in the mode
selectors with an inline confirmation. Amazon Q is gone from the agent registry.

## What exists (v0.34.0 — see DECISIONS D79)

**The delivery loop** (`docs/delivery-loop-design.md`). A task can be worked on in isolation: `lib/worktree.js`
(zero-dep git/gh via execFileSync, never a shell; task ids validated) creates a worktree on branch
`spectoflow/<id>` under `~/.spectoflow/worktrees/<repo>-<hash>/<id>` — NOT inside `.git/` (a real Claude Code run
refused to write there). `lib/dashboard/isolation.js` drives it: start (agent runs with `cwd` = worktree, same
sub-folder for a monorepo project), on close commit leftovers (`--no-verify`) and keep the tail of the agent's
plain output, diff, feedback (comment + rerun), merge (`--no-ff`, aborted on failure → nothing changed), pr
(push + `gh pr create`), discard (the rollback), stop, boot reconcile. State in `runtime.worktrees[id]`; task
status follows (in_progress → to_validate → done/todo). `runner.startRun` gained `task`/`cwd`; runs are tracked
per group (`chat` vs `task:<id>`) so the chat Stop never stops isolated work and isolated run events don't make
the chat busy. Ops `worktree.start/feedback/diff/stop/discard` (relayed) and `worktree.merge/pr` (local only,
absent from the relay). Task drawer section *Isolated work* + a chip on task cards; `project.read` → `git`.
The prompt tells the agent that starting from the dashboard is the user's go-ahead (it may enable a disabled
workflow step, visible in the diff).

## What exists (v0.33.0 — see DECISIONS D78)

**Project memory, next to the second brain** (`docs/project-memory-design.md`). Facts about one project
(conventions, pitfalls, glossary, constraints) live in `.spectoflow/memory.md`, committed, not shipped by the kit
(created on first write, never touched by `update`). `lib/memory-store.js` is the generic store (fidelity-first
parser, lock, write-then-rename, To confirm) — `lib/brain.js` (user, global) and `lib/project-memory.js` (project)
are its two instances. Agents write the file directly (rules in `templates/SPECTOFLOW.md`, the root shims in
`lib/adapters.js`, and `brain_learn`'s description). Per-project `config.memoryAutoAdd` (default true). Ops
`memory.read/add/update/remove/confirm` (relayed online, `project.read`/`project.write`) and `memory.move`
{from:'user'|'project', id, category} (local only, absent from the relay). The Second brain tab renders both
memories with one renderer (`MEMORIES` in `app.js`, `[data-memory]` sections): *You* hidden online, *This
project* visible; *Move to…* local only.

## What exists (v0.32.0 — see DECISIONS D77)

**Foundations, kept simple** (see the "What we deliberately don't do" section of `docs/ROADMAP.md`, rewritten):
Stop button for a stuck agent (`run.stop`; `runner.js` tracks agent processes per project; `reconcileRunsOnBoot`
marks crash-leftover runs `interrupted`); the hub lock records its version and `spectoflow dashboard` restarts an
older hub; an older project shows an update banner (`project.update`, local only); `runtime.json` capped (500
messages, 100 runs) with unique temp names; browser notifications when a run ends or a step awaits approval (tab
in background only); README quick start. Windows `.cmd` spawning deferred: `cmd.exe` would expose the prompt to
shell interpretation.

## What exists (v0.31.1 — see DECISIONS D76)

**Security fix: agent commands.** `config.json → runners` is committed and was writable online through the Files
tab, so a member with write access (or a cloned repo) could make the hub run any command. Now: online writes to
exec-config files are refused (`files.js` `EXEC_CONFIG`, `ctx.remote`), and any runner other than the registry
default must be allowed once per machine (`lib/runner-trust.js`, `~/.spectoflow/trusted-runners.json`, checked in
`runner.js`/`summarize.js`/`meeting.js` before spawning; allow via Personalize or `spectoflow runners allow`;
`runners.trust` is local-only). Tests allow their stub runners via `test/helpers/allow-runners.js`.

## What exists (v0.31.0 — see DECISIONS D75)

**A workflow fitted to the project.** `init` no longer copies one `workflow.md` for all: `lib/workflow-detect.js`
(zero-dep, bounded file scan) detects code / unit tests / E2E setup / integration tests / infra / data → type
(app, infra, data) + phase (design = no code, build) → which kit steps are on, each with a reason code. Applied
only to a freshly copied `workflow.md` (never an existing one, never a user-added step); sets `projectType` and
`workflowReview: "pending"`. The agent (templates/SPECTOFLOW.md "Keep the workflow in step" + a reminder in the
root shims) reviews it at the first session, and when a request needs a disabled step asks first — or enables
it itself if `config.json → workflowAutoEnable` is true (never disables alone). Existing projects:
`spectoflow workflow suggest [--apply]`, `GET /api/workflow/suggest` + `POST /api/workflow/apply`, Workflow tab →
Analyze the project; Personalize toggle for `workflowAutoEnable`. Verified with real Claude Code sessions.

## What exists (v0.30.0 — see DECISIONS D74)

**The hub answers this machine only.** It launches agents and writes project files, and it used to listen on
every interface with no check (LAN machines and any web page could drive it: a cross-site `no-cors` POST really
created a task). `lib/dashboard/hub-server.js` now listens on `127.0.0.1` (+ `::1` best effort) and gates EVERY
request through `isLocalRequest` (`handlers.js`): loopback socket, local `Host`, no cross-site/same-site
`Sec-Fetch-Site`, `Origin` equal to the host → else 403. Only a top-level cross-site GET navigation passes the
hub gate (a link clicked elsewhere); ops stay strict (`ctx.remote`). Remote access = the online dashboard.

## What exists (v0.29.0 — see DECISIONS D73)

**The second brain.** What spectoflow learns about the user (profile, preferences, working style, things to
avoid), shared by all their projects, in ONE file: `~/.spectoflow/brain.md` (`lib/brain.js` — fidelity-first
parser: untouched lines written back byte for byte, stable derived ids, cross-process lock). Never copied into
a project. Agents reach it through `spectoflow mcp` (`lib/mcp-server.js`, zero-dep stdio MCP: `brain_read`,
`brain_learn`, confirmed entries in `initialize` → `instructions`, framed as data, not commands), registered at
USER level per agent by `spectoflow brain setup [--dry-run]` (`lib/brain-setup.js`; paths researched per agent,
see `docs/second-brain-design.md`). Headless dashboard runs that refuse MCP tools fall back to a
`::spectoflow learn` line (`runner.js`) which ALWAYS lands in "To confirm", never in the chat log, and is ignored
for runs a remote caller started. Setting `brain.autoAdd` (global config, default true) applies to MCP learns.
Dashboard tab **Second brain** (`NATIVE_TABS` now 14), local only: `brain.*` ops refuse `ctx.remote` (set for
connector ops AND any HTTP request that is not loopback + local Host + same Origin, `handlers.js`), absent from the relay's `OP_PERMISSIONS`, tab hidden
online; the hub's brain-file watcher pushes a `brain` SSE event to local tabs only. An independent review before
publish found 2 Critical + 6 Important issues (brain facts reaching the relay via the chat log; online members
writing into the owner's brain; Codex TOML duplication; hand-edit loss; LAN exposure of the brain…) — all fixed
and re-verified.

## What exists (v0.28.0 — see DECISIONS D71, D72)

**The brain is `.spectoflow/SPECTOFLOW.md`** (was `.spectoflow/AGENTS.md`, too easy to confuse with the
project-root `AGENTS.md` pointer). Root entry files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`,
`.claude/commands/spectoflow.md`) are thin pointers to it. `spectoflow update` migrates an installed
project: the brain is *moved* (manifest baseline follows, so user edits survive and the kit version lands
as `.new`), and the old path is rewritten in place in entry files and in non-kit agents/skills markdown.
Since 0.27.2 (D71), an entry file that already exists is never silently skipped: it gets a delimited
`<!-- spectoflow:start -->` pointer section appended (idempotent), at `init` and at `update` — previously
an existing `AGENTS.md` (the entry file of 10 of the 13 agents) never learned spectoflow existed.
`lib/adapters.js` owns this (`generate`, `ensurePointers`, `BRAIN`/`LEGACY_BRAIN`); `lib/update.js` owns the
brain move (`moveBrain`, `repointUserFiles`). `demo/` migrated via `update` (0.27.0 → 0.28.0).

## What exists (v0.27.0 — see DECISIONS D70)

**Dashboard personalization pass + a slash-command system.** One release gathering a wave of
real-usage feedback, all client-facing dashboard work (`server/` untouched). Highlights:

**Slash commands (`/`) in the chat.** A reusable prompt-macro system, agent-agnostic by
construction. A command is `{trigger, description, instruction, enabled}`; typing `/` in either chat
surface (floating widget + Chat tab) opens an autocomplete menu (keyboard ↑/↓/Enter/Tab/Esc + mouse,
filtered as you type), and on send the invocation is **expanded client-side** — the agent never sees
the `/`, it receives the full `instruction` (with an optional `{{input}}` placeholder for the trailing
text, else the tail is appended). The logic is one pure, unit-tested module
(`lib/dashboard/public/commands.js`: `BUILTIN_COMMANDS`, `effectiveCommands`, `validateTrigger`,
`matchCommands`, `parseInvocation`, `expandCommand` — same UMD-ish pattern as `stats.js`, the single
source of truth for the 5 shipped built-ins `/spec /plan /revue /resume /rapport_jour`). Commands
persist through the **existing** `writeConfig()` → `config.json` mechanism (new `commands` field,
validated/deduped/clamped with the reject-whole-patch safety of `kanbanColumns`/`navTabs`) — so it
works in both the local hub and the online relay with no new schema. Triggers are lowercase-canonical
and validated identically client- and server-side. The runner gained an optional `display` field so
the chat log shows the short invocation (`/rapport_jour focus bugs`) while the agent gets the expanded
prompt. Managed from a new **Commands** card in Personalize (add/edit/delete/toggle/restore, inline
form + validation, no native `prompt()`), i18n across all 6 languages. Built via
subagent-driven-development (5 tasks, each independently reviewed; a whole-branch review + fix wave
caught a Critical stale-edit-index crash and a trigger-casing client/server mismatch before merge);
full suite green (`test/commands.test.js` 9/9 + `ops`/`runner` extensions), real browser QA of the
menu, editor, and the config.json round-trip.

**Configurable pages (sub-project C).** Nav tabs are enable/disable/reorder-able from Personalize
(`config.navTabs`, an ordered `{id,enabled}` array, `personalize` locked-on so you can never lock
yourself out; `applyNavTabs()` hides/reorders the shared `#tabs` DOM, so it works across all 6 design
skins with no per-design code). Two new tabs, disabled by default: **Bloc note** (a per-project
post-it Markdown scratchpad, stored via `files.read`/`files.write`) and **Daily meeting** (dated notes
under `.spectoflow/meetings/<date>.md`, manual + agent-generated via `meeting.js`'s `runMeetingGenerate`
paralleling `summarize.js`; `date` is `^\d{4}-\d{2}-\d{2}$`-validated before any path construction —
a security fix caught in review). `NATIVE_TABS` stays mirrored in `ops.js` + `app.js` + `ROUTES`.

**Kanban customization (sub-project B).** Columns are enable/disable-able (never the last one) and
each column paginates at 10 (with a +20 "show more") instead of an inner scrollbar
(`config.kanbanColumns`/`kanbanPageSize`).

**Settings persistence generalized off localStorage.** Seven per-viewer preferences that were
localStorage-backed (theme/boardView/sideHidden/expandedPhases/activeTab/chatOpen/…) now persist
server-side through `saveSetting(patch)` → `POST /api/settings` → `writeConfig()` (debounced ~400ms,
UI updates instantly) — so a preference survives a refresh/reconnect and lives in `config.json`
locally / the DB online, per the project's own "no localStorage for persistent settings" rule. The
one deliberate exception is `hub.js`'s pre-project landing page, which has no project `config.json`.

**Files-tab syntax highlighting via self-hosted Prism.js** (sub-project A). The hand-rolled
tokenizer is replaced by vendored Prism 1.29.0 (22 static files under `public/vendor/prism/`,
zero-npm-dependency, `Prism.manual=true`), token classes styled with the existing 5 CSS variables
(not a packaged theme) so it matches every design skin.

**Look & feel.** Console theme accent switched **amber → violet/indigo** (`--signal`, dark + light).
**Personalize redesigned**: the three settings cards no longer stretch to the tallest sibling
(`align-items:start`), Navigation tabs spans full width in a 2-column grid. Plus smaller fixes: a
server-side `<html data-design>` stamp (no first-paint theme flash, in the online relay too), the
Board sidebar toggle moved into the topbar with a synced inline copy, a themed scrollbar on the
Kanban strip, and the Console workflow-connector traveling particle removed.

`demo/` refreshed via `update` (0.24.0 → 0.27.0).

## What exists (v0.24.0 — see DECISIONS D64)

**The dashboard leaves the projects.** Sub-project A of the "one dashboard, many projects" program
(see `docs/dashboard-separation-design.md`): the dashboard's code was still vendored into every
project (`.spectoflow/dashboard/`, ~20 files (code, fonts, logos), plus `lib/store.js`/`agents-registry.js`/
`customize-prompts.js`/`custom-dashboard.js`), and the hub `require()`d each project's own copy —
so a project stuck on an old version couldn't open, a `"type":"module"` host project could break the
whole dashboard (D62), and the hub's own front-end and a project's server logic were two versions of
one feature. Now there is exactly **one copy of the dashboard, in the npm package**
(`lib/dashboard/{hub-server,handlers,ops,runner,orchestrator,summarize,files,public/}`), a pure
`ops.js` operations layer (`(root, args) → result`, HTTP-free — `handlers.js` is a thin route table
over it, and it's what a future online-dashboard connector would drive too), and the hub reads a
project's markdown/config directly — it never loads code from inside a project, so any registered
project opens whether or not it has ever run `spectoflow update`. A project's `.spectoflow/` keeps
only the framework: `dashboards/` (generated custom views, renamed from `dashboard/custom/`) replaces
the vendored dashboard folder outright. New **global config** (`~/.spectoflow/config.json` via
`lib/global-config.js`, `spectoflow config` to read/set it) and a **dashboard workspace**
(`~/.spectoflow/dashboard/` by default, `lib/workspace.js`; movable with `spectoflow dashboard init
--path <dir>`) hold the dashboard's own state — `dashboard.json`, the project registry
(`projects.json`, moved out of bare `~/.spectoflow/`), `hub.lock`, and a `projects/<id>/meta.json`
per registered project. Migration is automatic and additive-only: `spectoflow update` moves a
project's custom views from `dashboard/custom/` to `dashboards/` and retires the vendored dashboard
folder (never a file the user modified — those are left in place and reported as "kept"), and the
workspace itself is carried over from a pre-0.24 `~/.spectoflow/` the first
time the new code runs. `spectoflow skill create`/CI's `generate-dashboard` validator moved from a
project-relative `require` to `spectoflow dashboard validate <file>`.

## What exists (v0.25.0 — see DECISIONS D65)

**The dashboard goes online, part 1 — relay server + local connector.** Sub-project C1 of the "one
dashboard, many projects" program (see `docs/online-dashboard-connector-design.md`; C1 is the first
of four slices — C1 → D theme redesign → C2 accounts → C3 sharing → C4 ops). The local hub
(`lib/dashboard/hub-server.js`) gains a connector role via a new, still zero-dependency
`lib/dashboard/connector.js`: one outbound connection per machine (Node's native `WebSocket` client,
HTTP long-poll fallback for hosts like cPanel/Passenger that don't pass WebSockets), authenticated by
a machine token, that tees every published project's `emit` upward (`event`/`snapshot` frames,
debounced 500ms) and executes incoming `op` frames through the exact same `ops.js` table the local
HTTP layer uses — one process, one orchestrator state, whether a click came from the local dashboard
or the hosted one. `lib/dashboard/routes.js` (extracted from `handlers.js`) is the shared route table
both surfaces drive. `lib/workspace.js` gains `remote.json` (url/token/machineName/transport, mode
0600) and a per-project `published` flag (nothing is online by default — `spectoflow dashboard
publish` opts a project in explicitly). New CLI: `spectoflow dashboard login/logout/publish/
unpublish`; `dashboard status`/`dashboard` itself now print whether this machine is connected online,
replacing the old "later release" placeholder. The front-end gains a read-only offline banner (for a
project whose machine is disconnected) and a remote-mode hub landing page — both inert for every
existing local-only user.

**A brand-new, separate application: `server/`.** Not zero-dependency (Fastify, Knex, and a database
driver — MySQL by default, SQLite or PostgreSQL also supported) — the relay that a hosted dashboard
actually runs. Lives in this repo (`server/`, already outside the npm package's `files`), shares
nothing but the front-end (`lib/dashboard/public/`, served byte-identical) and the route table with
the local hub. Machines authenticate with a token (`node server/cli.js token create`, shown once,
only its SHA-256 stored); the web UI itself sits behind one shared access key
(`SPECTOFLOW_ACCESS_KEY`) and a signed, stateless session cookie — no accounts yet, that's C2.
`server/src/relay.js` turns a browser's request into an `op` frame for the owning machine (reusing
`lib/dashboard/routes.js`) and a machine's frames into what the browser sees, including an offline
project reading from its last known snapshot instead of hanging. Node ≥ 22 is now the floor for
`spectoflow` (the native `WebSocket` client this all depends on). Only explicitly published projects
are ever visible online.

Built across 12 tasks via `subagent-driven-development`, each independently reviewed; the final
whole-branch review caught one Critical, cross-task-only gap (an unpublished project's cached
snapshot stayed readable via the relay forever, since only the online project *listing* checked the
`published` flag — reads didn't) — fixed and independently re-verified before merge. A real
end-to-end test spawns an actual local hub and drives it through the real CLI over both transports.

## What exists (v0.26.0 — see DECISIONS D66)

**Dashboard theme cleanup — zero color-blend gradients.** Sub-project D of the "one dashboard, many
projects" program (see `docs/dashboard-theme-redesign-design.md`; scheduled right after C1 so C2/C3's
future screens draw on the final look). A precise audit of every `gradient()` call in
`lib/dashboard/public/` (17 total) split them into two confirmed families: **Family A** — 11 lines
that render a genuine color fade (progress bars, workflow connectors, the progress ring, the dead
`.brand-mark` rule) — removed entirely; **Family B** — 6 lines using `gradient()` as a pure CSS
rendering trick with no visible blend (a background grid/dot pattern, a `<select>` chevron, the
theme-toggle icon, Orbit's hard-stop conic progress ring) — deliberately untouched, and now protected
by an explicit allow-list in `test/dashboard-no-gradients.test.js`. Every removed gradient becomes a
flat `var(--signal)` fill; wherever the original animated, a translucent white sweep
(`rgba(255,255,255,.4)`) replaces the color fade — one exception, Orbit's `.wf-conn`, keeps only its
pre-existing solid dot particle rather than stacking a second motion effect on it.

**Typography**: `Space Grotesk` (shared by Orbit and Neon Command, and explicitly named in this
project's own design guidance as a recognizable "AI-safe" typographic tell) is replaced project-wide
by self-hosted **Bricolage Grotesque**; Control Room and Mission Control, which had no distinct
display face before, get it too.

Real browser QA on the last task caught what the CSS-only regression test structurally could not: an
inline SVG `<linearGradient>` in `index.html` driving the Board's "Global Progress" ring
(`SpectoCharts.ring()` in `charts.js`) — fixed, and `test/dashboard-no-gradients.test.js` was then
broadened (final-review fix wave) to recursively scan every `.css`/`.html`/`.js` file under
`lib/dashboard/public/`, not just the 3 files the original plan named, so this class of gap — and a
future design file with its own stray gradient — can't slip through silently again. Two cosmetic
final-review fixes rode along: a reduced-motion fallback so the white sweep doesn't freeze into a
visible block, and a dead no-op override removed from `orbit.css`. `.wf-conn`/`.wf-rail`/`.wf-track`
turned out to be unreferenced dead CSS, discovered during review — nothing in the current UI ever
renders them; the sweep is genuinely visible only on `.wf-arrow::after`.

Built across 6 tasks via `subagent-driven-development`, one final-review fix wave (all three findings
independently re-reproduced before/after by the re-reviewer). Full suite 312/313 (1 pre-existing
Windows skip), 0 failures; real QA across all 12 design × theme combinations.

## What exists (`server/` deployment — Docker + VPS/cPanel guides — see DECISIONS D69)

**Sub-project C4 — the last slice of the "one dashboard, many projects" program.** `server/` was
feature-complete after C2+C3 (v0.3.0) but had no packaged way to actually deploy it — this sub-project
adds that, with zero application-code changes (no version bump: the running app is unchanged, only
its deployment artifacts are new). Two hosting paths, both promised since C1: `server/Dockerfile` +
`docker-entrypoint.sh` + a root `docker-compose.yml` orchestrate the app, MySQL 8, and Caddy 2
(automatic Let's Encrypt HTTPS) — migrations run automatically and idempotently on every container
start; `server/docs/deploy-vps.md` walks through it end to end. For hosts without Docker (cPanel/
o2switch), `server/docs/deploy-cpanel.md` uses cPanel's native "Setup Node.js App" feature instead.

A real architectural gap surfaced immediately in Task 1, not anticipated when this sub-project was
planned: `server/` is not actually self-contained — `server/src/relay.js` and `server/src/app.js`
deliberately reach outside `server/` into the repo-root `lib/dashboard/` (C1's own design: `server/`
shares the front-end and route table with the local hub, never duplicates them). A Docker build
context scoped to `server/` alone can't copy from outside itself, so the real build is repo-root-
context (`docker build -f server/Dockerfile -t spectoflow-server .` from the repo root), with the
image mirroring the source tree's own relative-require depth. A second real bug surfaced during live
verification: MySQL's official Docker image answers `mysqladmin ping -h localhost` via its Unix
socket during first-boot initialization, up to ~25s before the real server is listening on TCP 3306 —
a classic race that let `server` start too early and crash-loop. Fixed by forcing `-h 127.0.0.1` (a
genuine TCP probe). Both fixes were verified live: a full `docker compose up -d --build` reaches
healthy with zero restarts, migrations apply, a real signup/login round-trip succeeds against the
`mysql2` driver (the only place in this entire codebase that driver is ever exercised — every
automated test uses `sqlite::memory:` only), and data survives a container restart via the named
volume.

The final whole-branch review caught what no single task's scope could: `server/README.md` still
described this exact work as unbuilt, and neither new guide was linked from anywhere in the repo;
neither guide told the operator to close public signup (`open` by default) on an internet-facing
instance; the VPS guide's own stated reason for cloning the full repo referenced the pre-fix build
mechanism rather than the real one. All fixed in one wave, independently re-verified.

Known, deliberate trade-off, documented rather than silently redesigned: Caddy and MySQL both receive
the entire `server/.env` file (including credentials neither strictly needs, like SMTP passwords) —
one file to fill in was the spec's own explicit simplicity choice; splitting per-service env files to
shrink blast radius is a legitimate future hardening, not done here without the user's own sign-off.

Built across 5 tasks via `subagent-driven-development` (2 in-flight fix rounds for the two real bugs
above, plus the final-review wave), directly on `main`. No automated test suite applies (no
application code changed) — every check was real, live verification against a real running stack.

## What exists (`server/` v0.3.0 — see DECISIONS D68)

**Project members panel, role editor, and a projects/groups page — the web UI C2+C3 (v0.2.0) shipped
without.** Direct follow-up, same session: after v0.2.0's final review documented (rather than fixed)
three gaps — custom platform-scope roles were creable but never assignable, and the spec's three
planned web panels (project members, role editor, hub-page groups) had only their JSON APIs built —
the user chose to close them now rather than move to C4 (deployment). Classified **bounded** (every
JSON API this needed already existed and was already tested) — a short design was approved in chat,
no new spec/plan document, executed directly.

A real architectural tension surfaced before any code: the spec said groups belong "on the hub landing
page," but that page (`lib/dashboard/public/hub.html`) is the shared, zero-dependency code identical
between the local and online dashboard — exactly what C2+C3 had already ruled out touching. Resolved
by building a dedicated `server/`-only page instead; `hub.html`/`hub.js` remain untouched.

Two new routes close the platform-role-assignment gap: `POST`/`DELETE /api/admin/users/:id/roles[/:roleId]`
(gated by `platform.manage_users`, explicitly refusing `sys-platform-admin` — that id stays exclusively
managed by the existing `/promote`/`/demote` routes and their last-admin guard, never duplicated or
bypassed here). Three new plain server-rendered pages follow the exact `/account`/`/admin` pattern
(inline HTML+JS, no framework): `/roles` (role editor, both scopes, backed by a new
`GET /api/permissions?scope=` catalog endpoint), `/projects` (the caller's own projects, group
assignment, group CRUD), `/projects/:id/members` (invite, remove, change role).

Every one of the three new pages renders at least one user-supplied string (role name, project name,
group name, member email) — the exact bug class already found and fixed four times during C2+C3.
Escaping was required upfront in every dispatch this time, not left to a review cycle: verified both by
automated rendering-simulation tests and by a real browser check at the end (a role name, a project
name, and a group name each containing live HTML rendered as literal text — including inside a real
invitation email's HTML body, generated live against a running server).

Three implementation batches, each independently reviewed and approved with no fix rounds needed.
Server suite 111/111, 0 failures; real browser QA of all three new pages plus the `/admin` extension.

**Real accounts, sessions, roles/permissions, and project sharing (sub-project C2, merged with C3).**
`server/`'s single shared `SPECTOFLOW_ACCESS_KEY`/HMAC-signed cookie (C1, 0.25.0) is gone entirely,
replaced by real accounts (`argon2id`), real per-device revocable sessions (`spf_`-prefixed hash-lookup
tokens, same convention as machine tokens — only the SHA-256 is ever stored), and a unified
roles→permissions engine spanning two scopes: platform (5 fixed system roles, `sys-platform-admin`
down to `sys-viewer`) and project. Owner and Admin hold the *identical* permission set — what protects
the Owner is a **status**, not a wider permission list: the membership row auto-inserted on a
project's first publish can never be edited or removed through the API, only a local unpublish clears
it. Both scopes support fully customizable roles, reusable across an account's own projects. Real
email flows ship now, not deferred: non-blocking address verification, self-service password reset,
and email-locked project invitations, all through one testable abstraction (`server/src/email.js`,
injectable `nodemailer` transport, console fallback under `--insecure-dev`). The relay
(`server/src/relay.js`) now enforces real per-operation permissions — 404 for a true non-member
(indistinguishable from unpublished/nonexistent, extending C1's own invariant), 403 for a member whose
role lacks the specific permission — and `GET /api/hub/projects` is re-scoped to the caller's own
membership (never "every published project"); `platform.view_all_projects` grants a Platform Admin
read-only visibility into any individual published project without widening that default listing.
Flat project groups (one project = one group) round out the sharing model.

Five real, exploitable vulnerabilities were found and fixed during this sub-project's own per-task
reviews (a platform/project role-scope bypass in `assignPlatformRole`; a reflected XSS on the
password-reset page; the `sys-owner` role being assignable through the ordinary invite/role-change API
— letting anyone with `project.manage_members` mint a second, permanently un-removable "Owner" — paired
with invitation acceptance never checking the accepting account's email against the invited one; a
stored XSS on the account page via an unescaped login `User-Agent`/machine name; a stored XSS on the
admin page via an unescaped account email, reachable by any anonymous signup against a Platform
Admin's own session, combined with `GET /admin` itself carrying no permission check at all). The
final whole-branch review (19 tasks together, most capable model) caught one further Critical no
single task's scope could see: every emailed link (verification, password reset, invitation) was built
from `req.hostname` — the attacker-controlled `Host` header, especially once `TRUST_PROXY=1` in
production — making unauthenticated account takeover possible by spoofing that header on a password-
reset request. Fixed with a required `BASE_URL` (boot refuses without it unless `--insecure-dev`),
threaded explicitly to all four link-building call sites; three more Important findings fixed in the
same wave (unescaped project names in invitation emails; deleting an in-use custom role could orphan
membership rows or throw unhandled depending on the database driver; `server/README.md` had gone
stale, still documenting the removed access-key model). Every fix independently re-verified, including
hand-tracing every link-construction call site for the Critical one.

Known, deliberate limitations, documented rather than silently designed around: `projects.group_id` is
one shared column per project (matching the approved spec's own schema) — correct for the common
single-owner case, but on a genuinely multi-member project the last person to set a group imposes it
on every member, not just their own view. Separately, noted but out of this sub-project's scope:
custom *platform*-scope roles can be created via `roles.js`'s CRUD but have no route to ever be
assigned to a user (only `sys-platform-admin` is assignable today); the spec's three planned web
panels (project members, role editor, hub-page groups) were never built by any of the 19 tasks — only
their JSON APIs exist; sessions have no `expires_at` (only `revoked_at`, matching the approved spec's
own column list) — a captured session token stays valid until explicitly revoked.

Built across 19 tasks via `subagent-driven-development` (4 in-flight fix waves plus the final-review
wave above), directly on `main`. Server suite 93/93, 0 failures; a real end-to-end test (two real
accounts, a real locally-spawned hub, a real invitation accepted as Viewer, a real 403 write / 200
read over the live relay). This entire sub-project stays inside `server/` — the root `spectoflow`
package's own version and zero-dependency test suite are untouched.

## What exists (v0.24.0 — see DECISIONS D64)

Direct follow-up: the user clicked the Board's read-only "workflow at a glance" strip (`.wf-mini`)
expecting to toggle a step there, not knowing the real interactive pipeline lived only on the
separate Workflow tab. Rather than just redirecting them, made the glance strip itself clickable,
reusing the existing popover unchanged: `.wf-mini` nodes get the same click/keydown wiring as
`.wf-step2`, and a new `findWfAnchor(name)` picks whichever pipeline is actually visible (Board vs.
Workflow tab — both stay mounted in the DOM at all times) so the popover never anchors to a
hidden panel's zero-size element. `navigateTab()` now closes an open popover on every tab switch.
QA done via raw Chrome DevTools Protocol (no extra dependency — Node's built-in WebSocket/fetch,
Chrome's own `--remote-debugging-port`) since the browser extension wasn't available: a real click
on "Brainstorm" opened the popover, disabling it via the button genuinely rewrote `workflow.md` and
live-updated the strip, then restored to its original state. Full suite 234/235 (1 pre-existing
Windows skip), 0 failures.

## What exists (v0.23.4 — see DECISIONS D62)

Found in real use: adding a real host project (`georgesmomo.com`, an Astro site) to the hub showed
"dashboard code failed to load". Its own root `package.json` declares `"type":"module"`, and
`.spectoflow/` shipped no `package.json` of its own to reset that for its subtree — Node resolved
every vendored CommonJS file (`require()`/`module.exports`) as an ES module by walking up to the
host's setting, breaking `require()` with a misleading "Cannot find module" error unrelated to the
real cause. Fixed with a new `templates/package.json` (`{"type":"commonjs"}`), copied into
`.spectoflow/package.json` by `init`/`update` like any other framework file — pins the whole
`.spectoflow/` subtree to CommonJS regardless of the host project's own module type. Two new
regression tests confirmed failing before the fix (reproducing the user's exact error) and passing
after; applied live to the real broken project, Board confirmed loading correctly by screenshot.

## What exists (v0.23.3 — see DECISIONS D61)

Direct user feedback after dogfooding the hub (D59/D60): the project-list page "isn't styled at all,
not really structured", and the back-to-hub link on a project's dashboard (a lone 26px "⌂" icon) was
"not very clear" — plus a request for a clear, unambiguous "hub mode" indicator. Shipped as one
combined element per the user's own choice between two options: `.hub-pill` replaces
`.hub-back-link` — a `--signal`-colored badge reading "⬡ Hub", hidden unless `PROJECT_ID` is set (so
it never appears for the legacy single-project server), that IS both the mode indicator and the
clickable way back (paired `[hidden]{display:none}` override, avoiding the CSS-vs-native-hidden
bug this session already hit once). The hub landing page (`hub.html`/`hub.js`) gets its own
typographic identity (Sora + IBM Plex Sans + JetBrains Mono — self-hosted fonts already shipped for
the design skins, previously unused here since the page set no `data-design` and fell back to plain
system-ui) plus restructured cards (name + stage pill + progress + a structured stat/last-opened
footer row) and a dynamic project-count subtitle. QA: real Chrome-headless screenshots (dark, served
live by the hub on the user's real `todo-list-v2` project; light, via a patched local copy pointing
at the same assets) confirm both pages and the badge render correctly; full suite 232/233 (1
pre-existing Windows skip), 0 failures — a client-only HTML/CSS/JS change, no existing test affected.

## What exists (v0.23.2 — see DECISIONS D60)

Found continuing to dogfood the hub on a real project: clicking "Activer l'étape" in the Workflow
tab's popover silently did nothing. `/api/workflow/toggle`'s handler stripped a trailing `(optional)`
marker before checking for a `{cap:... skill:... policy}` annotation (added in D29) — but every step
in the default `workflow.md` template carries one of these annotations, so this had been broken for
every single step of every single project since D29 shipped, with zero test coverage on this endpoint
until now. Fixed by mirroring `store.js`'s `readWorkflow()` exact strip order (annotation first, then
`(optional)`) in the handler.

## What exists (v0.23.1 — see DECISIONS D59)

Found dogfooding the hub on a real, existing user project (still on v0.22.3): opening a registered
project whose `.spectoflow/dashboard/handlers.js` doesn't exist yet (any project that predates D58,
until it runs `spectoflow update`) showed a bare "Unknown project." — indistinguishable from "never
registered at all". `lib/hub-server.js` now has `projectErrorMessage(id)`, called only after
`getProject()` fails, which tells these apart and points the actionable case ("needs an update") at
`spectoflow update` by name instead of a silent generic 404.

## What exists (v0.23.0 — see DECISIONS D58)

**The multi-project hub.** `spectoflow dashboard` used to bind one server process to one project
(`SPECTOFLOW_ROOT`). It now registers the current folder in a global registry
(`lib/registry.js` → `~/.spectoflow/projects.json`) and joins — or starts — the one global hub
process (`lib/hub-server.js`, ships under `lib/`, never vendored) that serves every registered
project concurrently, live-switchable per browser tab, no restart. Delivered as 5 sequenced
sub-projects (see DECISIONS D58 for the full breakdown): the registry + `spectoflow projects
[remove <id>]` CLI; `templates/dashboard/server.js`'s route logic extracted into vendored
`handlers.js` (`createHandlers(root) → {handleApi, watchDirs, onBoot}`); `lib/hub-server.js` made
genuinely registry-driven (`/p/<id>/...` for pages, `?p=<id>` for every `/api/*` call, including
`/api/events`); a real hub landing page (`hub.html`/`hub.js`) with a non-technical "+ Add project"
flow — a server-side folder browser (`GET /api/hub/browse`, since a browser cannot hand a page a
real absolute filesystem path) plus paste-a-path, either auto-initing via the newly-extracted
`lib/init.js`; and `spectoflow dashboard`/`status`/`stop`/`restart`/`update` all rewired to the
global `~/.spectoflow/hub.lock`, with `update` reloading only the project actually being updated
(`POST /api/hub/reload/<id>`, a surgical per-project `require.cache` purge) so it never disrupts
anyone else's project open in the same hub. `templates/dashboard/server.js` remains fully
functional and untouched for direct single-project invocation — migrating the existing test suite
and this file's own "Run & test" section to the hub-first model is a deliberate follow-up, not
required for the hub to be complete and usable today.

## What exists (v0.22.5 — see DECISIONS D57)

A single fix found via a full end-to-end browser QA audit of the dashboard (all tabs, all 6 designs,
explicitly requested by the user to confirm "everything is perfect" — not a user bug report this
time). The File Explorer's `===`/`!==` (any 3-char operator) rendered as an unreadable fused block in
both preview and edit mode, on any `.js` file. Root cause: the syntax-highlighting overlay (D53/D56 —
a colored `<pre><code>` backdrop under a transparent `<textarea>`) depends on pixel-perfect,
character-by-character alignment between its two layers; `--mono` resolves to `ui-monospace`/Cascadia
Code on Windows (and `'JetBrains Mono'` on the Obsidian Ops design) — both fonts fuse `===`/`!==`/`=>`
into a single ligature glyph by default (the `calt`/`liga` OpenType feature), which breaks that
alignment. Fixed with `font-variant-ligatures:none; font-feature-settings:"liga" 0,"calt" 0;` on both
layers (`.files-code-backdrop` and `.files-code-wrap .files-code-input` — disabling it on only one
would have just moved the misalignment, not fixed it). The rest of the dashboard (every tab on the
default Console design, plus a spot-check of Orbit/Control Room/Obsidian Ops) was audited in the same
pass and confirmed clean — no other functional or layout issues found. `demo/` refreshed via `update`
(0.22.4 → 0.22.5).

## What exists (v0.22.4 — see DECISIONS D56)

File Explorer follow-ups from real-usage feedback. **Bigger panel**: `.files-wrap`'s excess
padding/height cap (inherited from the normal-scrolling-page pattern, not appropriate for this
flex-constrained page) trimmed — the tree's own scrollbar now only appears once content genuinely
exceeds the taller area, not before. **Click a folder to target it**: `+ File`/`+ Folder` create
inside whichever folder is selected in the tree (`.is-target` highlight, a "project root" pseudo-row
to reset), the form now asks only for a name ("Creating in: <folder>") instead of a full path typed
by hand. **Syntax highlighting, still zero-dependency**: a transparent `<textarea>` sits exactly over
a highlighted `<pre><code>` backdrop (same font metrics, backdrop repainted on every keystroke, its
scroll position copied from the textarea) — `filesHighlight()` is one generic char-scanner tokenizer
(comments/strings/numbers/keywords, plus a light HTML-tag pass) shared across JS/TS/JSON/CSS/HTML/
Python/shell/YAML, falling back to plain text for anything unrecognized. Wired into all three text
editors (generic, Markdown-edit, HTML-edit); the Markdown toolbar's programmatic `.value=` changes now
dispatch a synthetic `input` event so the backdrop repaints (native `input` never fires on a
script-set `.value`). `demo/` refreshed via `update` (0.22.3 → 0.22.4).

## What exists (v0.22.3 — see DECISIONS D55)

Three real-usage Windows bugs. **No more console window on every agent launch**: `spawn()` in
`runner.js`/`summarize.js` now passes `windowsHide: true` — a globally-npm-installed CLI agent is a
`.cmd` shim on Windows, and spawning one without this flag pops a real (and pointless — stdout/stderr
were already piped) console window on top of the dashboard. `orchestrator.js` and the CLI's
`skill/agent/dashboard create` commands reuse `runner.js#startRun`, so they're fixed for free.
**A loading indicator now fills the gap that window used to (accidentally) signal**: `summarize.js`
gained the `run-start`/`run-end` SSE events `runner.js` already had; the client combines that with
`runtime.orchestration.status` to disable Send/Orchestrate/Summarize and show a spinner +
"Agent running…" for as long as a run is actually in flight (also guards the Ctrl/Cmd+Enter shortcut,
which bypasses the disabled button). **File Explorer's tree scrollbar** now uses the app's existing
thin/themed scrollbar pattern (previously only on `.wf-pipeline`) instead of the OS-native one.
`demo/` refreshed via `update` (0.22.2 → 0.22.3).

## What exists (v0.22.2 — see DECISIONS D54)

Real-usage feedback on the Board's Kanban view: 6 status columns at a 228px minimum each need
~1368px, and the fixed 300px right sidebar (Journal/Specs/Running) was eating into that on top,
forcing horizontal scroll. New `#sideToggle` button in the Board's filter bar toggles a `side-hidden`
class on the panel (grid collapses to one column, sidebar hides) — persisted per viewer, same
pattern as the List/Kanban switch and Console's own rail toggle. Shared markup (`.main`/`.side`),
so it applies uniformly across all 6 designs with no per-design code. Doesn't claim to eliminate
scroll entirely at every width (6×228px columns are still ~1368px) — it's the capability to reclaim
the sidebar's space, which was the actual ask.

## What exists (v0.22.1 — see DECISIONS D53)

Two bugs from real-usage feedback right after upgrading to 0.22.0 — both directly caused by the new
Files tab pushing the total tab count from 10 to 11. **Orbit's radial menu items were overlapping**:
the per-item angle was already computed from the real item count, but the ring's radius was a
constant tuned by eye for ~9 items — past that the chord distance between adjacent items becomes
smaller than the item's own diameter. `orbit.js` now computes the radius needed to keep a minimum
gap (accounting for the label text, which can be wider than the icon circle) whenever the menu
opens, never below the original tuned radius; `--ob-r` is set inline on `.ob-dial` and both
`orbit.css` call sites (the open keyframe, the reduced-motion rule) read `var(--ob-r, …)` instead of
a hardcoded px value. **Personalize was invisible on the horizontal-tab designs** (Control Room,
Obsidian Ops, Neon Command, Mission Control): a single fixed `@media (max-width:1180px)` breakpoint
decided icon-only mode, tuned once for a stale tab count and blind to how many tabs actually exist —
adding a tab can overflow the row at widths that used to fit, and since `overflow-x:auto` hides its
own scrollbar there was zero visual hint that more tabs existed. Replaced with a real measurement:
`fitTabs()` in `app.js` compares `#tabs`'s `scrollWidth`/`clientWidth` and only adds `.tabs-compact`
when the row genuinely overflows — correct at any tab count and any viewport width — called from
`applyActiveTab()` (every render tick, including when custom dashboards change the tab count) and on
a debounced `resize`. Deliberately skipped for Console (its own rail, see D52) and Orbit (`#tabs` is
never shown natively there). `demo/` refreshed via `update` (0.22.0 → 0.22.1).

## What exists (v0.22.0 — see DECISIONS D52)

Seven chantiers from real-usage feedback, shipped one at a time with live verification between
each. **Route rename**: `/settings` → `/personalize` (matched the tab's own "Personalize" label;
old bookmarks redirect). **Personalize redesigned**: two thematic cards ("Agent & automation" /
"Appearance & language") in a responsive grid instead of one narrow stacked column; the "Extend
spectoflow" generator grid collapses to one column while a block's form is open (`#czRoot.has-open`)
to avoid the exact auto-fit empty-cell trap this round was fixing elsewhere. **Whitespace fixed**
on Info/Backlog/Requests/Agents & Skills (uncentered fixed-width wraps widened; `.info-grid` stays a
fixed 2 columns on purpose — an `auto-fit` grid with 5 sections and one forced full-span item leaves
genuinely empty cells in 2-item rows). **Console sidebar now expand/collapse-able** (icon-only stays
default; a rail-bottom chevron toggles labels visible, persisted per viewer). **Manual task
creation** in Backlog (`store.addTask()`/`nextTaskId()`, `POST /api/task`, inline form) — bonus fix:
`promoteAttention()`'s hand-rolled file path was wrong for a project with existing plans (invisible
because the only test exercised a fresh project); now delegates to `store.addTask()`. **"Ultra pro"
design pass**: decorative gradients removed (Console's corner glow, Neon Command's whole
aurora/glass-card/gradient-button/gradient-text look — its "glassmorphism" identity toned down too,
by explicit user choice) while functional gradients (progress bars, workflow flow lines, Orbit's
progress ring) stay; 3 icons redrawn (`board` read as a bar chart, now reads as kanban columns;
`agents` was a generic two-people glyph, now a bot head; `settings`/Personalize's leftover gear is
now preference sliders). **File Explorer** (new "Files" tab): project tree + read/write/create,
`templates/dashboard/files.js` (own module, `/api/files/{tree,read,write,mkdir}`, same
traversal/symlink guard shape as `/api/agentfile` extended to the whole root, `.git` write-blocked),
Markdown via the existing `mdLite`, HTML in a sandboxed iframe, plain text elsewhere — deliberately
zero-dependency (no CodeMirror/Monaco), and deliberately **no native `prompt()`/`confirm()`/`alert()`**
(they block the whole tab including SSE) — inline forms and a non-blocking "Discard" button instead.
The three previously-reported bugs (Summarize leaving old messages, a refresh-loses-messages doubt,
the floating widget's "No agent found") are confirmed fixed. Two more bugs found and fixed while
building the File Explorer itself: a mixed-separator project root being rejected as invalid, and the
MD/HTML editor not filling its available height (a `flex:1` textarea whose direct parent wasn't a
flex container). QA: 187 tests (185 pass; the one failure is the already-documented
full-suite-only flake, green in isolation), real end-to-end browser QA across all 6 designs
including a full Orchestrate run (7 workflow steps, no dupes, nothing lost). `demo/` refreshed via
`update` (0.21.0 → 0.22.0).

## What exists (v0.21.1 — see DECISIONS D51)

Docs-and-housekeeping pass, no functional code changes. README restructured (the dense "Agents vs
skills"/"Dashboard" sections split into `###` subsections and real lists; a proper "Studied, not
copied" with actual links + credit to spec-kit/OpenSpec/BMAD-METHOD, for both attribution and SEO; a
real dashboard screenshot up top). `demo/` — this repo's own dogfooding project — turned out to have
never been through `spectoflow update` since a very early version (no `.manifest.json` at all); fixed
with `update --force` (43 created, 26 forced), which is exactly the scenario that flag exists for.
GitHub repo metadata (description/homepage/topics) filled in via `gh repo edit` — was blank. GitHub's
"Packages" tab showing empty is expected, not a bug — it lists packages published to GitHub's *own*
registry, which this project doesn't use (npm-only, via OIDC trusted publishing).

## What exists (v0.21.0 — see DECISIONS D50)

**13 agents (was 8), a Documentation tab with links, compact KPI cards.** Five more coding agents
researched and added to `lib/adapters.js`/`templates/lib/agents-registry.js`, each independently
verified against its own primary docs (never guessed): GitHub Copilot CLI, Amazon Q Developer CLI,
Factory Droid CLI, Auggie CLI, Goose CLI. Cross-checked against OpenSpec's and spec-kit's published
tool lists for *names* — neither documents headless CLI support, so that part was still verified
per-agent. Every entry (all 13) now carries a `docsUrl`, surfaced by a new dashboard **Documentation**
tab: a live "supported agents" table (install status + a clickable link to each one's own docs) plus
the CLI command reference — the direct answer to "which agent is this and where do I read about it".
`mdLite` gained real link support (`[text](url)` and auto-linked bare `https://…`), so every existing
agent/skill's References section is clickable now too, for free. The four KPI overview cards
(Progress/In progress/To validate/Running) are meaningfully smaller across every design at once (one
shared CSS block, no per-design overrides to touch).

## What exists (v0.20.1 — see DECISIONS D49)

Four corrections after real-usage feedback on v0.20.0's agent work. **Kimi CLI added** to the
registry (`bin: kimi`) but marked `headless: false` (`runner: null`) — no confirmed one-shot mode, so
it's detectable and selectable as the active agent, just never spawned; every entry now declares
`headless` explicitly (drift-guard test extended to match). New `runner.js` export
`resolveRunnerCommand(root, cfg, which, opts)` falls back to the registry's default runner for an
installed, headless-capable agent that was never seeded into `config.json → runners` — the per-message
agent pickers (`#runAgent`/`#tabRunAgent`/Customize's) now list every known agent (disabled unless
installed *and* headless) instead of only whatever `config.runners` happened to already have, via the
same `fillAgentSelect()` the topbar switcher uses. Chat's Summarize/Clear moved from the header down
into a toolbar strip right above the input (in **both** the floating widget and the Chat tab, not just
the tab) — closer to where you're actually looking. Opening the chat (either surface) now scrolls to
the bottom and focuses the input every time, instead of trusting whatever position it was left at.

## What exists (v0.20.0 — see DECISIONS D48)

**7 agents, an always-visible verified switcher, Personalize, nav tooltips, chat Summarize/Clear,
`update --force`.** `lib/adapters.js` now knows **OpenCode**, **Kiro CLI**, and **Antigravity**
(researched and cited headless invocations — never guessed), alongside claude/codex/cursor/gemini;
Kimi CLI and DeepSeek Harness were deliberately left out (no confirmed one-shot headless mode as of
this research pass — a comment in the registry explains why). New `templates/lib/agents-registry.js`
gives the *running dashboard* its own self-contained view of the same roster (id/label/bin/dirs/
runner) — duplicated from `lib/adapters.js` on purpose (`.spectoflow/` must be self-contained) and
kept in sync by a drift-guard test. The topbar's `#topAgent` select — first in the bar, ahead of mode
and language — always shows the active agent; switching is verified server-side against what's
genuinely installed (PATH or the project's own config dir) before it activates, and a project with
nothing installed shows **"No agent found"** in red instead of a dead selector. **Settings → 
Personalize** (the tab now hosts the active agent too, not just mode/language/design); the inner
generator section is **"Extend spectoflow"** to avoid colliding with the new tab name. Every nav tab
gets a hover tooltip reusing its own i18n label key (zero new strings). Chat tab: **Summarize**
(condenses the recent log into one digest via the active agent, `templates/dashboard/summarize.js`,
deliberately separate from `runner.js`) and **Clear**. `spectoflow update --force`/`-f` overwrites a
diverged file in place instead of dropping a `.new` — resolves the "stuck diverging forever" case a
real user hit (five dashboard files silently never refreshing across several prior updates).

## What exists (v0.19.0 — see DECISIONS D47)

**Customize from the terminal.** `spectoflow skill create "<description>"`, `spectoflow agent create
"<description>"`, and `spectoflow dashboard create "<description>"` (a new `dashboard` subcommand,
alongside `status`/`stop`/`restart`) are the CLI mirror of Settings → Customize — each also takes
`--auto` (propose candidates instead of describing) and `--agent=name` (override the configured
runner). No reimplementation: the CLI calls `templates/dashboard/runner.js`'s `startRun` directly — the
same function `POST /api/run` calls — so a terminal-triggered run streams the same sentinel-derived
chat messages and behaves identically to a dashboard click, just blocking in the foreground and exiting
with the run's own exit code. The prompt text itself lives in one place, `templates/lib/
customize-prompts.js`, mirrored by hand in `app.js`'s `CZ_KINDS` (no build step to share a Node module
with the browser) and guarded by a test that greps `app.js` for drift.

## What exists (v0.18.0 — see DECISIONS D46)

**Customize** — a project's dashboard user can now extend spectoflow itself from **Settings →
Customize**: add a project-specific **dashboard**, **skill**, or **agent** by describing it (or hit
**Auto** to have the agent propose candidates from the project). Dashboards are never raw HTML — they
are a declarative **7-block JSON spec** (`templates/lib/custom-dashboard.js`, zero-dep, unit-tested)
rendered by the *same* components the built-in Board uses (`kpiCard`/`ocard`/`bars`/`donut`/
`statTile`/`mdLite`), so a generated dashboard matches whatever design is active — and stays matched if
the user switches designs later — **by construction**. Blocks bind live to `SpectoStats.stats(P)` via a
strict dotted-path allow-list (`bind: "phases.0.pct"`) or hold a static value. Generation needs zero new
server surface: it reuses the existing `/api/run` + group-chat pipeline. New capability
`customization` (not a workflow step, like `governance`/`clarify`), new agent `framework-curator`, four
new skills — `generate-dashboard`, `generate-skill`, `generate-agent` (both ground their output in a
real cited domain standard — OWASP/WCAG/C4-ADR/… — never a fabricated one), `propose-customizations`
(the Auto path). Generated skills/agents are marked `origin: user-generated` in front-matter.
Bonus fix found in QA: `index.html`'s local asset references were relative, breaking on any 2-segment
route on a direct page load (`/custom/<id>`, and the pre-existing `/backlog/T-012`) — now absolute.

## What exists (v0.17.4 — see DECISIONS D44)

Two Orbit logo fixes from real-browser QA. A stray `display:block` on the hub's logo clone outranked
the theme-toggle rule (`.brand-logo-img.is-dark/.is-light`) and forced both light/dark logo variants
visible at once — a ghosted double mark, most visible in dark mode. Removed; the theme toggle is back
in control. And the dial's center button, which used to cram logo + % + "Delivered" into 76px, now
shows **the logo alone**, bigger (34px) and well-centered — the ring around it already carries the
progress reading, so nothing is lost by dropping the repeated text.

## What exists (v0.17.5 — see DECISIONS D45)

**The dashboard UI now translates, not just the agent's output.** `config.json → language` used to
govern only what the agent writes (specs/plans/comments, per AGENTS.md) — the dashboard chrome itself
stayed English regardless. New `templates/dashboard/public/i18n.js`: a 179-key dictionary across all
6 languages (en/fr/es/de/pt/it, verified key-complete), `t(key, vars)` with `{placeholder}`
substitution and an en → raw-key fallback, `applyI18nStatic()` walking `data-i18n*` attributes. Fully
reactive through the existing `render()` pipeline — `i18nSetLang()`/`updateStatusLabels()` at the top,
`applyI18nStatic()` at the end — so a language change applies on the next SSE tick, no extra wiring.
`openDrawer`'s local task variable was renamed `t`→`task` (it would have shadowed the new global `t()`
translation function). Also: the sidebar **Journal is capped to 5 entries** by default with a "See
more/less" toggle; and **Chat moved to the 2nd nav position** (right after Board).

## What exists (v0.17.3 — see DECISIONS D43)

Three fixes to the shared bar (all designs, unless noted): the **project's real folder name** is now
shown (`server.js` adds `projectName`; the client no longer falls back to the generic `projectType`);
**mode and language are editable right from the bar** via two compact selects (`#topMode`/`#topLang`)
kept in sync with the Settings tab; and, **Orbit only**, the hub button that opens the radial menu is
now **the logo itself** (theme-aware, ringed with a live conic-gradient progress indicator) — the
original header logo is hidden, the "spectoflow" name becomes the dashboard link in its place, and the
dial's center also shows the logo above the % / "Delivered" caption.

## What exists (v0.17.2, cont'd — see DECISIONS D42)

Two more Console fixes from real-project visual QA: the header brand logo (26px base) reads too small
against this design's darker, denser topbar — bumped to 34px, scoped to `.topbar` only. And the footer
was losing its left edge ("ctoflow" instead of "spectoflow") because `.app-footer` is a sibling of
`.stage`, not a child — the icon rail is `position:fixed` to the viewport, so `.stage`'s `margin-left`
never reached it. `.app-footer` now gets the same rail-width margin (reset under 820px).

## What exists (v0.17.2)

**v0.17.2 (see DECISIONS D41):** `write-e2e-tests` now states an explicit hierarchy between Playwright
lib, Playwright MCP and native browser tooling. **Default: Playwright lib, `--headed`** — local runs
happen directly in a visible browser (`--ui` for interactive authoring/debugging); it steps down (to
headless, then MCP, then native tooling, then write-and-raise-a-need) only when the user asked
otherwise or headed can't launch, **always announcing why** via the `::spectoflow` sentinel. CI stays
headless — that's the pipeline's job, not a fallback. `qa-engineer.md` and both READMEs updated to
match; the skill's frontmatter `description` (shown in the dashboard's Workflow popover and the Agents
& Skills card) now summarizes this policy.

## What exists (v0.17.1)

**v0.17.1 (see DECISIONS D40):** real-browser QA pass of both templates (all views, light + dark, ⌘K,
radial menu). Fixes: the Console rail was clipped to the header because the topbar's `backdrop-filter`
is the containing block of a fixed descendant → `console.js` now **docks `#tabs` under `<body>`**
while the design is on (and restores it on leave); the chat FAB uses the solid brand accent so it
reads on the light sets; Orbit's pipeline connectors are tinted so the line stays visible in dark.

## What exists (v0.17.0)

**v0.17.0 — dashboard redesign, 2 new templates (see DECISIONS D39):** two prototypes were validated
by the user, then shipped as skins in the existing multi-design system, each in its own
`dashboard/public/designs/<id>.css` + `<id>.js` (active only when its design is on; live-switchable).
**`console` — Spectral Console (default, dark by default):** deep blue-slate console, amber brand accent
+ cyan "flow" for everything live, **left icon rail** (the existing tabs re-docked), **⌘K palette**,
bento overview, reveals/counters/pulses/pipeline particles. **`orbit` — Orbit:** light, airy, circular;
a **radial menu opens on click** of a teal hub button (shows % delivered) — items in orbit, segmented
ring (teal = progress, amber marker = current view), chevrons, Esc/`m`; content full width. Defaults:
`data-design="console"`, `data-theme="dark"`, `config.design: "console"`. Old 4 skins still selectable.
Zero-dep/offline kept (self-hosted fonts only); routing/SSE/API untouched.

## What exists (v0.16.4)

**v0.16.4 (see DECISIONS D37):** the brand welcome now shows **on `npm install -g spectoflow`** too,
via a **`postinstall` script** (`bin/postinstall.js`) — guarded to a global, interactive (TTY) install
and wrapped so it can never fail an install (npm may still buffer the output). The ASCII brand is
factored into **`lib/brand.js`** (shared by the CLI and the welcome) so all surfaces render the exact
same art.

## What exists (v0.16.3)

**v0.16.3 (see DECISIONS D36):** two logo surfaces. **`init` and `update`** show the **white hexagon**
brand mark (left edge thickened to 4 `#`, symmetric) with a **compact amber figlet wordmark**
(`spectoflow`, ~half size) **centred under the mark's true midpoint**. **`help` and the explore
commands** (`list`/`agents`/`skills`/`workflow`) show the **amber wordmark alone** (no hexagon). White
mark + amber name; `nameBlock()` centres the wordmark, `logo()`/`wordmark()` render the two surfaces.

## What exists (v0.16.2)

**v0.16.2 (see DECISIONS D34):** the ASCII logo is the **real brand mark** — the actual spectoflow
hexagon-with-flowing-"S" art, taken from the user's own logo and **downsampled 2× to 41×23** to fit a
terminal (faithful shape, not a redraw). Shown on `init`, `help` and `list`.

## What exists (v0.16.0)

**v0.16.0 — CLI UX pass (see DECISIONS D33):** an ASCII **logo banner** on `init`, `help` and `list`; **new explore commands** — `spectoflow list`
(agents + skills + workflow at a glance), `agents`, `skills`, `workflow` (read from the project's
`.spectoflow/`, or the bundled kit when run outside one, via a tiny zero-dep frontmatter reader);
**per-command help** — appending `-h`/`--help` to any command prints that command's help instead of
running it; **`spectoflow dashboard` now starts detached and hands the prompt back** (spawn
`detached+unref`), printing a commands panel, with new **`dashboard status`** and **`dashboard
restart`** subcommands beside the existing `stop`; and a **redesigned, grouped, coloured help**
(Project · Dashboard · Explore · Options). The **clarify** skill's tone is refined to be natural and
immersive (acknowledge → reflect → one question), explicitly **not** a fixed template, and to flow a
complex/new-build request into the normal path instead of over-questioning.

## What exists (v0.15.0)

**v0.15.0 — Clarify reflex + Playwright MCP (see DECISIONS D31/D32):** two additions.
**(1) Clarify** — spectoflow now behaves like an **expert analyst, not an order-taker**. A new
always-on **Clarify reflex** lives in the agent's memory (`templates/AGENTS.md` Router step 0 + a
"Stance" block, reinforced by one line in every root shim), backed by a new **`clarify` skill**
(capability `intake`, `product-manager`): on any ambiguous request it reflects it back and asks **one
targeted question at a time** (each with a recommendation, anchored in the project's goals + best
practices) until the need is crisp — then executes. It is **additive** (feeds the existing
Router/workflow, replaces nothing) and mode-aware.
**(2) Playwright MCP** — `init` **idempotently wires** a `playwright` entry into the target project's
`.mcp.json` (+`.cursor/mcp.json` when Cursor is selected) so the E2E agent (`qa-engineer`) can drive a
real browser and generate/run tests. Zero-dep-safe (`npx` fetches the server; it's the user's project,
not spectoflow). Backed by unit-tested `lib/mcp.js`; `write-e2e-tests` documents the full fallback
ladder (MCP → native browser tooling → local Playwright → write-spec-and-raise-a-need).

## What exists (v0.14.3)

**v0.14.3:** `init` now drops a detailed **`.spectoflow/README.md`** into every project — it explains
what spectoflow is, what each file/folder in `.spectoflow/` does, the day-to-day commands, and the
core principles, so anyone opening the folder is oriented. (Framework-owned, refreshed by `update`.)

## What exists (v0.14.2)

**v0.14.2:** the Board Overview's **Phase progress** is redesigned for big projects — it now shows
**only phases that hold tasks** (a `##` heading with no checkbox tasks isn't a phase, it's noise) and
**caps the list height** with an internal scroll, so dozens of phases can't stretch the page. With
phases collapsed by default (0.13.5), the dashboard stays compact even on a large plan.

## What exists (v0.14.1)

**v0.14.1:** `spectoflow dashboard stop` (alias `spectoflow stop`) stops the running dashboard — the
server writes a pidfile (`.spectoflow/.dashboard.lock`) on start and clears it on exit; `stop` reads
it, verifies the port responds, terminates the process, and removes the lock (safe against a stale
lock). Complements `spectoflow dashboard` / `status`.

## What exists (v0.14.0)

**v0.14.0 — Spec Source Guardian (see DECISIONS D29):** a new **`governance` capability** and agent
**`spec-source-guardian`** (skill `audit-source`) that keeps the spec (intent) and the code/tests
(reality) coherent — it flags drift in both directions (orphan work / dead spec), never auto-fixes,
posts findings to the **Attention** tab, and gates only at `done`/Major (`policy.md`). Backed by a
zero-dep, unit-tested drift helper (`.spectoflow/lib/spec-drift.js`) and an **opt-in** Claude Code
`Stop` hook (`.spectoflow/hooks/spec-drift.js`) you can wire into `.claude/settings.json`.

**v0.13.5:** the Board opens **compact on big projects** — phases are **collapsed by default** (just
headers + progress), with an **Expand all / Collapse all** button; and Kanban columns scroll
internally (capped height). Fixes the "dashboard is too long" problem when every phase was expanded.

## What exists (v0.13.4)

**v0.13.4:** the Board's task list gains a **List / Kanban** view toggle — *List* keeps the
phase-grouped collapsible sections; *Kanban* shows one column per status (To do / In progress / To
validate / To analyze / Done / Blocked) with the same task cards. The choice persists per viewer
(`localStorage`), and the status chips hide in Kanban (the columns already are the statuses).

**v0.13.3:** a **4th design — Mission Control** (indigo control panel); the Workflow step **popover**
now caps its height to the viewport and keeps the enable/disable button reachable (sticky footer, no
truncation); and the dashboard server sends **`Cache-Control: no-store`** so the browser never serves a
stale `app.js`/`styles.css` (fonts stay cached).

**v0.13.2 — design pass (see DECISIONS D25):** violet re-skin of the default; a **multi-design system**
(`data-design` skins registered in `dashboard/public/designs.js`, switchable in Settings, persisted per
viewer + as `config.design`) shipping **Control Room / Obsidian Ops / Neon Command / Mission Control**
(each light+dark);
**self-hosted `.woff2` fonts** (offline, zero-dep intact); a decluttered header with the framework
**version** shown; a **Settings** tab + pro **footer**; a redesigned **Workflow** (horizontal icon
pipeline with arrows + a click **popover** of step details); mobile **hamburger** nav + responsive
fixes; and CLI `--version`/`--help` + coloured `update`. **v0.13.1** hardened `GET /api/agentfile`
against symlink escape.

## What exists (v0.13.0)

**v0.13 — "real-use" pass (see DECISIONS D24):** configurable/auto-detected plans & specs dir
(`config.plansDir`/`specsDir`, resolvers in `store.js`); clearer post-init onboarding; `spectoflow
dashboard` as the single launch command with running-state probe + agent auto-start; the orchestrator
no longer echoes its "You are the …" priming prompt as a chat bubble (`startRun({logPrompt:false})`);
a **settings** popover (`POST /api/settings` → `config.json`, mode + language); an **Attention** tab
(agent raises points via the `::spectoflow attention msg=…` sentinel, or the user adds notes — CRUD via
`/api/attention*`, **validate → task** via `/promote`); Backlog defaults to **Open** + **pagination**;
flicker fix (debounced SSE reload + entry animations scoped to `body.booting`); the real **logo** in the
header (theme-swapped); a redesigned **Workflow** (numbered step cards + connectors); and client-side
**routing** (`/<tab>[/<taskId>]` via the History API + a server SPA fallback).

## What exists (v0.12.0)

- `bin/spectoflow.js` — CLI: `init` (scaffold a project; auto-detects installed agents), `update
  [--dry-run]` (refresh framework files to this kit version, preserving user edits), `dashboard`,
  `status`.
- `lib/adapters.js` — declarative REGISTRY of per-agent shims + default runners + detection specs
  (claude, codex, cursor, gemini); `lib/detect.js` probes PATH + agent dirs.
- `lib/ownership.js` · `lib/manifest.js` · `lib/update.js` — the update subsystem: framework/user
  ownership split (derived from `templates/`), the sha256 install manifest, and the update matrix.
- `test/` — native `node --test` suite (`npm test`). No test framework, zero deps.
- `templates/` — the **canonical framework**, copied into a project's `.spectoflow/` by `init`:
  - `AGENTS.md` (the brain: intent router, modes, rules) · `workflow.md` (single source) ·
    `capabilities.md` · `policy.md` · `config.json` (mode, language, agent, runners) ·
    `agents/` (stable team personas) · `skills/` (evolving procedures) ·
    `lib/store.js` (markdown storage engine + group-chat message log: `parseAgentLine`,
    `appendMessage`) · `dashboard/` (SSE server + `runner.js` run pipeline + `orchestrator.js` workflow
    sequencer (resolve → gate by mode/policy → run → collect, injectable for tests) + UI: Board /
    Workflow / Agents & Skills + a floating 💬 group-chat where running agents post identified messages
    and an **Orchestrate** button drives the whole enabled workflow).
  - `agents/` and `skills/` are now sourced, domain-standard playbooks (TDD, OWASP ASVS/Top 10, C4/ADR,
    INVEST, Playwright E2E, Conventional Commits, …), not one-line stubs — the gold-standard shape for
    both is pinned in `docs/agents-skills-standard.md`.
  - The dashboard's Board tab has a control-room **Overview** (KPI cards, a status donut, a
    workflow-at-a-glance strip, per-phase progress bars, and the **scope-vs-delivered area curve**
    fed by a `runtime.history` daily snapshot). All aggregation is client-side, in the pure,
    unit-tested `dashboard/public/stats.js`; charts (`donut`/`area`/`bars`/`ring`) live in the tested
    `dashboard/public/charts.js`. See `docs/dashboard-redesign-design.md`, `docs/dashboard-nav-design.md`
    and DECISIONS D22/D23.
  - Seven tabs: **Board · Requests · Backlog · Workflow · Agents & Skills · Chat · Info** — a denser
    icon-tab header (subtitle, progress meter, sync dot, **Run** quick-action). Requests is the
    to-validate/to-analyze list (English UI); Backlog is a flat sortable/filterable task table; Info is
    a project-summary panel; **Chat** is a full-height panel over `runtime.messages`, sharing
    `renderChatLog()` with the redesigned floating widget. Agents & Skills cards are enriched
    (`capability`/`standards`/`uses`, `inputs`/`outputs`) with a full-body markdown **drawer** (tiny
    hand-rolled `mdLite` renderer) fed by the one read-only endpoint `GET /api/agentfile?path=`
    (scoped to `.spectoflow/agents/**` + `.spectoflow/skills/**`, path-traversal-safe) — the only
    server/API addition in v0.12.
- `demo/` — a real inited project used to preview the dashboard (spectoflow tracking itself).

## Core invariants (do not break — see DECISIONS.md)

- **Artifacts are markdown** in `specs/` and `plans/` (checkbox tasks). Volatile execution state is
  `.spectoflow/runtime.json` (gitignored). Writes are **granular** (one line at a time).
- **Canonical framework lives in `.spectoflow/`**; per-agent entry files are **generated shims** that
  point back to it. Never require the user to duplicate framework content per agent.
- **Agents are stable personas; skills are the evolving procedures.** Workflow → capability → agent → skill.
- **Workflow has one source** (`.spectoflow/workflow.md`). Don't restate workflows elsewhere.
- **Mode ≠ policy.** Mode = routine friction; policy = approvals required regardless of mode.
- **Zero runtime dependencies** for the installed framework (native Node http/fs only).
- **Everything in English**, including code comments. Output language is configurable (`config.language`).
- **Semver** (MAJOR.MINOR.PATCH).

## Run & test

```bash
node bin/spectoflow.js init /tmp/try        # scaffold a project (core install)
node bin/spectoflow.js dashboard            # from /tmp/try: registers it and starts/joins the hub → http://localhost:4319
node bin/spectoflow.js config               # global defaults, dashboard URL/path
cd demo && node ../bin/spectoflow.js dashboard   # or preview with the demo
TMPDIR=/some/disk/folder npm test           # root suite (~1,060 tests, ~90 s); /tmp is often a small tmpfs, and `scripts/test.js` fails a run that leaks a temp folder
node --test test/foo.test.js                # one file
```
The storage engine is unit-testable directly (parse/serialize/granular write) — see `docs/ARCHITECTURE.md`. A change to a format, a flag, a config key or an op name
needs a look at `docs/compatibility.md` and, if it moves a format, a new fixture in `test/fixtures/legacy/` (`scripts/record-legacy-fixtures.js`). The reference scenarios against a
real agent (`node eval/run.js --agent=claude --scenario=bugfix`, `eval/README.md`) cost real money and are never part of `npm test`.

**`server/` (the online-dashboard relay + accounts, repositories, vault, OIDC)** is a separate application with its own dependencies — not covered by the root `npm test` (scoped to
`test/`, never `server/test/`). Run it locally against SQLite (see `server/README.md` for the full picture, including MySQL/PostgreSQL, the vault key and `--insecure-dev`):
```bash
cd server && npm install
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js migrate
BASE_URL=http://localhost:3000 DATABASE_URL=sqlite:./data/spectoflow.db node src/index.js   # or: node src/index.js --insecure-dev (127.0.0.1 only, no BASE_URL / SMTP needed)
# create the first administrator ON PURPOSE — signing up first does not make anyone Platform Admin on a real instance (D80):
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js admin create --email="you@example.com"      # asks for a password
# (under --insecure-dev, and only there, the first signup at /signup still becomes Platform Admin)
DATABASE_URL=sqlite:./data/spectoflow.db node cli.js token create --name="my laptop" --owner-email="you@example.com"
TMPDIR=/some/disk/folder npm test            # server/'s own suite (~270 tests), incl. a real end-to-end test
```
Then, from a `spectoflow` project on the machine that created the token: `spectoflow dashboard login --url=http://localhost:3000 --token=<spf_…>` then `spectoflow dashboard publish`.
Storing a member's agent API key needs `SPECTOFLOW_VAULT_KEY` (`node cli.js vault key`; `--insecure-dev` makes an ephemeral one).

## How to work here

Spec-driven, in plan mode: pick the next item from `docs/ROADMAP.md`, propose a plan, get approval,
implement, test, keep `docs/DECISIONS.md` updated when a decision is made or changed.
