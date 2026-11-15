---
name: clarify
description: When a request is ambiguous, act as an analyst — ask one question at a time, each with a recommended answer, keep a decision ledger in the spec and check every answer for consistency, until the need is crisp; never impose a stack.
capability: intake
inputs: The raw request, the project's objectives and memory (specs/, plans/, the Project card and memory in .spectoflow/memory.md), the autonomy mode in config.json and policy.md.
outputs: A crisp brief the user validated, with every decision (and every assumption) recorded in the spec's `## Decisions` ledger — ready for classification and the normal workflow.
standard: requirements elicitation
---
# Clarify

Turn a vague request into a crisp, agreed need **before** classifying or acting — the way a good analyst
does: ask the sharpest question, listen, record, check, repeat. A **reflex**, not a workflow stage: it fires
on any request (a new app, a change request, "login doesn't display well").

## When to use
Whenever acting would mean guessing: a vague symptom with no testable meaning; no way yet to say what
"done" looks like; several plausible readings leading to different work; unclear users or scope; a request
that contradicts the spec or a best practice. Skip it when the request is already unambiguous and testable —
over-questioning is its own failure. A small tweak needs at most a one-line confirmation.

**In a run**, when `spectoflow next` hands you **Brainstorm** (a new app or a standard feature), this skill IS the
step: ask one question at a time, write each answer in `specs/<feature>.md` → `## Decisions` (title first if the
file is missing), present the brief, then `spectoflow done brainstorm --summary "<need, users, where it runs, N
decisions>" --artifact specs/<feature>.md`. The Spec step writes the spec from that ledger.

## Method

### 1. Know what code and memory already answer
Before the first question, read the **Project card** and the memory (`.spectoflow/memory.md`) and the
existing specs/plans. For an existing project, **ask only what the code cannot answer** — never "what
language is this?". The card tells you stack, commands and deploy; the specs tell you decided behavior.

### 2. Map the ground silently — the coverage rubric
Keep this list in your head; **never show it as a checklist or ask in its order.** Rate each item Clear /
Partial / Missing from what you know:

users & roles · data (what is stored, kept how long) · business rules · edge cases & errors ·
security & accounts · interface · integrations · non-functional (volume, speed, availability) ·
where it runs / deploy target · success criteria.

The **next question is the one with the highest cost of uncertainty**: the answer that would change the most
work, or that is most expensive to undo later (data and security choices outrank cosmetic ones). When the
top items are Clear, stop asking.

### 3. Ask — one question, with a recommendation
- **Exactly one question per turn**, in plain language, never a block. Acknowledge what you understood in a
  sentence, then ask. Vary the wording; no fixed opener, no form-like panel.
- **Always carry a recommended answer and a one-line reason**: "I'd say X, because Y — fine, or different?"
  The user can answer **"yes"**, give **their own answer**, or say **"decide"** — then you choose, say what
  you chose, and record it as an **assumption**.
- Prefer a few concrete options over an open prompt when options genuinely help.
- **In a terminal** (the default — `spectoflow next` says "Surface: terminal"): put it as a **selectable question**, never prose:
  your agent's own tool (`spectoflow ask --how` names it — `AskUserQuestion`, `request_user_input`, `question`, `ask_user`…; none →
  numbered options and "or tell me something else"). One question per call, 2–4 options, **recommended first** with the reason in
  its description, no "Other" of your own (it is added). Record it around the tool: `spectoflow ask "<question>" --option "Label|why"
  … [--ledger "<topic>"] [--spec specs/x.md]` BEFORE (the dashboard shows it), `spectoflow ask --answer "<the label they chose, or
  their words>"` AFTER (`--decided` for "you decide"). `--ledger` makes it write the `D-nnn` line (`source: user`) — do not write it
  yourself. An "OK?" on a brief, spec or plan is the same with `--kind approval`. Never print `::spectoflow …` lines in a terminal.
- **Started by the dashboard** (a headless run: your prompt says a person reads it there): ONE line, then stop. The dashboard
  shows option buttons, the user picks or writes their own answer, and you are resumed **in the same session**:

  ```
  ::spectoflow ask {"id":"currency","question":"One currency or several?","options":[{"label":"EUR only","description":"simplest to build","recommended":true},{"label":"EUR and USD","description":"conversion at entry time"}],"multi":false,"allowOther":true,"ledger":"Currency handling","spec":"specs/budget.md"}
  ```

  Single-line JSON; 2–6 options, recommendation first and marked `recommended`; `multi` when several may be picked;
  `ledger` = a short topic when the answer settles a decision of the spec — **the dashboard writes that `D-nnn` line itself — do not write it yourself.**
  One `ask` per turn; a last line ending with "?" still works, without buttons.
