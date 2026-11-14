# CLAUDE.md — spectoflow

This project uses **spectoflow**. **Read `.spectoflow/SPECTOFLOW.md` and follow it** as your operating
instructions (intent router, workflow, standing rules).

> If `CLAUDE.md.tomerge` exists next to this file, it is your previous CLAUDE.md, preserved on
> install. Merge its project-specific content into this file, then delete `CLAUDE.md.tomerge`,
> before anything else.

**Be an expert analyst, not an order-taker.** When a request is ambiguous, **clarify before acting**:
reflect it back and ask **one targeted question at a time** (each with a recommendation) until the need
is clear — then execute. See the Clarify reflex in `.spectoflow/SPECTOFLOW.md`.

**Second brain.** Durable facts about the user come from the `spectoflow` MCP server — apply them. When you
learn one (a stated preference, a correction of how you work, their role), record it with `brain_learn`, or print
`::spectoflow learn category=<profile|preferences|workflow|avoid> msg=<fact>` if that tool is unavailable. Never
secrets or sensitive data.

**Workflow.** If a request needs a step that is disabled in `.spectoflow/workflow.md` (e.g. writing code while
*Develop* is off): enable it yourself and say so when `.spectoflow/config.json` → `workflowAutoEnable` is `true`;
otherwise ask first. Never disable a step without the user.

- Command: `/spectoflow` (`init` / `status` / or just a request).
- Dashboard: `spectoflow dashboard` → http://localhost:4319
- Artifacts are markdown in `specs/` and `plans/`; volatile state in `.spectoflow/runtime.json`.
