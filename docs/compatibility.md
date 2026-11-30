# Compatibility — what 1.0 guarantees

From 1.0.0 on, spectoflow follows [semver](https://semver.org). This page is the contract: what a project, a script or an agent can
rely on across releases, what it cannot, and how things are retired. If something below is not true of a release, that is a bug —
report it.

The short version:

- **Your work is never rewritten.** `specs/`, `plans/`, `.spectoflow/workflow.md`, `.spectoflow/config.json`, `.spectoflow/memory.md`,
  your own agents and skills, your code: `spectoflow update` does not write them (the one exception: it moves a few per-viewer
  settings out of `config.json` — see below).
- **A project created by any 0.x release is brought to the current one by `spectoflow update`**, without losing an edit. A kit file you
  edited stays yours; the new version is written next to it as `<file>.new`.
- **The formats below are stable across the whole 1.x line.** They only grow (new optional keys, new rule kinds); an existing file keeps
  its meaning.
- **A removal happens in a major release, and is announced at least one minor release before** (policy at the end).

## 1. What stays in your repository: the markdown formats

These are the files people write and commit. A 1.x release reads every file a 0.x or 1.x release wrote.

| File | Contract |
|---|---|
| `specs/*.md`, `plans/*.md` (folders: `config.json` → `specsDir` / `plansDir`, else `specs/` or `spec/`, `plans/` or `plan/`) | A task is a checkbox line: `- [ ] T-012 Title @owner ~level %status` — `[x]` done · `~level` is `quick`, `standard` or `major` · `%status` is `in_progress`, `to_validate`, `to_analyze` or `blocked` (absent = todo; the usual synonyms — `%in-progress`, `%doing`, `%review`, `%to-validate` … — are read as these, and a line rewritten by spectoflow gets the canonical word). Comments are indented `- note: …` sub-bullets; the history of a task is `- log: <time> <from> → <to> @<who> · <note>` sub-bullets (written by spectoflow; read as the task's history, never as comments). `## ` headings are phases. Writes are granular: one line at a time, every other byte kept. |
| `specs/*.md` → `## Decisions` | The decision ledger: `- D-001 <decision> — source: user|assumption`. Ids are never reused. |
| `.spectoflow/workflow.md` | One step per line: `- [x] Name (optional) {key:value …}` — `[x]` is on, `[ ]` is off. Keys, all optional: `cap`, `skill`, `policy` (= `gate:policy`), `id`, `needs`, `when`, `required`, `gate` (`user` or `policy`), `check` (`test`, `health`, `artifact`), `on-reject` + `max`, `profile` (`read`, `build`, `deliver`). A file with none of the optional keys (every file written before 0.37) runs as the straight line it always was. An unknown key is a warning, not a failure. |
| `when:` conditions | `fact op value`, joined by `&&` and `||` (no parentheses). Facts: `size` (`quick` < `standard` < `major`), `type` (`new`, `feature`, `bugfix`, `refactor`, `docs`), `touches` (a list), `target` (`none`, `local`, `vps`, `platform`), `rigor` (`prototype` < `product` < `critical`), `mode`. Operators: `=` `!=` and, on ordered facts, `>=` `<=` `>` `<`. New facts and values may be added; none is removed or changes meaning. |
| `.spectoflow/policy.md` | Free prose, plus an optional fenced ` ```policy ` block of rules, one per line: `- <kind> key:value …`. Kinds: `gate`, `require`, `signoff`, `forbid`, `limit`; selectors `on:` (`cap`, `profile`, `skill`, `step`) and `when:`. A file with no block (prose only) means no machine-checked rule. A line that cannot be read **fails closed**: the run is refused until it is fixed (`spectoflow policy` shows the line). |
| `.spectoflow/memory.md` | Sections `## Project` (the card; lines marked `by:code` are rewritten by `spectoflow context --refresh`, yours never are), `## Conventions`, `## Pitfalls`, `## Glossary`, `## Constraints`, `## To confirm`. Entries are `- [category] fact` lines. Untouched lines are written back byte for byte. The user's second brain, `~/.spectoflow/brain.md`, has the same shape. |
| `.spectoflow/agents/*.md`, `.spectoflow/skills/<slug>/SKILL.md` | Markdown with front matter (`name`, `capability`, `standards`, `uses`, `inputs`, `outputs`; generated ones carry `origin: user-generated`). Your own are yours: an update never edits, replaces or deletes them. The kit's own files are refreshed (see "Updating"); their *text* is not a contract. |
| `.spectoflow/config.json` | See §3. |
| `.spectoflow/dashboards/*.json` | The declarative custom-dashboard spec (7 block types, bindings by dotted path). Specs that validate today validate in every 1.x. |

## 2. Updating: what `spectoflow update` does and does not do

`update` refreshes only what the kit owns, and decides per file against `.spectoflow/.manifest.json` (the hash of each file as it was
installed):

| The file on disk is… | `update` |
|---|---|
| missing | creates it |
| equal to the new kit file | nothing |
| equal to what was installed (you never touched it) | refreshes it |
| anything else (you edited it) | keeps yours, writes `<file>.new` — merge by hand, or `--force` to overwrite |
| no longer part of the kit | removes it if you never touched it; keeps it and says so if you did |

It never reads for writing: `config.json` and `workflow.md` (yours), `specs/`, `plans/`, `.spectoflow/memory.md`, `runtime.json`, your
own agents and skills, your code. **Four migrations**, all additive, idempotent and reported:

1. **Before 0.24** — the dashboard code vendored in `.spectoflow/dashboard/` and `lib/` is retired (it lives in the npm package now);
   custom views move from `dashboard/custom/` to `dashboards/`; the per-project lock goes.
2. **0.28** — the brain `.spectoflow/AGENTS.md` is renamed `.spectoflow/SPECTOFLOW.md` (your edits follow it); entry files
   (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`…) and your own agents and skills that name the old path are repointed; an existing entry file
   gets a delimited `<!-- spectoflow:start -->` pointer section appended — the rest of the file is never edited.
3. **0.36** — per-viewer preferences (`theme`, `design`, `activeTab`, `chatOpen`, `sideHidden`, `boardView`, `expandedPhases`) leave
   `config.json` for the dashboard workspace (`~/.spectoflow/dashboard/projects/<id>/prefs.json`); the five `/sf` commands are written for
   each agent that supports project commands, and an old `/spectoflow` command becomes an alias of `/sf`.
4. **1.0** — `.spectoflow/runs/` (the run state of `spectoflow next`, added in 0.37) is added to `.gitignore`, next to `runtime.json`.

A project with no `profile` in `config.json` (everything before 0.36) is a *full* install: `update` gives it the whole kit. A project
with `profile: core` (the light install) or modules stays as installed — `update` never adds a module you did not choose.

## 3. The command line

Every command in `spectoflow help` and every flag listed there is stable: `init`, `update`, `modules`, `add`, `remove`, `status`,
`config`, `dashboard` (+ `init`, `status`, `stop`, `restart`, `login`, `logout`, `publish`, `unpublish`, `create`, `validate`),
`projects`, `brain` (+ `setup`), `skill|agent create`, `list`, `agents`, `skills`, `workflow` (+ `suggest`, `enable`), `context`,
`next`, `done`, `flow` (+ `status`, `resume`, `abort`, `approve`, `skip`, `add-step` — `"<Name>" --reason "…" [--after|--before <step>] [--cap <capability>] [--skill <skill>] [--keep] [--json]`, added in rc.5 —, `log`), `task` (`start`, `finish`, `done`, `block`, `todo`, `list`; `--note`, `--by`), `bring`, `tab` (`list`, `enable`, `disable`), `model` (`show`, `list [--agent] [--refresh]`, `set <agent> <id> [--persona X | --step Y]`, `unset`; added in rc.6), `ask` (question, `--option`, `--answer`, `--wait`, `--status`, `--cancel`, `--how`), `deliver`, `env`, `import jira`, `policy`, `-v`, `-h`.
`repo` (`status` · `create [--provider github|gitlab] [--name <name>] [--public] [--commit] [--message "…"] [--dry-run] [--yes] [--json]`: private unless `--public`, never a force push, never a second remote, a person at a terminal for anything but `--dry-run`) and `ci init [--provider github|gitlab] [--dry-run] [--new] [--json]` (never overwrites; `--new` writes `<file>.new`) are new in D100a.
A flag may be added; none is removed or changes meaning within 1.x. `init` makes ONE initial commit of spectoflow's own files when the folder is a git
repository with no commit yet, or no repository at all (`--no-commit` skips it; a repository that has commits is never touched, and your own
files are never committed).

- **Exit codes.** `0` success; `1` refused or failed on purpose (a policy gate, a spent budget, a failed check, a blocked step —
  the message says why); `2` what was named does not exist (no such step or run). An agent can branch on them.
- **`--json` output** (`next`, `done`, `flow status`, `deliver`, `policy`, `context`) is for scripts: keys are only ever **added**.
  `next --json` carries, among others: `run`, `ready`, `awaiting`, `done`, `status`, `announce`, `announcement`, `briefs`, `refused`
  (with `approve` and `say` for a policy gate), `assumed` (the facts nobody gave, with the value assumed and why), `hints`, `tasksStarted`, `by` (who the agent said it is, `next --by <agent> --model <id>`), `worktree` (when run inside an agent's own git worktree) and `addedSteps` (rc.5: the steps added to the run that the agent has not told the user about yet, each with `step`, `name`, `reason`, `by` and the sentence to relay in `say`; absent when there is none). `flow add-step --json` answers `{ ok: true, step, name, reason, before, needs, gate, say, kept? }`, or `{ ok: false, refused: <code>, reason }` with exit 1 — codes `no-run`, `bad-step`, `dynamic-steps-off`, `added-steps-limit`, `step-exists`, `too-late`, `no-such-step`, `run-finished`, `unknown-capability`, `unknown-skill`. The steps of `flow status --json` and of `next --json` → `run.steps[]` gain `added: { by, reason, at }` for an added step.
- **The text output** of `next`, `done` and the other commands is written for an agent or a person to read. Its **wording is not a
  contract** — parse `--json`, not the prose.
  Catch-up (D97d, added after rc.5): `next --json` gains `catchUp` (`{ run: true, steps, say }` when `next` itself started a catch-up run; `{ run: false, steps, items: [{ step, name, after, say }] }` when a step of the run in progress is a catch-up; absent otherwise), `enabledLate` (`[{ step, name, say }]`, said once: a design step switched on after its place in the run had passed) and `redeliver` (`[{ step, name, because, say, command }]`: Deliver already ran before a catch-up step — the agent chooses, nothing is delivered by itself; `done --json` carries it too). The run log gains the events `step-catch-up` and `step-enabled-late`; `state.json` nodes may carry `catchUp: true`, `staleAfter: [<step id>]`, a skip `{ code: 'enabled-late', told }`, and a run `catchUpRun: true` + `catchUpOf: <run id>`; `flow status --json` / `run.steps[]` gain `catchUp` and `staleAfter`; `project.read` → `flow.run` gains `catchUpRun`, `catchUpPending: [<step id>]` and, for a step in that list, `nodes[id].whyCode: 'catch-up-pending'` (`'enabled-late'` for a late design step) and `catchUp` / `staleAfter` (step names). `workflow.toggle` answers `catchUp: { step, mode: 'in-run' | 'next-turn' | 'next-request', steps? }` when switching a step on concerns work already done. `spectoflow next` with no request and no open run starts a catch-up run (request `Catch-up: …`, driver `agent`) when a check / build step is ON in `workflow.md` and the newest finished run did not do it; existing behaviour (an error asking for a request) is unchanged when nothing is switched on.

## 4. `.spectoflow/config.json`

Keys read by 1.x, each stable: `mode` (`manual`, `semi`, `autopilot`, `yolo`; `guided`, `assisted`, `autonomous` are accepted as
aliases), `language`, `agent`, `agents`, `projectType`, `profile`, `modules`, `plansDir`, `specsDir`, `dashboard.autostart`, `runners`,
`runnerOutput`, `remoteRuns`, `workflowAutoEnable` (on when absent, since rc.2), `workflowReview`, `workflowStrict`, `rigor`, `flowParallel`, `maxParallelTasks` (an integer 1–50, how many plan tasks are "in progress" at once; absent = 1, added in rc.3), `dynamicSteps` (`false` forbids `flow add-step`; absent = allowed, added in rc.5), `maxAddedSteps` (an integer 0–10, how many steps one run may gain; absent or invalid = 2, added in rc.5), `leanRuns` (`false` = a dashboard-started Claude Code loads the person's whole global setup as before; absent or anything else = lean, added in rc.6), `memoryAutoAdd`,
`models` (`{ default: { <agent>: <id> }, byPersona: { <persona>: { <agent>: <id> } }, byStep: { <step-id>: { <agent>: <id> } } }`, all optional; an id is `[A-Za-z0-9._:/\[\]#@-]{1,100}` not starting with `-`; applied only to the registry's own command of claude, codex, cursor, gemini, opencode and copilot; set on this machine only — the online dashboard cannot change it; absent = the agent's own default; added in rc.6), `budgets`, `sandbox`, `sandboxNetwork`, `sandboxAllowDomains`, `sandboxDocker`, `environments`, `jira.statusMap`, `kanbanColumns`,
`kanbanPageSize`, `navTabs`, `commands`. An unknown key is left alone. A key that is retired is migrated by `update` (never silently
dropped) and announced one minor ahead.

The governance keys — `budgets`, `sandbox*`, `remoteRuns`, `runners`, `environments`, and since rc.5 `dynamicSteps` and `maxAddedSteps`, since rc.6 `leanRuns` and `models` (an agent must not raise its own limit, load more tools or pick a costlier model for itself) — are guarded: an agent that changes one during a
step is refused by `done`, and a remote caller cannot change them at all. That is part of the contract.

## 5. The agent protocol

Lines an agent prints, which spectoflow reads from its output. They are the same for every agent, and stable:

- `::spectoflow role=<id> kind=<status|…> msg=<text>` — a message in the group chat, identified by role.
- `::spectoflow attention msg=<text>` — a point raised for the user (the Attention tab).
- `::spectoflow learn category=<profile|preferences|workflow|avoid> msg=<fact>` — a fact about the user; always lands in "To confirm".
- `::spectoflow ask {json}` — **the ask protocol**: one structured question, then stop. Fields: `question`, `options` (each `label`,
  `description`, `recommended`), `multi`, `allowOther`, `ledger` (the decision it records), `spec`, `role`, `kind` (`"approval"`, added after rc.8: a yes/no sign-off whose first option is the yes; picking it also opens the plain gate that waits for that approval, once — never a policy gate or a sign-off; any other answer opens nothing; ignored without options or with `multi`). Option ids are assigned by
  spectoflow (`o1…`) and answers are built from them only. The user's answer comes back through the dashboard (`ask.answer`) and the
  decision is written into the spec's `## Decisions` ledger. A plain last line ending in `?` stays a free-text fallback.
- `::spectoflow suggest {"id":"<catalog id>","params":{…}}` (D98c) — point the person at a command spectoflow knows: the chat shows a card with the exact command and a Run button (local dashboard only; online the card is text). ONE line of JSON with only `id` and `params`; `id` must be a command of the catalog (`spectoflow-version`, `install-cli {tool}`, `install-cli-user {tool}`, `connect {service}`, `disconnect {service}`, `spectoflow-update`, `deliver {env}`, `docker-start`, and, since D100a, `git-push` — no parameter: `git push --set-upstream origin HEAD`, never forced) and each parameter a string matching the catalog's own pattern (`tool`: gh | glab | vercel | netlify | wrangler; `service`: github | gitlab | vercel | netlify | cloudflare; `env`: a lowercase environment name). Anything else — an unknown id, free text, shell syntax, a command written in prose — stays plain text (nothing to click); at most three cards per run. The chat message is `kind: 'suggest'` with `suggest: { id, params }` only; the words of the command are worked out by the machine when the person asks (`command.offer`). New catalog entries may be added; none is renamed or changes its parameters within 1.x.
- **`spectoflow ask`** (D93) — the same question from a TERMINAL session, shown in the dashboard: `spectoflow ask "<question>" --option "Label|why" …` before the agent's own selectable-question tool, `--answer` after (it also writes the ledger). A run the dashboard
  started is recognised by the environment variable `SPECTOFLOW_DASHBOARD_RUN=1` (set by the launcher); `next --json` carries `surface` (`terminal` | `dashboard`). A terminal session prints no `::spectoflow …` line.
- The flow commands an agent calls — `spectoflow next`, `done`, `flow …` — and the MCP tools of `spectoflow mcp`
  (`brain_read`, `brain_learn`).

New line kinds and new fields may be added; existing ones keep their meaning.

## 6. Online: the relay and the machine

- **Operation names.** The dashboard's operations — `project.read`, `files.*`, `task.*`, `workflow.*`, `run.*`, `chat.*`, `orchestrate.*`,
  `ask.answer`, `deliver.run`, `settings.save`, `attention.*`, `worktree.*`, `memory.*` — and the permission each needs
  (`project.read`, `project.write`, `project.run_agents`, `project.deliver`, …) are the vocabulary between a browser, the server and a
  machine. Operations are added; none is renamed or changes the permission it needs within 1.x. Operations that never leave the machine
  (`brain.*`, `worktree.merge`, `worktree.pr`, `flow.approve`, `project.update`, `runners.trust`, and, since D98c, `command.offer`, `command.run`, `command.escalate`, `connections.status`, and, since D100a, `repo.status`, `repo.create`, `ci.detect`, `ci.write`, `secret.set`) stay local. `models.list` (added in rc.6) is relayed read-only: online it answers from the static aliases, the cache and the models seen in runs — it runs nothing and fetches nothing for a remote caller.
- **The Run button and the Connections tab (D98c).** Local-only operations (`POST /api/command/offer|run|escalate`, `GET /api/connections`): a remote caller gets 404, and the three `command.*` operations also need a browser page's own fetch (`Sec-Fetch-Site: same-origin`, like `flow.approve`).
  `command.offer {id, params}` → `{ ok, offerId, id, title, params, argv, display, root, tty, risk, admin, expiresAt }` (or `{ ok: false, code, message, page? }` when the catalog has no command for it on this machine); an offer is HMAC-signed with a key held in memory by the hub process, expires after two minutes, works once and only for the project it was made for.
  `command.run {offerId}` → `{ started, id, display }`, then the server events `command-line {id, chunk}` and `command-end {id, code, signal, timedOut, notFound, ms, via, followUps}` (`followUps`: `terminal`, `admin`, `alternatives`: fresh offers). `command.escalate {offerId, how: 'terminal' | 'admin'}` opens a terminal window with the command, or runs a root entry with administrator rights.
  The `command-*` events carry `localOnly: true`: the hub shows them to this machine's dashboard tabs and never sends them to the online relay. Output is scrubbed of secrets and capped (64 KB). Every launch leaves a line in `runtime.commands` (last 50: `cmdId`, `cmd`, `display`, `via`, `at`, `code`, `ms`) which `project.read` leaves out for a remote caller.
  `connections.status {refresh?}` → `{ at, services: [{ id, name, tool, installed, connected, account?, detail?, installPage, npm }], docker: { installed, running, version?, detail? }, environments: [{ name, type }] }`: read from the CLIs' own status commands (`gh auth status`, `glab auth status`, `vercel whoami`, `netlify status`, `wrangler whoami`, `docker info`), cached 60 seconds, **no token is ever read, stored or sent**. The `connections` native tab is new in `NATIVE_TABS` (between `info` and `docs`), on by default, never shown online. New catalog entries, services and probe fields may be added; none is renamed.
- **The repository, the CI file and the CI secrets (D100a).** Local-only operations (`GET /api/repo`, `POST /api/repo/create`, `GET /api/ci`, `POST /api/ci/write`, `POST /api/secret/set`): a remote caller gets 404; the writes (`repo.create` without `dryRun`, `ci.write`, `secret.set`) also need a browser page's own fetch. Expected refusals are answers with a 200 — `{ ok: false, code, message, … }` (`dirty` with `files`, `has-remote`, `secret-files`, `not-connected`, `tool-missing`, `exists`, `nothing-detected`, `not-maskable`, `set-failed`…) — a malformed request is a 400.
  `repo.status` → `{ isRepo, branch, hasCommit, dirty: { count, files: [{ status, path }] }, secretFiles, remotes, origin: { name, url, web, provider } | null, sync: { state: up-to-date | ahead | never | unknown | none, ahead }, defaultName, suggestedMessage }` (remote URLs are shown without credentials). `repo.create { provider, name?, visibility?: private | public, commit?, message?, dryRun? }` → `{ ok: true, plan: [commands], url, web, … }`; `dryRun` returns the exact commands and runs nothing. `ci.detect { provider? }` → `{ provider, files: { github, gitlab: { path, exists } }, preview: { stacks, jobs, notes, content, path } | null, error, suggested }`; `ci.write { provider, asNew? }` never overwrites. `secret.set { name, value, provider? }` → `{ ok, provider, name, display, label }`: `name` matches `^[A-Z_][A-Z0-9_]{0,99}$`; the value goes to `gh secret set NAME` / `glab variable set NAME --masked` on **stdin** and is in no answer, event, audit line (`runtime.commands` keeps the name only) or file. New fields and codes may be added.
- **The chat (D98a).** Live events: the SSE stream gains `run-delta` (`{ runId, kind: 'text' | 'thinking' | 'tool' | 'tool-result', … }` — `text` / `thinking` carry `text` (and `start: true` when a new block begins), `tool` carries `id`, `name`, `target` (announced twice: when it starts, then with its target), `tool-result` carries `id`, `ok`, `text` — batched about every 50 ms, bounded, credentials masked); `run-start` gains `stream: true` and a streamed `run-line` carries `stream: true` (the raw line the chat already drew). All are ephemeral: nothing is stored for them. Kinds and fields are added, never renamed. `project.read` sends `runtime.messages` as its **last 40** messages (the key is still there, now a tail), plus `messagesTotal` and `chatEpoch` (moves when the log is cleared or condensed); older ones come from the new read-only operation `chat.history` (`GET /api/chat/history?before=<message id | index>&limit=<≤ 60>` → `{ messages, total, hasMore, epoch }`, relayed with `project.read`). The kept answer of a chat run (`kind: 'agent-text'`, D97b) gains `steps` (`[{ name, target, ok? }]`, ≤ 30) and `stepsTotal`, and is also kept when the agent only took steps (`text: ''`). The registry's Claude Code command is started with `--include-partial-messages` for a dashboard chat run (never for isolated task work, never for a custom command). Two viewer preferences are added (`chatSize`: `normal` | `large`, `chatMode`: `chat` | `terminal`) — in the dashboard workspace, not in `config.json`.
- **Costs (D97c).** `project.read → costs` only ever gains keys: `costs.terminal` (the sessions you ran in a terminal, read from the agents' own
  transcripts on the machine — tokens per day / model / agent, **never a path, a session id or a text**; `null` before the first read, `{available:false,
  pending}` while the first read runs), `costs.grand` (dashboard + terminal, with `includes`), `costs.total.newTokens`, `partialRuns`, `costs.dashboardHasData`,
  `costs.runs[].steps`. `costs.refresh` (`POST /api/costs/refresh`) reads the transcripts now and is local-only, like the other operations that read files
  outside the project. A remote caller never starts a read; the aggregate in `project.read` is what a published project shows online.
- **Frames.** A machine and the server exchange `auth`, `hello`, `event`, `snapshot`, `reply`, `op`, `provision`, `pong` over one
  WebSocket. Fields are added; a machine and a server of different 1.x releases keep talking.
- **The server (`server/`).** Its database migrations only go forward and are additive; an applied migration is never edited, and
  `node cli.js migrate` upgrades any 0.x database. Its configuration variables (`DATABASE_URL`, `BASE_URL`, `SPECTOFLOW_VAULT_KEY`,
  `TRUST_PROXY`, SMTP…) keep their names. Permissions already in a role keep their meaning; new ones are added to the system roles
  that should have them by a migration.

## 7. What is NOT guaranteed

- The **wording** of anything an agent or a person reads: CLI text, the brain, the skills and agents the kit ships (they are refreshed on
  update — edit one and you get `.new`), dashboard text, translations.
- The **dashboard's markup, CSS and client code**, the look of any design.
- **`lib/*` as a JavaScript API.** The package ships its code, it does not export a library: only the command line and the formats above
  are public.
- **Volatile state**: `.spectoflow/runtime.json` (D97c adds `usage.fit`, `usage.sessionIds`, `usage.*.partialRuns`, a run record's `flowAt`), `.spectoflow/runs/`, the dashboard workspace (`projects/<id>/terminal-usage.json`: where each agent transcript was read up to, rebuilt from the transcripts when missing). They are gitignored, machine-local, and may be
  reshaped between releases (a run in progress across an upgrade may need `spectoflow flow abort` — nothing else is lost).
- `eval/` (the reference scenarios and their scoring) and the test helpers.
- **A hard guarantee against a hostile agent.** The governance checks (policy, budgets, sandbox, approval) stop honest mistakes and leave a
  trace; what only a process that owns the agent can enforce is said in `docs/DECISIONS.md` (D87, D88, D90).
- Node: spectoflow needs Node ≥ 22. Raising that floor is a major change.

A security fix may break the rule above in a minor or a patch release when there is no other way (as the agent-command trust of 0.31.1
did). It is then the first line of the changelog.

## 8. Deprecation policy

- **Removing or changing the meaning of anything in §1–§6 happens only in a major release.**
- **It is announced first, in a minor release at least one release ahead**: the changelog has a *Deprecated* entry, the documentation says
  what replaces it, and the thing itself keeps working and prints a one-line `deprecated:` notice the first time it is used in a session
  (a CLI flag or command on stderr, a config key or file format through `spectoflow update` and the dashboard's update banner).
- `spectoflow update` migrates data for the replacement whenever it can (that is what the four migrations above are), and says what it did.
- A *new* required thing is not added in a minor release: a new rule, key or step is optional, or off until asked for.

## 9. How this is tested

`test/upgrade-compat.test.js` upgrades five fixture projects with the real `spectoflow update` — what the real `init` of **0.23.5**
(vendored dashboard), **0.27.2** (before the brain rename), **0.31.1** (workflow fitted), **0.36.0** (light install) and **0.43.0** wrote,
recorded under `test/fixtures/legacy/` by `scripts/record-legacy-fixtures.js`. Each gets a user's plan, spec, agent, skill, an edited kit
file, settings and an edited entry file, and must come out working (the dashboard reads it, `spectoflow next` runs its old workflow) with
every one of those intact. Before a release changes a format, record the release before it and add it to that file.
