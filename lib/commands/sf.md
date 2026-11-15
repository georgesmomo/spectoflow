---
description: spectoflow — say what you want; it clarifies, then runs the right path
argument-hint: [what you want to do]
---

Read `.spectoflow/SPECTOFLOW.md`, `.spectoflow/config.json` and `.spectoflow/memory.md` first.

Request: $ARGUMENTS

- Nothing after the command, or `status`: summarize progress from `plans/*.md` and `.spectoflow/runtime.json`
  and say what comes next. If `specs/` and `plans/` are both empty, greet me, state the mode and ask what I
  want to build.
- `init`: verify the setup. If `CLAUDE.md.tomerge` exists, merge it into `CLAUDE.md` and delete it.
- Anything else is a request: run the Router in `.spectoflow/SPECTOFLOW.md` — clarify when it is ambiguous
  (skill `.spectoflow/skills/clarify`, one selectable question at a time — your agent's own tool, plus `spectoflow ask`; for a new app or a standard feature that is the
  run's Brainstorm step, so start the run first), classify it, then run the flow:
  `spectoflow next --request "<the request>" --facts size=…,type=…` lists the steps to do now; do each with its
  skill, report it with `spectoflow done <step> --summary "…"`, and call `spectoflow next` again until the run
  is complete. Say the "Tell the user" line it prints (what it skips, and why). At a gate, ask me, then
  `spectoflow flow approve <step>` — a policy gate is mine alone: tell me what `next` says, and wait. The same path step by step: `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check`.
