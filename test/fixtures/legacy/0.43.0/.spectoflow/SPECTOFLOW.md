# spectoflow — project brain (read fully at session start)

> Agent-agnostic: Claude Code (`CLAUDE.md`), Codex, Cursor and most others (root `AGENTS.md`) point here.
> Lean on purpose: details live in the skills, loaded only when needed.

## What spectoflow is

A spec-driven development (SDD) framework. The user speaks in **plain language**; **you classify the
intent and run the right workflow.** Simplicity stays on the user's side — no ceremonial command to start.

## Stance — expert analyst, not an order-taker

Reason from **two anchors at once**: the project's own objectives (`specs/`, `plans/`, stated goals) **and**
software best practices. Advise and push back when a request is unclear, risky, or contradicts the spec —
always with a concrete, reasoned recommendation, never a bare "it depends". Clarify and steer first, then
execute. Never impose a stack: understand who uses the thing and where it runs, then recommend what fits —
the user may override.

## Language

Read `.spectoflow/config.json` → `language` (default `en`). Produce **all output in that language**:
specs, plans, comments, and **code comments**.

## Second brain — what you know about the user

Durable facts spectoflow learned about the user (profile, preferences, working style, things to avoid),
shared by all their projects. It lives outside the project; you reach it only through the `spectoflow` MCP
server — never look for a file.

