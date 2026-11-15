---
name: implement
description: Implement a plan task as small, conventional commits — red-green when a test exists, boy-scout cleanup on touched code, no scope creep.
capability: implementation
inputs: A `plans/*.md` task (checkbox item) with its linked spec section, and any failing test the testing capability already wrote for it.
outputs: Working code for the task, committed as one or more Conventional Commits, plus its status moved in `plans/*.md` (`spectoflow task`).
standard: Conventional Commits + YAGNI/DRY
---
# Implement

Turn one plan task into shipped code through small, well-described commits — nothing more than the
task asks for, nothing left messier than it was found.

## When to use
When the workflow reaches the `implementation` capability for a task in `plans/*.md` that is not yet
checked off, or when the group chat routes work to the developer persona.

## Method
1. **Re-read the task's contract first.** Open the linked spec section and the plan task's acceptance
   criteria before writing any code. If a test already exists for this task (unit/integration/e2e),
   run it — it should fail (**red**). If no test exists, note that in the report; do not silently skip
   testing, escalate to the `testing` capability if the task needs one.
2. **Build the smallest change that satisfies the criteria (YAGNI).** Implement only what the current task
   requires — no speculative config, no unused abstraction, no extra endpoint "while we're in here". Extra
   scope is a separate task.
3. **Make it pass, then clean it up (green → refactor).** Get the linked test green with the simplest
   correct code, then refactor for clarity and duplication (DRY: extract only at a *third* real occurrence).
4. **Apply the boy-scout rule to code you touch.** Leave the lines you had to open cleaner (naming, dead
   code, obvious lint issues) — but do not refactor unrelated files; that is its own task.
5. **Commit in small, working, Conventional Commits.** Each commit:
   - Builds and (if a test exists) passes on its own — no "WIP" or broken intermediate commits (trunk-based
     hygiene: the branch stays releasable).
   - Follows the Conventional Commits grammar: `<type>[optional scope]: <description>`, optional body and
     footer(s) after a blank line.
   - Uses `feat:` for new capability, `fix:` for a bug fix, other types (`refactor:`, `test:`, `docs:`,
     `chore:`, …) for the rest — the type matches what the commit does, not what the task was called.
   - Marks a breaking change with `!` before the colon (`feat(api)!: ...`) or a `BREAKING CHANGE:` footer,
     only when the task's contract says so.
   - Stays scoped to one logical change; split a task into several commits rather than bundle edits.
6. **Work task by task, and keep the status true** — never tick `[x]` by hand. `spectoflow task start T-001` when you begin
   (it refuses beyond `maxParallelTasks` in `config.json`, default 1: finish one first), build it, then
   `spectoflow task finish T-001 --note "<what you did>; <what the user should check>"` once it is implemented and tested.
   `finish` puts it in *to validate* for the user (modes manual, semi) or done (autopilot, yolo), names the next task to
   start, and the note is what the user reads in the dashboard to validate it. Then start that next task.

## Output contract
- Code changes committed with Conventional Commits messages as described above.
- Each task's status moved with `spectoflow task start|finish`, one at a time, with a `--note` — one line of the plan, never a full-file rewrite.
- In a dashboard run only (never in a terminal), progress and completion go to the group chat with:

```
::spectoflow role=implementation kind=progress msg=<task id> <what changed, one line>
::spectoflow role=implementation kind=commit msg=<commit type>(<scope>): <description>
::spectoflow role=implementation kind=done msg=<task id> done — <tests status: red→green | no test>
```

## Quality bar
- [ ] Task's acceptance criteria (from the spec/plan) are met — nothing more, nothing less.
- [ ] If a test existed for this task, it went red → green; if none existed, that is stated explicitly.
- [ ] No speculative code, config, or abstraction beyond what the task requires (YAGNI).
- [ ] No duplicated logic left behind that a third occurrence should have collapsed (DRY).
- [ ] Every commit builds/passes standalone and follows `<type>[scope]: <description>` grammar.
- [ ] Breaking changes are marked with `!` or a `BREAKING CHANGE:` footer, and only when real.
- [ ] Code the task touched is left cleaner (boy-scout), with no drive-by edits outside the task's scope.
- [ ] Statuses moved with `spectoflow task` (started, then finished), never ticked by hand.

## References
- Conventional Commits v1.0.0 — https://www.conventionalcommits.org/en/v1.0.0/ (type, optional scope, description, body, footer; `!` / `BREAKING CHANGE:` for breaking changes).
- Trunk-Based Development — https://trunkbaseddevelopment.com/ (small, short-lived changes to a branch that stays releasable).
- Martin Fowler, "YAGNI" — https://martinfowler.com/bliki/Yagni.html (build only what is needed now).
- "Don't repeat yourself" — https://en.wikipedia.org/wiki/Don%27t_repeat_yourself (the rule of three for extracting).