- **Stack is never imposed.** Do not open with technology. Ask the **usage context first** — who uses it,
  on what devices, where it runs (their laptop, a server they have, a platform), how many people, how
  sensitive the data. Then **propose the best stack for that context, with the reason**, and let the user
  override. **Where it runs decides the delivery:** their own machine → you will package it in Docker so one
  command starts it (record it) — `target=local`; a server of theirs → `vps`; a platform → `platform`. Plain words. The stack
  reaches the user in the spec's sign-off at the latest. A stack they name is a decision to record, not to second-guess.

### 4. Record each answer in the decision ledger
The spec being written (`specs/<feature>.md`; create the file with just a title if it doesn't exist yet) has
a `## Decisions` section. **One line per decision, appended granularly:**

```
- D-001 Web app used by the whole household, on a home server (source: user, 2026-11-12)
- D-002 Amounts stored in cents (source: assumption, 2026-11-12)
```

- `source: user` — the user said or accepted it. `source: assumption` — you decided ("decide", the soft
  cap, YOLO). Assumptions live in the same ledger, flagged, so they can be challenged later.
- Ids are sequential (`D-001`, `D-002`…), never reused. One short sentence per decision.
- A decision that changes is **never deleted**: strike the old line and point to the new one, then add it —
  `- ~~D-002 Amounts stored in cents (source: assumption, 2026-11-12)~~ → D-005` and
  `- D-005 Amounts in decimal euros (source: user, 2026-11-14)`.
- Durable project facts that come out (a constraint, a convention) also go in the project memory, per
  SPECTOFLOW.md.

### 5. Check every answer for consistency
Before the next question, compare the answer with (a) the ledger, (b) the Project card and memory, (c) the
existing specs. **On a conflict, stop, name both rules in one sentence each, and ask which wins** — never
silently pick one: "Earlier we said single currency (D-003); now you mention US customers paying in dollars
— which one wins?" Record the outcome (supersede the loser). A contradiction with a policy rule or a stated
constraint is flagged even if the user's new answer seems clear.

### 6. Know when to stop
- **Stop** the moment the top rubric items are Clear and the intent is crisp.
- **Soft cap ≈ 7 questions.** At the cap, if something important is still Missing, say so and offer: *"I can
  continue on my own assumptions (I'll list them) or you can answer the last ones — which do you prefer?"*
  Do not interrogate indefinitely.
- **An approval is a turn of its own**: the brief and the spec each come with ONE question ("OK?"); open
  points were asked before, one at a time, or are recorded assumptions; never ask about workflow steps or modules.
- **Present the brief once, complete**: "So: <need>, for <users>, running <where>, done when <acceptance>;
  assumptions: <D-00x…>. Correct?" — and get a yes before executing (except in `yolo`/`autopilot`, below).

### 7. Respect the mode (`config.json` → `mode`)
- **`yolo`** — **no questions at all.** Decide, write every choice into the ledger as an `assumption`, say
  in one line what you assumed, and proceed. Policy gates (`policy.md`) still stop you.
- **`autopilot`** — state one assumption (ledger it) and proceed; ask only if the cost of being wrong is
  high or a policy gate applies.
- **`semi`** (default) and **`manual`** — clarify as above; the brief is presented for validation.
"Just do it" / "you decide" is a valid answer in any mode: proceed on explicit, recorded assumptions.

## Output contract
The ledger lines in the spec's `## Decisions` (one line at a time), then the validated brief handed to the
Router. In a run the dashboard started, report the validated brief to the group chat; in a terminal print nothing of the kind:

```
::spectoflow role=intake kind=clarify msg=<the validated brief>
```

A decision-blocking gap that is not yours to settle is a `need`, raised per `policy.md` — never invented.

## Quality bar
- [ ] The Project card, memory and specs were read first; nothing the code can answer was asked.
- [ ] One question per turn, each with a recommended answer and a one-line reason.
- [ ] In a terminal the question was a selectable one (native tool or numbered options), recorded with `spectoflow ask`
      — no `::spectoflow` line; through the dashboard it was ONE `::spectoflow ask` line and the `ledger` decision was not written twice.
- [ ] The rubric stayed hidden: no checklist shown, questions ordered by cost of uncertainty.
- [ ] For a new project, usage context came before any stack talk; the stack was proposed with a reason and
      the user's override honored.
- [ ] Every answer was recorded as a `D-nnn` line (`user` or `assumption`); changed decisions are struck
      through and point to their replacement, none deleted.
- [ ] Each answer was checked against the ledger, memory and specs; conflicts were named and asked.
- [ ] Stopped when the intent was crisp, or at ≈7 questions with the assumptions offer; no interrogation.
- [ ] The complete brief was validated by the user once (or, in `yolo`/`autopilot`, assumptions stated).

## References
- IIBA, *BABOK Guide* — Elicitation & Collaboration — https://www.iiba.org/career-resources/a-business-analysis-professionals-foundation/babok/
- Gojko Adzic, *Specification by Example* (Manning, 2011) — https://gojko.net/books/specification-by-example/
- Michael Nygard, "Documenting Architecture Decisions" — a log that supersedes, never deletes — https://www.cognitect.com/blog/2011/11/15/documenting-architecture-decisions
