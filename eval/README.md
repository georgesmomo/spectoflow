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

Options: `--permission-mode=<mode>` (Claude Code, default `acceptEdits` — the same as the product's own runner, so the
agent may be unable to run shell commands; `bypassPermissions` lets it run tests, only on a throwaway machine),
`--user-settings` (Claude Code: also load your own user settings, plugins and MCP servers; by default only the
project's, so a result does not depend on your setup), `--out=<dir>` (default `eval/results/`).
Exit code 0 when every scenario passed. Requirements: the agent CLI installed and logged in (subscription or API key).
No credential is read, printed or stored by the harness.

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
4. It stops when the agent no longer asks, after `maxQuestions` (a failure), or at the timeout.
5. `eval/score.js` scores the project and a JSON result is written to `eval/results/<date>-<agent>-<scenario>.json`
   (gitignored), then a table is printed.

## Scenarios (`eval/scenarios/*.json`)

| id | fixture | tests the ability to… |
|---|---|---|
| `greenfield-budget` | none | turn "I want an app to manage my household budget" into a spec by asking few, good questions to a non-technical user |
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
