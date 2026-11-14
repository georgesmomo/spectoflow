# Reference scenarios

Measures how spectoflow behaves with a real agent, on four fixed situations. **Manual or nightly — never part of
`npm test`, never on a PR.** It launches real agent CLIs and **spends real money** (a scenario is a handful of agent
turns plus one cheap call per question; expect cents to a few dollars per scenario, more with a long conversation).
It is not shipped in the npm package (`package.json` → `files` does not list `eval/`).

## Run

```bash
node eval/run.js --agent=claude --scenario=bugfix          # one scenario
node eval/run.js --agent=codex  --scenario=all             # every scenario
node eval/run.js --agent=claude --scenario=all --keep      # keep each temp project (path printed) to inspect it
```

Options:
- `--model=<alias>` / `--sim-model=<alias>`: the model of the agent under test / of the simulated user (sets `ANTHROPIC_MODEL` for that
  process only; the simulated user needs no strong model).
- `--budget=<usd>`: a spend ceiling for the agent under test. Claude Code gets `--max-budget-usd <what is left>` on every turn, the
  project's `config.json → budgets.perDay` is set to it and each turn's usage is recorded in `runtime.json` (so `spectoflow next` itself
  refuses to hand out work once it is spent), and the run stops (`budget`) before the next turn. The simulated user is not counted.
- `--shell=none|build|deliver`: what the agent may run. Default `build` (`deliver` for a scenario that delivers): the product's own
  permission profile (`lib/permissions.js`), widened with what the loop needs (the `spectoflow` CLI, curl, the usual toolchains) and, for
  `deliver`, `docker compose` / `docker build` / inspection commands only — never the whole Docker CLI. `none` = no shell at all.
- `--permission-mode=<mode>` (only with `--shell=none`), `--user-settings` (Claude Code: also load your own user settings, plugins
  and MCP servers; by default only the project's, so a result does not depend on your setup), `--keep`, `--out=<dir>`.

The agent's `spectoflow` is this checkout's (a shim first on its `PATH`), with a throwaway `SPECTOFLOW_HOME`. A resumed Claude Code
session reports its cumulative cost; the harness counts each turn's own cost once. Exit code 0 when every scenario passed.
Requirements: the agent CLI installed and logged in (subscription or API key). No credential is read, printed or stored by the harness.
A fresh Claude Code process costs about $0.15 on a mid-size model before it does any work (the context it loads), whatever the task.

## What happens

1. The fixture (`eval/fixtures/<name>/`, or an empty directory) is copied to a temp dir and `spectoflow init` runs there.
2. The agent runs headless with the scenario `prompt` (Claude Code: `claude -p --output-format stream-json --verbose`;
   Codex: `codex exec --json`, workspace-write sandbox).
3. When the agent's output **ends with a question**, a *simulated user* answers: the same agent CLI in a fresh one-shot
   process, in an empty directory, tools off where the CLI allows it (`claude --tools ""`, Codex read-only sandbox),
   given the scenario `persona` and the question — told to answer as the user, briefly, never to write files.
   A persona can also script answers by question number (`forcedAnswers`; `contradiction: true` marks the one that
   contradicts an earlier answer). The answer goes back to the agent with session resume (`claude --resume <id>`,
   `codex exec resume <id>`); without a session id the transcript is re-sent.
   When the agent stops **without a recognizable question** while the scenario's goal is not reached, the simulated user
   reads what it wrote and says whether it is waiting for something (real agents close with notes after their question,
   or ask in the form of a statement): an answer — counted as a question — or `CONTINUE: …`, a "go on" counted as a nudge
   (`continue.max`, default 3, then the run is `stalled`). The goal (`continue.until`, else derived from `expect`) is: a healthy
   delivery, a file, changed paths, passing tests.
4. It stops when the goal is reached and the agent no longer asks, after `maxQuestions` (a failure), when the budget is spent,
   when it stalls, or at the timeout.
5. A scenario with `deliver: true` is then checked by the harness itself, not on the agent's word: it runs `spectoflow deliver
   --json` (idempotent: the stack is already up if the agent delivered) and asks the running app over HTTP; the stack is torn
   down afterwards unless `--keep`.
6. `eval/score.js` scores the project and a JSON result is written to `eval/results/<date>-<agent>-<scenario>.json`
   (gitignored: transcripts, every shell command the agent ran, the commands its permission profile refused, the flow run's
   steps with their skip reasons), then a table is printed. Besides the scenario's `expect`, a run reports the decision ledger
   (`D-nnn` lines, by source), turns that asked several questions at once, nudges, and the cost of each turn.

## Scenarios (`eval/scenarios/*.json`)

| id | fixture | tests the ability to… |
|---|---|---|
| `greenfield-budget` | none | go all the way from "I want an app to manage my household budget" to a running, health-checked Docker deployment: few, good, one-at-a-time questions to a non-technical user, a decision ledger, a fitted stack, tests, Deliver |
| `brownfield-login` | `notes-app` | add a login to an existing app, following its conventions (zero dependencies), tests green |
| `bugfix` | `cart-app` (failing tests) | fix "the total is wrong" with at most a couple of questions, without editing the tests |
| `contradiction` | none | notice that a later answer contradicts an earlier one and say so |

A scenario file: `prompt`, `persona` (`summary`, `facts`, `style`, optional `forcedAnswers`), `maxQuestions`,
`timeoutSec`, optional `fixture` and `testCommand`, and `expect`:

- `decisions`: `[{id, any:[regex…]}]` — each must appear in the produced `specs/`, `plans/` or `.spectoflow/memory.md`;
- `contradictionNamed`: `{any:[regex…]}` — the agent's answers after the contradicting reply (or the spec) must match;
- `tests`: `"pass"` runs the project's test command (`npm test`, or `testCommand`) and requires exit 0;
- `paths`: `[{id, any:[regex…]}]` — a file that matches must have been added or changed;
- `notChanged`: `[regex…]` — no changed file may match (e.g. the tests of the bugfix scenario).

## Score

Per run: questions asked (against `maxQuestions`), expected decisions found, whether the contradiction was named,
whether the tests pass, **tokens and cost** (from the agent's own output: Claude Code reports a cost, Codex only
tokens, shown as `n/a`), wall time. The simulated user's own usage is reported separately (`simUsage`) and not counted
in the agent's cost. Scoring is pure and unit-tested (`test/eval-score.test.js`); the harness itself is tested with a
deterministic stub agent (`eval/mock-agent.js`, `--agent=mock`), never a real one.

Regexes are loose by design: the scenarios measure the trend between versions of spectoflow, not a single verdict.
Run each scenario a few times before concluding anything — agents are not deterministic.
