---
description: spectoflow — review the work and run the tests against the spec
argument-hint: [task, feature or nothing for the current changes]
---

Read `.spectoflow/SPECTOFLOW.md` and `.spectoflow/memory.md` first.

Scope: $ARGUMENTS

Check the work against the spec in `specs/`: run the project's tests (commands in `.spectoflow/memory.md`),
review the changes with the skill `.spectoflow/skills/code-review`, and report every acceptance criterion as
met, not met or untested — plus any drift between the spec and the code. Report first; fix only what I ask you
to fix. Optional checks (security, end-to-end) exist when their module is installed: `spectoflow modules`.
