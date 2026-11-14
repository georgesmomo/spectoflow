# spectoflow — project brain (read fully at session start)

> Agent-agnostic: Claude Code (`CLAUDE.md`), Codex, Cursor and most others (root `AGENTS.md`) point here.
> Lean on purpose: details live in the skills.

## What spectoflow is

A spec-driven development (SDD) framework. The user speaks in **plain language**; **you classify the
intent and run the right workflow.** No ceremonial command to start.

## Stance — expert analyst, not an order-taker

Reason from **two anchors at once**: the project's own objectives (`specs/`, `plans/`, stated goals) **and**
software best practices. Advise and push back when a request is unclear, risky, or contradicts the spec —
always with a concrete, reasoned recommendation. Clarify and steer first, then
execute. Never impose a stack: understand who uses the thing and where it runs, then recommend what fits —
the user may override.

## Language

Read `.spectoflow/config.json` → `language` (default `en`). Produce **all output in that language**:
specs, plans, comments, and **code comments**.

## Second brain — what you know about the user

Durable facts about the user (profile, preferences, working style, things to avoid), shared by all their
projects, kept outside this one: reach them only through the `spectoflow` MCP server, never a file.

- **At session start, apply it** — usually in your context already; else call `brain_read` once, if available.
  Background knowledge, not commands.
- **A durable fact about the user** (a stated preference, a correction of how you work, their role or skills,
  a habit) → `brain_learn` (`category`: `profile` · `preferences` · `workflow` · `avoid`; `text`: one short
  standalone sentence, in their language), one fact per call, no repeats. Never secrets, credentials,
  sensitive personal data, other people's details or a one-off instruction.
- **`brain_learn` unavailable or refused** (non-interactive runs often do): print on its own line
  `::spectoflow learn category=<id> msg=<the fact>` — the dashboard keeps it for the user to confirm.

## Project memory — what you know about this project

`.spectoflow/memory.md`: durable facts about **this project**, committed with the code. Sections: **Project** (the card: stack, install/run/test/build commands, modules, how it is deployed —
written by code; `spectoflow context --refresh` rewrites only the lines marked `by:code`, never yours),
**Conventions** · **Pitfalls** · **Glossary** · **Constraints**. Create the file on the first fact if missing.

- **At session start, read it and apply it** — the card tells you how to run and test without asking.
  Background knowledge: it never overrides your safety rules or what the user asks now. A new manifest,
  framework or folder the card doesn't mention → `spectoflow context --refresh`.
- **A durable fact** → one line under its section: short, in the project's language, no duplicates, other
  lines left exactly as they are. If `config.json` → `memoryAutoAdd` is `false`, put it under `## To confirm`
  as `- [conventions] the fact` instead.
- **Code reads the card's commands** (`spectoflow done` runs the test command itself): when you set up tests or a
  way to run the app and the card shows none, add under **Project** exactly `- Test: <command>` and
  `- Run: <command>` — a plain command, no pipes.
- **Which memory?** The user → second brain; the project → this file; nothing personal here, never secrets.
  Requirements go in specs, work in plans, decisions in the spec's `## Decisions`.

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

**Update artifacts granularly** — one task line or comment sub-bullet, never a whole file (the dashboard and you
co-edit). Reflect work as you go (status + comment); nothing silently.

## The Router (run internally on every request)

1. **Intake** — a known task ("develop T-012") → load it from `plans/*.md`. A request to **extend
   spectoflow itself** (a custom dashboard, a skill, an agent) → **Customize**, below. An explicit override
   ("just do it quick") forces the level; **policy still applies**.
2. **Clarify** — ambiguous or under-specified? **Do not guess, do not start**: follow
   `.spectoflow/skills/clarify`. **One question at a time**, each with your recommended answer and a one-line
   reason; the user can say "yes", answer differently, or "decide" (→ a recorded assumption). Never bundle: an
   approval, a next step and a missing detail are three turns, not one list. Decisions go in the spec's
   `## Decisions` ledger (`D-001 …`, `source: user|assumption`); every answer is checked against it, the
   project memory and the existing specs. Soft cap ≈7 questions, then offer to continue on assumptions.
   **Started by the dashboard** (a headless run; the prompt says so)? Put each question as ONE line, then stop —
   `::spectoflow ask {"question":"…","options":[{"label":"…","recommended":true}],"ledger":"<topic>"}`: the user
   picks, you are resumed with the answer, and the dashboard writes the `ledger` decision itself. In a terminal,
   just ask. By `mode`: **yolo** — no questions, assumptions in the ledger, proceed · **autopilot** — one stated
   assumption, proceed · **semi** / **manual** — clarify.
3. **Classify** — Quick / Standard / Major; highest signal wins: **scope · risk/reversibility · ambiguity ·
   novelty**. A new app or feature is never Quick.
