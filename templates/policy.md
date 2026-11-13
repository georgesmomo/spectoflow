# Policy — non-negotiable gates

Orthogonal to mode. Even in autopilot, these require **explicit human approval** before execution.

- **Production deployment** (build/release/deploy to prod).
- **Destructive migration** (irreversible drop/alter, data deletion, purge).
- **Security change** (auth, permissions, secrets, network exposure, session lifetime).
- **Committing spend / external side effect** (payment, purchase, mass send).
- **Source-of-truth drift at `done` / Major** (governance) — before a Major, or before a task flips to
  `done`, the `spec-source-guardian`'s drift check must be clean (or the drift explicitly accepted):
  the change is reflected in the spec **and** covered by a test. This gate *acknowledges*, it does not
  auto-fix — unresolved drift blocks the "done" until resolved or accepted.

When a step hits a gate: stop, explain the act and its risk in one line, ask [Approve / Cancel /
Modify], and record the decision in the runtime log. Overridable per project (add or relax gates).

## Rules the engine checks

The prose above is for you, the agent. The block below is also read by spectoflow itself, which enforces it
in **every mode, yolo included** — a person edits it; you never do (this file is protected: a run that writes
it fails). A file with no such block works as before. One rule per line, `- <kind> key:value …`:

| kind | what it does |
|---|---|
| `gate` | asks for explicit approval before a step starts, whatever the mode |
| `require` | the step can never be skipped by its `when:` and runs even if switched off in `workflow.md`; the run is refused when no step matches |
| `signoff` | after the step finishes, the user signs its result off before it counts as done |
| `forbid path:<glob>[,<glob>]` | an agent run may not write these paths (checked after the run; an isolated branch touching them is never merged or pushed) |
| `limit files:<n>` | a single run may change at most n files |

`on:` picks steps (`cap`, `profile`, `skill`, `step`), `when:` picks tasks (`size`, `type`, `touches`, `target`,
`rigor`, `mode`) — the same condition language as `workflow.md` (`=`, `!=`, `>=`, `|` for alternatives, `&&`,
`||`). Add `reason:"…"` to say why. A rule that cannot be read refuses every run until it is fixed.

```policy
- gate    on:profile=deliver when:target=vps|platform reason:"Delivering to a remote environment"
- require on:cap=security when:touches=auth|payment|secrets reason:"Sensitive area: a security review is required"
- signoff on:cap=quality when:rigor=critical reason:"Critical rigor: a person signs the review off"
- forbid  path:".github/workflows/**",".env",".env.local",".env.production",".env.*.local","**/*.pem","**/id_rsa*","**/id_ed25519*" reason:"credentials and CI are changed by people"
```
