---
description: spectoflow — clarify the need and write the spec in specs/
argument-hint: [the need, or the spec to refine]
---

Read `.spectoflow/SPECTOFLOW.md` and `.spectoflow/memory.md` first.

Request: $ARGUMENTS

Clarify until the need is crisp (skill `.spectoflow/skills/clarify`: one selectable question at a time — your agent's
own tool, then `spectoflow ask` so the dashboard shows it — each with your recommendation; answers recorded in the spec's `## Decisions` ledger), then write or update the spec with
the skill `.spectoflow/skills/write-spec` in `specs/`. Present it for validation before anything else —
unless the mode (`.spectoflow/config.json`) says to proceed. Do not plan or code in this command; next is
`/sf-plan`.