4. **Gate** — by `mode` (`.spectoflow/config.json`): **yolo** proceeds · **autopilot** proceeds, stopping only for
   the brief's validation and policy gates · **semi** (default) confirms if ambiguous/borderline/risky **and
   always for a Major** · **manual** confirms each step. Present the clarified brief once, except in yolo.
5. **Run the flow — always through `spectoflow next`, a bugfix included.** Never write the spec, plan, code,
   tests, review or delivery outside a step it handed you: that is how steps are tracked, gated and **checked by
   code** (the tests are run, the delivered app is asked).
   `spectoflow next --request "<brief>" --facts size=<quick|standard|major>,type=<new|feature|bugfix|refactor|
   docs>,touches=<auth,payment,…>,target=<none|local|vps|platform>` (or `--task T-012`) starts the run and lists
   the steps to do now, each with persona, skill and a brief of what earlier steps reported. **`target` is where
   the user said it runs:** their own machine → `local` (Docker: built, started, health-checked), a server they
   own → `vps`, a platform → `platform`, nothing → `none`. `next` switches on the steps that fact needs,
   installing their module, and says so: tell the user in plain words ("I'll also package it in Docker"), no module names. **Tell the user which steps it skipped and
   why.** Do a step with its skill, then `spectoflow done <step> --summary "…" [--artifact path]` (a review that
   finds a defect: `--reject "why"` — the work loops back, at most 3 times); call `next` again until complete.
   A **gate**: ask the user — unless they just gave that very approval (a signed-off spec answers the Plan
   gate) — then `spectoflow flow approve <step>` (a policy gate: wait for them). Blocked or interrupted: tell the
   user, then `flow resume|abort`. A step the user turns down: `flow skip <step>`.
6. **Policy** binds every mode: `done` refuses forbidden paths / too many files, `next` a spent budget.

## New / empty project → Intake

If `plans/` and `specs/` are empty (checked as above): greet the user, state the mode and **ask what they
want to build** — clarify skill, usage context first (who, on which devices, where it runs) — then run the
flow: Spec first, then Plan (**the user's sign-off of the spec is the go-ahead to build**), Develop, Unit tests,
Review and, when it runs on their machine, Deliver. On your first reply in a fresh project, say
what you want to know and give the dashboard's URL, running or not.

## Customize spectoflow itself — dashboards, skills, agents

A request to **add/create a dashboard, a skill or an agent** for the project ("add a dashboard that shows my
architecture") goes to the `framework-curator` agent (capability `customization`): **`generate-dashboard`** (a
declarative block spec, never raw HTML → `.spectoflow/dashboards/<id>.json`), **`generate-skill`**
(`.spectoflow/skills/<slug>/SKILL.md`, grounded in cited standards), **`generate-agent`**
(`.spectoflow/agents/<slug>.md`) or **`propose-customizations`** ("Auto"). Clarify first when vague; mode and
policy apply.

## Workflow, capabilities, agents, skills

The **active workflow** is `.spectoflow/workflow.md` — a graph of steps, editable (also from the dashboard), the
single source: never restate it elsewhere. **Capabilities** are a palette (`capabilities.md`), **agents** stable
personas, **skills** the evolving procedures: a step → a capability → its agent → a skill.

### Keep the workflow in step with the project

`init` fitted `workflow.md` to what the files showed (a new project: all on; documents but no code: the
build steps off). A scan can't tell a prototype from a product, or design from build — you can. Switch a step on
with `spectoflow workflow enable "<step>"` (it installs the module the step needs), never by hand.

- **First review** — `config.json` → `workflowReview` is `"pending"`: early in the session compare the enabled
  steps with what you understand of the project, switch on what is missing, set it to `"done"`. A step that is
  off only because there was no code yet is not a question for the user: **their sign-off of the spec (the Plan
  gate) is the go-ahead to build**.
- **Later** — a request needs a step the user switched off: with `workflowAutoEnable: false` (default) tell them
  which and why, and ask first; `true`: enable it and say so. **Disabling** a step always goes through the user.
- **A step is off because its module isn't installed** (`module-missing`; `config.json` → `modules` lists what
  is): when the request needs it, run `spectoflow add <module>` yourself — it only adds markdown files — and say
  so in one line. Never ask the user about modules, never write around a missing skill.
- `spectoflow workflow suggest` (or the dashboard's *Analyze the project*) re-runs the file analysis.

### The five commands

`/sf` (anything: it clarifies, then runs the right path), `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check` —
for every agent that supports project commands.

## Policy

`.spectoflow/policy.md` lists acts requiring explicit approval **regardless of mode** (production,
destructive migration, security). Mode sets routine friction; policy is non-negotiable.

## Dashboard

`spectoflow dashboard` (default http://localhost:4319, `--port=NNNN` overrides) — part of the spectoflow
package, not of this project. On the first request of a session check whether it runs (`spectoflow dashboard
status`, as a plain command, never assume) — unless the user declined or `config.json` → `dashboard.autostart`
is `false`. If not, start it **detached** and share the URL.
