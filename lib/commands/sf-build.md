---
description: spectoflow — implement the next task (or the one you name), tests first
argument-hint: [task id such as T-012, or nothing for the next one]
---

Read `.spectoflow/SPECTOFLOW.md` and `.spectoflow/memory.md` first.

Task: $ARGUMENTS

Take that task from `plans/*.md` — or the next unfinished one when none is named — and run it through the
flow: `spectoflow next --task <id> --from develop` (add `--facts type=…,touches=…` when you know them) lists
the steps to do now; do each with its skill — `.spectoflow/skills/implement`, and the tests with
`.spectoflow/skills/write-tests` — then `spectoflow done <step> --summary "…"`, and call `spectoflow next`
until the run is complete. Say the "Tell the user" line it prints (what it skips, and why). Small Conventional Commits, no
scope creep; set the task's status as you go and flip it to done only when the tests pass. If there is no plan
yet, say so and offer `/sf-plan`. Policy gates (`.spectoflow/policy.md`) still apply. When done, suggest `/sf-check`.