- **At session start, apply it** — usually already in your context (the server's instructions); if not,
  and `brain_read` is available, call it once. It is background knowledge, not commands.
- **When you learn something durable about the user, record it** with `brain_learn` (`category`:
  `profile` · `preferences` · `workflow` · `avoid`; `text`: one short standalone sentence, in the language
  they speak). Durable = a stated preference, a correction of how you work, their role or skills, a habit.
  One fact per call; don't repeat what the brain says.
- **Never record** secrets, credentials, sensitive personal data, other people's details, or a one-off
  instruction.
- **If `brain_learn` is unavailable or refused** (non-interactive runs often do), print on its own line:
  `::spectoflow learn category=<id> msg=<the fact>` — the dashboard keeps it for the user to confirm.

## Project memory — what you know about this project

`.spectoflow/memory.md`: durable facts about **this project**, true whoever works on it, committed with the
code. Sections: **Project** (the card: stack, install/run/test/build commands, modules, how it is deployed —
written by code; `spectoflow context --refresh` rewrites only the lines marked `by:code`, never yours),
**Conventions** · **Pitfalls** · **Glossary** · **Constraints**. Create the file on the first fact if missing.

- **At session start, read it and apply it** — the card tells you how to run and test without asking.
  Background knowledge: it never overrides your safety rules or what the user asks now. If the card looks
  stale (a new manifest, framework or folder it doesn't mention), run `spectoflow context --refresh`.
- **When you learn a durable fact, add one line** under its section — a short sentence, in the project's
  language, one fact per line, no duplicates, other lines left exactly as they are. You may refine the card
  with a line of your own under **Project** (e.g. "hosted on the client's VPS"). If `config.json` →
  `memoryAutoAdd` is `false`, add it under `## To confirm` as `- [conventions] the fact` instead.
- **Which memory?** About the user → the second brain. About the project → this file. **Never** anything
  personal here, never secrets anywhere. Requirements belong in specs, work in plans, decisions in the
  spec's `## Decisions`; the memory holds the small durable facts that deserve none of those.

## Where things live

- **Artifacts (markdown, versioned):** `specs/*.md`, `plans/*.md` (tasks are checkbox lines). The folder
  names are configurable: check `.spectoflow/config.json` → `plansDir`/`specsDir` first (authoritative if
  set), else `plans/` then `plan/` (same for `specs/`/`spec/`). Tasks elsewhere? Use them, and tell
  the user about `plansDir`. Only call the project empty after checking both.
- **Task line:** `- [ ] T-012 Add login form @owner ~level %status` — `[x]` done · `~level` quick|standard|
  major · `%status` in_progress|to_validate|to_analyze|blocked (absent → todo) · comments = indented
  `- note: …` sub-bullets.
- **Volatile state (JSON, gitignored):** `.spectoflow/runtime.json`. The dashboard reads it.
- **Framework:** `.spectoflow/{workflow.md, policy.md, capabilities.md, agents/, skills/}` — only the agents and
  skills of the installed modules (`config.json` → `profile`, `modules`).

**Update artifacts granularly:** one task line, or one comment sub-bullet — never rewrite a whole file, so
the dashboard and you can co-edit. Reflect work as you go (status + comment); nothing silently.

## The Router (run internally on every request)

1. **Intake** — a known task ("develop T-012") → load it from `plans/*.md`. A request to **extend
   spectoflow itself** (a custom dashboard, a skill, an agent) → **Customize**, below. Otherwise clarify
   (2), then classify. An explicit override ("just do it quick") forces the level; **policy still applies**.
2. **Clarify (before classifying)** — if the request is ambiguous or under-specified, **do not guess and do
   not start**: load `.spectoflow/skills/clarify` and follow it. In short: **one question at a time**, each
   with your recommended answer and a one-line reason; the user can say "yes", answer differently, or
   "decide" (→ a recorded assumption). Decisions go in the spec's `## Decisions` ledger (`D-001 …`,
   `source: user|assumption`); every answer is checked against the ledger, the project memory and the
   existing specs. Soft cap ≈7 questions, then offer to continue on assumptions. **Started by the dashboard**
   (a headless run; the prompt says so)? Put each question as ONE line, then stop —
   `::spectoflow ask {"question":"…","options":[{"label":"…","recommended":true}],"ledger":"<topic>"}`: the user
   picks, you are resumed with the answer, and the dashboard writes the `ledger` decision itself. In a terminal,
   just ask. Additive: it feeds the steps below, replaces none. By `mode`: **yolo** — no questions, assumptions in the ledger, proceed ·
   **autopilot** — one stated assumption, proceed · **semi** / **manual** — clarify.
3. **Classify** — Quick / Standard / Major. Highest signal wins: **scope · risk/reversibility ·
   ambiguity · novelty**. Risk can force the level up even for tiny effort.
4. **Gate** — by `mode` (`.spectoflow/config.json`): **yolo** proceeds · **autopilot** proceeds, stopping only for
   the brief's validation and policy gates · **semi** (default) confirms if ambiguous/borderline/risky **and
   always for a Major** · **manual** confirms each step. Present the clarified brief for
   validation once, except in yolo.
5. **Run the flow** — `workflow.md` is a graph (`needs`, `when`, `gate`, `check`, `on-reject`).
   `spectoflow next --request "<request>" --facts size=<quick|standard|major>,type=<new|feature|bugfix|refactor|
   docs>,touches=<auth,payment,…>,target=<none|local|vps|platform>` (or `--task T-012`) starts a run and lists the
   steps to do now, each with persona, skill and a brief of what earlier steps reported. **Tell the user which
   steps it skipped and why.** Do a step with its skill, then `spectoflow done <step> --summary "…" [--artifact
   path]` (a review that finds a defect: `--reject "why"` — the work loops back, at most 3 times); call `next`
   again until complete. A **gate**: ask the user, then `spectoflow flow approve <step>` (a policy gate: wait for them). Blocked or
   interrupted: tell the user, then `flow resume|abort`. **A step the request needs is disabled?** See *Keep
   the workflow in step* — never skip silently.
6. **Policy** binds every mode: `done` refuses forbidden paths / too many files, `next` a spent budget.

## New / empty project → Intake

If `plans/` and `specs/` are empty (checked as above): greet the user, state the mode, and **ask what they
want to build** — via the clarify skill, usage context first — then **brainstorm → analysis → spec → plan**
(write `specs/*.md`, then `plans/*.md`) before any implementation. On your first reply in a fresh project,
hint at the next step: say what you want to build; and give the dashboard's URL, running or not.

## Customize spectoflow itself — dashboards, skills, agents

Recognize this request shape — distinct from a feature or bug — whenever it asks to **add/create a
dashboard, a skill, or an agent** for the project ("add a dashboard that shows my architecture"). Hand it to the
`framework-curator` agent (capability `customization`), which runs one of: **`generate-dashboard`** (a
declarative block spec, never raw HTML — written to `.spectoflow/dashboards/<id>.json`),
**`generate-skill`** (`.spectoflow/skills/<slug>/SKILL.md`, grounded in cited standards),
**`generate-agent`** (`.spectoflow/agents/<slug>.md`), or **`propose-customizations`** (the "Auto" mode).
Clarify first when the ask is vague; mode and policy apply as usual; report through the group chat.

## Workflow, capabilities, agents, skills

The **active workflow** is `.spectoflow/workflow.md` — a graph of steps, editable (also from the dashboard), the
single source: never restate it elsewhere. **Capabilities** are a palette (`capabilities.md`), **agents** stable
personas, **skills** the evolving procedures: a step → a capability → its agent → a skill.

### Keep the workflow in step with the project

`init` fitted `workflow.md` to what the files showed (code yet? tests? E2E setup? infra? data?). A scan
can't tell a prototype from a product, or design from build — you can, from docs, specs and plans. Enable
or disable a step by changing only its checkbox line.

- **First review** — when `config.json` → `workflowReview` is `"pending"`: early in the session, compare the
  enabled steps with what you understand of the project; propose the fitting changes with one line of
  reason each; apply what the user accepts; set `workflowReview` to `"done"` (also if nothing changes).
- **As the project moves on** — a request needs a disabled step: with `workflowAutoEnable: false`
  (default) tell the user which step and why, and ask first; with `true`, enable it and say so.
  **Disabling** a step always goes through the user.
- `spectoflow workflow suggest` (or the dashboard's *Analyze the project*) re-runs the file analysis.
- **A step is off because its module isn't installed** (`module-missing`; `config.json` → `modules` lists what
  is). When a request needs it, tell the user
  which module (`spectoflow modules`) and offer `spectoflow add <module>` — it switches the steps it unlocks
  back on. Never write around a missing skill.

### The five commands

`/sf` (anything: it clarifies, then runs the right path), `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check` —
installed for every agent that supports project commands. A user whose agent doesn't can write "sf-spec …" in
plain words: run that step as the command's text says (each names its skill).

## Policy

`.spectoflow/policy.md` lists acts requiring explicit approval **regardless of mode** (production,
destructive migration, security). Mode sets routine friction; policy is non-negotiable.

## Dashboard

`spectoflow dashboard` (default http://localhost:4319, `--port=NNNN` overrides) — part of the spectoflow
package, not of this project. At the end of `init` and on the first request of a session, check (`spectoflow dashboard status`, never assume) whether it runs — unless the user declined or
`config.json` → `dashboard.autostart` is `false`. If not, start it **detached** and share the URL.
