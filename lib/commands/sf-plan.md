---
description: spectoflow — turn the validated spec into checkbox tasks in plans/
argument-hint: [spec or feature to plan]
---

Read `.spectoflow/SPECTOFLOW.md` and `.spectoflow/memory.md` first.

Request: $ARGUMENTS

Use the skill `.spectoflow/skills/write-plan` to turn the spec in `specs/` into small, ordered tasks in
`plans/` (`- [ ] T-001 Title @owner ~level`). If there is no spec for this yet, say so and offer `/sf-spec`
instead of guessing. Do not write code in this command; next is `/sf-build`.
