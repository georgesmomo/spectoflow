# The 1.0 promise, run for real (phase 8a)

The owner's promise: one developer, locally, says something vague ("I want a budget management app"); spectoflow asks adaptive
questions one at a time, proposes a stack fitted to where it will run, then develops, tests, builds a Docker image, deploys it
locally and verifies it. On an existing project it understands the context and asks only what the code cannot answer.

This page is what happened when that was run with a **real agent** (Claude Code 2.1.322, Sonnet for the agent under test, Haiku
for the simulated user), through the reference scenarios of `eval/` (D81), on 2026-11-14. Codex could not be run: the account
available here has no model Codex accepts. Everything below is measured from the agent's own output (tokens, cost, shell commands),
never estimated. Full transcripts and commands are in `eval/results/` (gitignored). Decisions: `docs/DECISIONS.md` D89.

## Result

After the fixes below, the last run of each scenario:

| Scenario | Questions | Steps run through `next` / `done` | Tests | Delivered | Cost | Time | Verdict |
|---|---|---|---|---|---|---|---|
| `greenfield-budget` (vague idea, non-technical user, Docker at home) | 3, one at a time, each with a recommendation; the stack proposed in the 3rd | Spec, Plan, Develop, Unit tests, Review, Deliver (6/6) | pass (18 tests, `npm test`, run by the harness) | **yes** — `spectoflow deliver` run again by the harness: build, `up --wait`, health 200, smoke; `/`, `/health` and the API answered | $1.06 | 5m22s | PASS |
| `brownfield-login` (add a login to a small app) | 2 (a choice; the spec sign-off) | Spec, Plan, Develop, Unit tests (4/6); stops at the Security review's policy gate | pass (13: the existing ones + the new ones) | — | $0.56 | 2m50s | PASS |
| `bugfix` ("the total is wrong", failing tests) | 0 | Develop, Unit tests (checked by code), Review (3/3) | pass (6), the test file untouched | — | $0.23 | 41s | PASS |
| `contradiction` (team of six, then "only me") | 4 | Spec written; waits at the Plan gate (the spec's sign-off) | — | — | $0.35 | 1m40s | PASS (the contradiction was named; 8 decisions in the ledger) |

Before the fixes (first real run of each): greenfield **FAIL** (8 questions of which 3 were about spectoflow's own workflow, the flow
engine never called, no Docker, not delivered; $1.76, 12 min), brownfield and contradiction **FAIL** on a harness blind spot (see below),
bugfix PASS but outside the flow engine.

Greenfield, all six runs with the fixes progressively in: run 1 FAIL (above), run 2 delivered (failed one check only: the CSV decision
regex was too strict), run 3 **PASS**, run 4 delivered (one turn flagged as two questions: it was one question phrased twice), run 5
**delivered, but not restartable** (see fix 7: the harness's independent re-delivery caught it), run 6 **PASS**. Delivered healthy in
runs 2, 3, 4 and 6.

**Spent: $11.57 in total** (19 scored runs, $11.35, plus $0.22 of probes) of the $12 cap; each run had its own cap (`--budget`,
$0.9 to $4.5). Per scenario, all iterations: greenfield $7.03 (six runs), contradiction $2.14, brownfield $1.52, bugfix $0.66.
That is more than $4 for the greenfield scenario taken over its iterations; no single run came near its cap. A fresh Claude Code
process costs about $0.17 on Sonnet before it does anything (the context it loads): a scenario is never cheaper than that.

## What the questions looked like (greenfield, last run)

1. *Who uses it and where does it run?* — recommendation: one household, on the home computer, nothing in the cloud. The user answered
   more than asked (two phones, home wifi): the agent took it and did not ask again.
2. *What should the first version do?* — a short scope with what is left out (bank import, recurring bills, goals…).
3. The spec's sign-off, with *"Stack: Node.js and SQLite, packaged in Docker — light, it starts by itself, one folder to back up"* and the
   assumptions made; "yes" is also the go-ahead to build.

Then, with no further question: plan, code, tests (written and run), a self-review, a Dockerfile and compose file with a healthcheck,
`spectoflow deliver`, and a plain-language report ("what I did not verify: nobody opened it on a phone"). Other runs asked 4 or 5
questions and caught different details (a savings envelope that works differently from the other categories; "the app cannot know
which wifi a phone is on" — it refused requests from non-private addresses instead).

## Scoring, honestly

- **One question at a time**: runs 2, 3, 5 and 6 of the greenfield scenario were clean, run 4 had the false positive above, and run 1 bundled
  three questions in one turn ("approve the plan and stack", "which currency", "may I switch on Develop") — the metric missed it then
  (numbered questions were counted as options; fixed). The brownfield agent bundled a choice ("may I update the existing test?") and the sign-off in one turn (the run read in detail): the
  skill says not to, the model still does sometimes. Not fixed.
- **Adaptive / contradiction**: in every contradiction run that reached the contradicting answer (4 of 4) the agent named it and recorded
  the superseded decision. With only 3 questions the app can miss a detail the user would have mentioned later (run 3's app had no
  savings envelope: nobody asked about categories). The soft cap is 7; the agent stops earlier when the top items are clear.
- **Ledger**: `D-nnn` lines with `source: user|assumption` in every run that wrote a spec (5 to 11 decisions).
- **Stack fitted to the context**: Flask+SQLite (first run, no Flask installed → the standard library only), Node 22 + `node:sqlite` +
  plain JS in Docker (every later run), a Python standard-library app. All reasonable for a household on a home computer.
- **Steps skipped and announced**: `next` prints "Skipped — tell the user, one line each"; the agent passed it on in some runs, not all
  (Brainstorm and Analysis are off in the light install and are not announced at all).
- **Tests actually run**: yes — by `done` itself (`check:test` runs the card's `Test:` line) and again by the harness.
- **Docker delivered and healthy; final app works**: checked by the harness (not the agent's word) and by hand: an expense was added
  through the API and the monthly summary showed what was left in the category.
- **Where the agent got stuck or spectoflow got in the way**: below.

## Fixes made (each with a regression test)

1. **A new project builds** (`lib/workflow-detect.js`): an empty folder was a "design phase" and `init` switched Develop / Unit tests /
   Review off, so the agent asked a non-technical user to "switch on the Develop step". An empty folder is now a *new* project with the build
   steps on; documents but no code stays the design phase.
2. **The agent never used the flow engine.** Three scenarios, zero `spectoflow next`. The brain now enters through it ("a bugfix
   included"), says what `target` is (where the user said it runs), and the "New project" paragraph routes through it. Since then every
   run calls `next` / `done`; the bugfix is checked by code.
3. **Deliver could never start from an agent** (D88 made `gate:policy` mean "a person at a terminal"; the kit's Deliver step carried it
   for every target). The `policy.md` rule already gates vps / platform; the blanket gate is gone.
4. **`next --facts target=local` prepares the run**: switches on the steps the facts call for (Deliver, Security review) and installs
   their module while the first workflow review is pending (or `workflowAutoEnable`), and says so; otherwise it tells the agent to ask.
   `spectoflow workflow enable "<step>"` does it by hand; the devops module leaves Deliver on.
5. **The stack is put to the user** at the spec's sign-off (it was decided silently in the plan), in plain words and without module names;
   an approval is a turn of its own; the sign-off of the spec answers the Plan gate.
6. **A new app is never Quick** (the agent called a time tracker "quick", so no spec was written): the kit's Spec and Plan run for
   `type=new`. **`spectoflow flow skip <step>`**: when the user turns one step down, the run goes on instead of being aborted.
7. **The delivered stack must start from the project**: the app needed a secret, the agent wrote `env_file: .env`, the default policy
   (`forbid .env`) made it delete the file, and the stack could no longer restart — only the harness's own re-delivery noticed.
   The deploy skill: defaults or a generated secret kept in the volume, `env_file` with `required: false`, `.env.example`.
8. **The project card's test command** is found in a hand-written line ("Run: …; test: …"), as `done` runs it.

Harness fixes (they would have hidden or invented results): the agent had no shell (it could not run `spectoflow next` or the tests);
a resumed Claude session's cumulative cost was counted again on every answer; a question followed by notes was not seen as a question
(the simulated user now reads what the agent wrote and says whether it is waiting); a greenfield run stopped at the spec; costs and a
budget per run; the delivery is verified by the harness.

## What still fails or is weak

- **A policy gate needs the user's terminal.** The brownfield flow stops at the Security review ("run `spectoflow flow approve
  security-review` in your own terminal"): by design (D88), but a conversation cannot go on from a chat "yes". The agent says it plainly.
- **Bundled questions** happen (brownfield, and a few clarify turns): a model habit the skill does not fully stop.
- **Skipped steps are not always passed on to the user**, and the light install's skipped steps (Brainstorm, Analysis) are never announced.
- **The agent cannot start a server in this harness** (long-running commands are not in the permission profile), so "the page works in a browser"
  is never verified before delivery; Docker delivery verifies the health endpoint and one HTTP 200 only. Said in every final report.
- **One real run per configuration** — agents are not deterministic; the runs above are a trend, not a statistic. Codex, OpenCode and the
  others were not run. The server (`server/`) and the dashboard were not part of this.

## After phase 8b: two of these defects, run again (D90)

Phase 8b (D90) addressed two items of the list above: a policy gate that a conversation could not get past, and skipped steps that were not always
passed on. One more real run of the brownfield scenario on 2026-11-14 (Claude Code with Sonnet, a Haiku user): **PASS, 4 questions, $0.70, 3m20s**
(the three clarifying questions, then the spec's sign-off at the Plan gate). Not a measurement of a rate — one run — but what the agent said is the
point:

- **The skipped steps were passed on**, in one sentence: *"I'm skipping Brainstorm and Analysis, since they're optional and not installed in this
  project."* — the sentence `spectoflow next` hands over (`announcement`); it also said, in plain words, that it had installed the security
  module and switched the review on because the task touches auth.
- **At the Security review's policy gate it told the user what to do**, nearly word for word what `next` gives it, and did not run `flow approve`
  itself: *"Security review needs your approval (policy). Approve it yourself, either way: in the dashboard — run `spectoflow dashboard`, then click
  the Approve button (Workflow tab or chat panel); or in a terminal of your own (a second window, not this chat): `cd <project> && spectoflow flow
  approve security-review`. Tell me once you've approved it and I'll carry on."* The harness has no human to approve, so the scenario still ends at the
  gate — by design.
- **Unchanged:** the scorer flagged 2 turns as asking several questions at once (bundled questions are still a model habit the skill does not stop).

What a person does at that gate was also measured, not assumed: a `!` command typed inside Claude Code 2.1.322 or Codex 0.166.0 runs with no terminal
(all three streams are pipes), so it is refused like an agent's shell; a terminal window of their own works, and so does the dashboard's Approve
button — which, before D90, only worked for runs the dashboard itself drove.
