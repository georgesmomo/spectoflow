'use strict';
/*
 * Per-agent adapters. The canonical brain is .spectoflow/SPECTOFLOW.md. Each agent needs a thin entry
 * file in the place IT reads, pointing back to the canonical brain — so the framework stays in
 * .spectoflow/ (swappable, no pollution) while every agent still finds its native entry point.
 * (Same pattern OpenSpec uses to support claude/codex/cursor/gemini/…)
 *
 * The REGISTRY is the single source: for each agent, the native entry file(s) to write (shims), the
 * default headless runner command (fills config.runners; user-adjustable), and how to detect it
 * (a PATH binary and/or existing agent dir). Order = default-agent priority when several are found.
 */
const fs = require('fs');
const path = require('path');

// Selectable questions (D93). Each first-rank agent's OWN tool for putting a question with choices to the user, from its own docs (checked
// Nov 2026; the model-facing schema of `how` is what the docs / source say, never guessed):
//   claude    AskUserQuestion      https://code.claude.com/docs/en/tools-reference.md (1-4 questions, 2-4 options, "Other" always added; not in `-p`)
//   codex     request_user_input   openai/codex codex-rs/core/src/tools/handlers/request_user_input_spec.rs + tools/src/tool_config.rs (Plan mode only,
//                                  or `--enable default_mode_request_user_input`; 2-3 options; `codex exec` rejects it)
//   kimi      AskUserQuestion      MoonshotAI/kimi-cli src/kimi_cli/tools/ask_user/__init__.py (since 1.14.0; unavailable with `--print`)
//   opencode  question             anomalyco/opencode packages/opencode/src/tool/question.ts (a "type your own answer" choice is added; denied in `opencode run`)
//   gemini    ask_user             google-gemini/gemini-cli docs/tools/ask-user.md (type choice | text | yesno; forbidden in `gemini -p`)
//   cursor    AskQuestion          forum.cursor.com (no official page: model-gated, auto-skipped in `cursor-agent -p`) — said so, with the fallback
//   copilot   ask_user             github/copilot-cli changelog (v0.0.387; "one question at a time", a free-text answer is always offered)
// Droid, Auggie, Goose, Kiro, Antigravity: no such tool found in their docs — they get the numbered-options fallback.
// `spectoflow ask --how` prints this for the agent running it (`shellEnv` below tells which one that is); the shims quote it.
const ASK = {
  claude: { tool: 'AskUserQuestion', how: 'one question per call, 2-4 options (label of 1-5 words, the reason in the description), your recommended option first with "(Recommended)" at the end of its label; never an "Other" option of your own (the dialog adds one). Not available in `claude -p`.' },
  codex: { tool: 'request_user_input', how: 'Plan mode only (or `codex --enable default_mode_request_user_input`): one short question, 2-3 options (label of 1-5 words + description), the recommended one first with "(Recommended)" at the end of its label; no "Other" option (added). In another mode or in `codex exec` it is unavailable: use numbered options.' },
  kimi: { tool: 'AskUserQuestion', how: 'one question per call, 2-4 options (label of 1-5 words + description), the recommended one first; "Other" is added by the UI. Unavailable with `--print`.' },
  opencode: { tool: 'question', how: 'one question with options (label of 1-5 words + description), the recommended one first; a "type your own answer" choice is added. Denied in `opencode run`.' },
  gemini: { tool: 'ask_user', how: 'type "choice", one question, 2-4 options (label of 1-5 words + description), the recommended one first; "Other" is added. Forbidden in `gemini -p`.' },
  cursor: { tool: 'AskQuestion', how: 'only when your model offers it (some models ask in plain text; it is skipped in `cursor-agent -p`): one question, options, the recommended one first. Otherwise numbered options.' },
  copilot: { tool: 'ask_user', how: 'one question at a time with choices, the recommended one first; a free-text answer is always offered.' },
};
const NUMBERED = 'no such tool? print numbered options — "1) <option> (recommended: <why>)", "2) …", "or tell me something else" — and wait for the reply';
const askNote = (id) => {
  const h = ASK[id];
  return `**Questions.** In a terminal session never print \`::spectoflow …\` lines (they are for runs the dashboard starts). Put each question to the user as a **selectable question** with your own tool${h ? `, \`${h.tool}\`: ${h.how}` : ` (${NUMBERED})`}. One question at a time, 2–4 options, the recommended one first with its reason. Run \`spectoflow ask "<question>" --option "Label|why" …\` first (the dashboard shows it) and \`spectoflow ask --answer "<their choice>"\` after (it also writes the spec's decision ledger). Started by the dashboard (the prompt says so)? ONE \`::spectoflow ask {…}\` line instead, then stop.`;
};
// A root file several agents share (AGENTS.md) names every tool: each agent finds its own.
const askNoteShared = () => `**Questions.** In a terminal session never print \`::spectoflow …\` lines (they are for runs the dashboard starts). Put each question to the user as a **selectable question** with your own tool: ${Object.values(ASK).map((h, i) => `${Object.keys(ASK)[i] === 'claude' ? 'Claude Code' : Object.keys(ASK)[i][0].toUpperCase() + Object.keys(ASK)[i].slice(1)} \`${h.tool}\``).join(' · ')} (\`spectoflow ask --how\` says how to use yours; ${NUMBERED}). One question at a time, 2–4 options, the recommended one first with its reason. Run \`spectoflow ask "<question>" --option "Label|why" …\` first (the dashboard shows it) and \`spectoflow ask --answer "<their choice>"\` after (it also writes the spec's decision ledger). Started by the dashboard (the prompt says so)? ONE \`::spectoflow ask {…}\` line instead, then stop.`;

const CLAUDE_MD = `# CLAUDE.md — spectoflow

This project uses **spectoflow**. **Read \`.spectoflow/SPECTOFLOW.md\` and follow it** as your operating
instructions (intent router, workflow, standing rules).

> If \`CLAUDE.md.tomerge\` exists next to this file, it is your previous CLAUDE.md, preserved on
> install. Merge its project-specific content into this file, then delete \`CLAUDE.md.tomerge\`,
> before anything else.

**Be an expert analyst, not an order-taker.** When a request is ambiguous, **clarify before acting**:
reflect it back and ask **one targeted question at a time** (each with a recommendation) until the need
is clear — then execute. See the Clarify reflex in \`.spectoflow/SPECTOFLOW.md\`.

**Second brain.** Durable facts about the user come from the \`spectoflow\` MCP server — apply them. When you
learn one (a stated preference, a correction of how you work, their role), record it with \`brain_learn\`; if that tool is unavailable in a run the dashboard started,
print \`::spectoflow learn category=<profile|preferences|workflow|avoid> msg=<fact>\` (never in a terminal). Never
secrets or sensitive data.

**Project memory.** Facts about *this project* (conventions, pitfalls, domain vocabulary, constraints) live in
\`.spectoflow/memory.md\`, committed — read it at session start and apply it. When you learn one, add a line under
its section (or under \`## To confirm\` as \`- [category] fact\` when \`.spectoflow/config.json\` → \`memoryAutoAdd\` is
\`false\`). About the user → second brain; about the project → this file. Never anything personal there.

**Workflow.** Run the work through \`spectoflow next\` (see the Router), never around it: it starts the run, hands out
each step with its skill, and checks the tests and the delivered app by code. The user's sign-off of the spec (the Plan
gate) is the go-ahead to build (no question about switching steps on); \`next\` switches on the steps a request's facts need. A step the
user switched off that a request needs: enable it yourself and say so (\`.spectoflow/config.json\` → \`workflowAutoEnable\`, on by default; when \`false\`, ask first).
Never disable a step without the user. Keep task statuses true with \`spectoflow task start|finish\` (never tick \`[x]\` by hand). To add a
dashboard, view, skill or agent: \`spectoflow tab list\` (it may exist already), then \`spectoflow dashboard|skill|agent create "…"\` — never by hand.

${askNote('claude')}

**Commands.** \`/sf\` (say what you want), \`/sf-spec\`, \`/sf-plan\`, \`/sf-build\`, \`/sf-check\` — where your agent
supports project commands. If it doesn't, the user may type the phrase in plain words ("sf-spec a login page"):
run the matching step of \`.spectoflow/SPECTOFLOW.md\` (spec → plan → build → check).

- Dashboard: \`spectoflow dashboard\` → http://localhost:4319
- Artifacts are markdown in \`specs/\` and \`plans/\`; volatile state in \`.spectoflow/runtime.json\`.
`;

const ROOT_AGENTS_MD = `# AGENTS.md — spectoflow

This project uses **spectoflow**. **Read \`.spectoflow/SPECTOFLOW.md\` and follow it** as your operating
instructions. Artifacts are markdown in \`specs/\` and \`plans/\`; the workflow is \`.spectoflow/workflow.md\`.

**Be an expert analyst, not an order-taker.** When a request is ambiguous, **clarify before acting**:
reflect it back and ask **one targeted question at a time** (each with a recommendation) until the need
is clear — then execute. See the Clarify reflex in \`.spectoflow/SPECTOFLOW.md\`.

**Second brain.** Durable facts about the user come from the \`spectoflow\` MCP server — apply them. When you
learn one (a stated preference, a correction of how you work, their role), record it with \`brain_learn\`; if that tool is unavailable in a run the dashboard started,
print \`::spectoflow learn category=<profile|preferences|workflow|avoid> msg=<fact>\` (never in a terminal). Never
secrets or sensitive data.

**Project memory.** Facts about *this project* (conventions, pitfalls, domain vocabulary, constraints) live in
\`.spectoflow/memory.md\`, committed — read it at session start and apply it. When you learn one, add a line under
its section (or under \`## To confirm\` as \`- [category] fact\` when \`.spectoflow/config.json\` → \`memoryAutoAdd\` is
\`false\`). About the user → second brain; about the project → this file. Never anything personal there.

**Workflow.** Run the work through \`spectoflow next\` (see the Router), never around it: it starts the run, hands out
each step with its skill, and checks the tests and the delivered app by code. The user's sign-off of the spec (the Plan
gate) is the go-ahead to build (no question about switching steps on); \`next\` switches on the steps a request's facts need. A step the
user switched off that a request needs: enable it yourself and say so (\`.spectoflow/config.json\` → \`workflowAutoEnable\`, on by default; when \`false\`, ask first).
Never disable a step without the user. Keep task statuses true with \`spectoflow task start|finish\` (never tick \`[x]\` by hand). To add a
dashboard, view, skill or agent: \`spectoflow tab list\` (it may exist already), then \`spectoflow dashboard|skill|agent create "…"\` — never by hand.

${askNoteShared()}

**Commands.** \`/sf\` (say what you want), \`/sf-spec\`, \`/sf-plan\`, \`/sf-build\`, \`/sf-check\` — where your agent
supports project commands. If it doesn't, the user may type the phrase in plain words ("sf-spec a login page"):
run the matching step of \`.spectoflow/SPECTOFLOW.md\` (spec → plan → build → check).
`;

const GEMINI_MD = `# GEMINI.md — spectoflow

This project uses **spectoflow**. **Read \`.spectoflow/SPECTOFLOW.md\` and follow it** as your operating
instructions (intent router, workflow, standing rules). Artifacts are markdown in \`specs/\` and
\`plans/\`; the workflow is \`.spectoflow/workflow.md\`.

**Be an expert analyst, not an order-taker.** When a request is ambiguous, **clarify before acting**:
reflect it back and ask **one targeted question at a time** (each with a recommendation) until the need
is clear — then execute. See the Clarify reflex in \`.spectoflow/SPECTOFLOW.md\`.

**Second brain.** Durable facts about the user come from the \`spectoflow\` MCP server — apply them. When you
learn one (a stated preference, a correction of how you work, their role), record it with \`brain_learn\`; if that tool is unavailable in a run the dashboard started,
print \`::spectoflow learn category=<profile|preferences|workflow|avoid> msg=<fact>\` (never in a terminal). Never
secrets or sensitive data.

**Project memory.** Facts about *this project* (conventions, pitfalls, domain vocabulary, constraints) live in
\`.spectoflow/memory.md\`, committed — read it at session start and apply it. When you learn one, add a line under
its section (or under \`## To confirm\` as \`- [category] fact\` when \`.spectoflow/config.json\` → \`memoryAutoAdd\` is
\`false\`). About the user → second brain; about the project → this file. Never anything personal there.

**Workflow.** Run the work through \`spectoflow next\` (see the Router), never around it: it starts the run, hands out
each step with its skill, and checks the tests and the delivered app by code. The user's sign-off of the spec (the Plan
gate) is the go-ahead to build (no question about switching steps on); \`next\` switches on the steps a request's facts need. A step the
user switched off that a request needs: enable it yourself and say so (\`.spectoflow/config.json\` → \`workflowAutoEnable\`, on by default; when \`false\`, ask first).
Never disable a step without the user. Keep task statuses true with \`spectoflow task start|finish\` (never tick \`[x]\` by hand). To add a
dashboard, view, skill or agent: \`spectoflow tab list\` (it may exist already), then \`spectoflow dashboard|skill|agent create "…"\` — never by hand.

${askNote('gemini')}

**Commands.** \`/sf\` (say what you want), \`/sf-spec\`, \`/sf-plan\`, \`/sf-build\`, \`/sf-check\` — where your agent
supports project commands. If it doesn't, the user may type the phrase in plain words ("sf-spec a login page"):
run the matching step of \`.spectoflow/SPECTOFLOW.md\` (spec → plan → build → check).
`;

// The command init wrote before 0.36 (now an alias of /sf, refreshed only while it is still this text).
const LEGACY_SLASH_CMD = `---
description: spectoflow — spec-driven control (init / status / or just a request)
---

Read \`.spectoflow/SPECTOFLOW.md\` and \`.spectoflow/config.json\` first.

Argument: \`$ARGUMENTS\`

- \`init\`: verify setup. If \`CLAUDE.md.tomerge\` exists, merge it into \`CLAUDE.md\` and delete it. If
  \`specs/\` and \`plans/\` are empty, greet me, state the mode, and start Intake (brainstorm → analysis
  → spec → plan) by asking what I want to build.
- \`status\`: summarize progress from \`plans/*.md\` and \`.spectoflow/runtime.json\`.
- otherwise: treat \`$ARGUMENTS\` as a request and run the Router in \`.spectoflow/SPECTOFLOW.md\`.
`;

// Priority order = which agent becomes the default when several are detected.
//
// `commands` names the project-level command format the agent reads (lib/commands.js renders the five /sf*
// commands into it). Only formats confirmed in the agent's own docs are set:
//   claude   .claude/commands/*.md          https://code.claude.com/docs/en/slash-commands
//   opencode .opencode/commands/*.md        https://opencode.ai/docs/commands/
//   gemini   .gemini/commands/*.toml        https://geminicli.com/docs/cli/custom-commands/
//   skills   .agents/skills/<name>/SKILL.md Codex (custom prompts are user-level only and deprecated for skills:
//            https://learn.chatgpt.com/docs/custom-prompts, https://learn.chatgpt.com/docs/build-skills),
//            Antigravity CLI (each skill is a /command: https://antigravity.google/docs/skills/),
//            Cursor (https://cursor.com/docs/skills), Copilot CLI
//            (https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)
// An agent without `commands` (Kiro, Droid, Auggie, Goose, Kimi: no confirmed project command format) gets the
// five phrases listed in its root shim instead.
//
// `docsUrl` points at that agent's own official CLI docs — cited from the research pass that set
// `runner`/`headless`, never guessed; it's surfaced verbatim in the dashboard's Documentation tab so
// "which agent is this and where do I read about it" has a real answer, not just an id.
//
// `headless: false` marks an agent spectoflow can DETECT and let you set as active, but never spawn
// itself — no confirmed non-interactive one-shot mode (prompt as trailing arg → stdout → exit) as of
// this research pass, so `runner` is null on purpose (a fabricated command would just fail silently
// for real users). The dashboard still lists it and shows why Run/Orchestrate/Summarize are disabled
// for it, rather than hiding it — you can drive it yourself in its own terminal meanwhile, and
// `config.json → runners` is still yours to hand-wire a command into if one ships later.
//
// `output` (optional, default 'text') says how the agent's stdout is read — see lib/agent-output.js. It applies
// to the registry's own runner command (and the legacy defaults below); a custom command from config.json keeps
// plain text unless the project sets `config.json → runnerOutput.<agent>` explicitly.
//
// A runner string with more than one flag deliberately puts the trailing prompt right after whichever
// flag takes a value (e.g. `copilot -s --allow-all-tools -p`, not `copilot -p --allow-all-tools`) —
// runner.js spawns `[...parts.slice(1), prompt]`, appending the prompt as the LAST token, so a
// value-taking flag must be the last one in the string or the prompt lands on the wrong flag.
//
// Researched against both github.com/Fission-AI/OpenSpec/blob/main/docs/supported-tools.md and
// github.github.io/spec-kit/reference/integrations.html (broad agent-compatibility lists) — those
// pages document IDE/slash-command integration, not headless CLI support, so every entry below was
// independently verified against that tool's own primary docs regardless of appearing there.
//
// Left out of KNOWN_AGENTS entirely (not even headless:false) — researched, not re-added on a whim:
// DeepSeek Harness (deepseek-ai/deepseek-harness). It has no single installable binary to detect —
// it's invoked as `npx @deepseek-ai/dsh <subcommand>`, is explicitly a local WEB-APP framework (not a
// terminal chat/prompt tool like the others), and ships as an August-2026 "developer preview" whose
// APIs the project itself says will change. Detecting "is npx present" would not mean deepseek-harness
// is; it doesn't fit this registry's detection model. Revisit once it (or Kimi) publishes a real
// one-shot flag, or wire a custom command into config.json → runners by hand in the meantime.
//
// `permissions` (optional; claude and codex only) maps a permission profile — read | build | deliver | yolo — to the
// EXTRA command-line arguments that make the registry's own runner command run with exactly that much trust (D83,
// lib/permissions.js picks the profile from the autonomy mode × the step). A value is an argument array, or a
// function of the context `{ read, build, deliver }` (lists of `program subcommand` prefixes the profile may run —
// lib/permissions.js owns them, project commands included) returning one. `permissionFlags` are the flags the
// runner string carries that these arguments replace (removed from it first). Like `runner`, this is registry CODE —
// never read from config.json — so it adds no trust hole: a custom runner command is never given any of it.
//   read     no file writes
//   build    edits + the project's own test/build/install commands
//   deliver  build + docker / compose + `spectoflow deliver`
//   yolo     full trust — only ever picked for a run inside an isolated worktree (lib/permissions.js)
// Flags verified against `claude --help` 2.1.322 + https://code.claude.com/docs/en/permissions and `codex exec --help`
// 0.166 + https://learn.chatgpt.com/docs/developer-commands?surface=cli (never guessed). An agent without `permissions`
// (cursor, gemini, opencode, kiro, antigravity, copilot, droid, auggie, goose) keeps its runner command as it is — best
// effort: several already carry their own trust flag (`--trust-all-tools`, `--allow-all-tools`), none documents a
// finer split we could confirm.
const claudeAllow = (cmds) => cmds.map((c) => `Bash(${c} *)`);
// `c.exact`: commands allowed exactly as written, no argument after them (version probes: `node -v`). `c.rules`: Bash rules written out in full — a
// `*` in the middle, which the prefix form cannot say (loopback `curl`, D101). `c.denyRules`: the same for deny rules (a deny wins over an allow).
const claudeExact = (cmds) => (cmds || []).map((c) => `Bash(${c})`);
const claudeRules = (cmds) => (cmds || []).map((c) => `Bash(${c})`);
// --allowedTools / --disallowedTools take a variable number of values and would swallow the prompt (the last
// argument runner.js appends): the arguments always END with `--permission-mode <mode>`, which takes exactly one.
// Denied whatever the allow-list says (a deny rule wins): each command both with arguments and bare. `git push` always; lib/permissions.js DENY_COMMANDS adds the approvals and local git history loss.
const claudeDeny = (c) => ['--disallowedTools', ...[...new Set(['git push', ...((c && c.deny) || [])])].flatMap((x) => [`Bash(${x} *)`, `Bash(${x})`]), ...claudeRules(c && c.denyRules)];
const CLAUDE_PERMISSIONS = {
  // dontAsk: whatever would prompt is denied (nobody answers in -p); reads and the read-only commands still run.
  read: (c) => ['--allowedTools', ...claudeAllow(c.read), ...claudeExact(c.exact), '--disallowedTools', 'Edit', 'Write', 'NotebookEdit', '--permission-mode', 'dontAsk'],
  // acceptEdits + an allow-list: the agent edits and runs the project's commands, anything else is denied.
  // `c.mcp`: tool rules of the project's own MCP servers (D100c: the Playwright server of the E2E step, lib/permissions.js `projectMcpTools`).
  build: (c) => ['--allowedTools', ...claudeAllow(c.build), ...claudeExact(c.exact), ...claudeRules(c.rules), ...(c.mcp || []), ...claudeDeny(c), '--permission-mode', 'acceptEdits'],
  deliver: (c) => ['--allowedTools', ...claudeAllow([...c.build, ...c.deliver]), ...claudeExact(c.exact), ...claudeRules(c.rules), ...(c.mcp || []), ...claudeDeny(c), '--permission-mode', 'acceptEdits'],
  yolo: ['--permission-mode', 'bypassPermissions'],
};
// Codex: `exec` never asks (no -a flag); --sandbox is the whole story. workspace-write cannot reach the Docker
// socket ("permission denied" — checked with `codex sandbox`, and a socket cannot be added as a writable root), so
// deliver needs danger-full-access; it is reached only by a step declared profile:deliver (gated by the engine).
const CODEX_NEVER = ['-c', 'approval_policy="never"'];
const CODEX_PERMISSIONS = {
  read: ['--sandbox', 'read-only', ...CODEX_NEVER],
  build: ['--sandbox', 'workspace-write', ...CODEX_NEVER],
  deliver: ['--sandbox', 'danger-full-access', ...CODEX_NEVER],
  yolo: ['--dangerously-bypass-approvals-and-sandbox'],
};

// `resume` (optional; claude and codex — the first-rank agents) turns a session id into the arguments that continue that
// session, appended AFTER the permission arguments and BEFORE the prompt (D84). Claude: `--resume <id>` (verified: the
// resumed run keeps the session id and remembers the conversation). Codex: the `resume` subcommand — `codex exec
// <options> resume <id> <prompt>`, options before it: `exec resume` itself has no `--sandbox` (the argument order was checked
// against codex 0.166, which echoed the same thread id; a full resumed turn could not be run with this machine's account).
// An agent without it is not resumed: the caller starts a fresh run with a compact hand-off instead.
const CLAUDE_RESUME = (id) => ['--resume', id];
const CODEX_RESUME = (id) => ['resume', id];

// `modelArgs` (optional) turns a model id into the arguments that pick the model of the registry's own command (D97a) — like `permissions`,
// registry CODE applied to the agent's own runner string only, never to a custom command. They go before the resume tail and the prompt (the
// prompt stays the last token). `modelPromptFlag`: the flag the runner string ENDS on when that flag takes the prompt as its value (gemini `-p`,
// copilot `-p`) — the model arguments are put before it, or the prompt would land on `--model`'s value. Flags checked against `claude --help`
// 2.1.322 and `codex exec --help` 0.166 on this machine; the others from their own docs (cited at the entry) and NOT run here. An agent without
// `modelArgs` (kiro, antigravity, kimi, droid, auggie, goose) has no documented one-shot model flag we could confirm: it runs on its own default.
const MODEL_FLAG = (id) => ['--model', id];
const MODEL_SHORT = (id) => ['-m', id];

const REGISTRY = [
  {
    id: 'claude',
    ask: ASK.claude,
    shellEnv: ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'], // https://code.claude.com/docs/en/env-vars.md (CLAUDECODE=1 in the shell tool's environment — seen live)
    label: 'Claude Code',
    entries: [
      { path: 'CLAUDE.md', content: CLAUDE_MD },
    ],
    commands: 'claude',
    // stream-json (+ --verbose, required with it in -p mode) lets the dashboard read the run's real usage
    // (tokens, cost) from the final `result` event — see lib/agent-output.js.
    runner: 'claude -p --output-format stream-json --verbose --permission-mode acceptEdits',
    output: 'claude-stream-json',
    streamArgs: ['--include-partial-messages'], // the answer arrives in pieces (D98a) — `claude --help` 2.1.322: needs -p and --output-format stream-json, both in `runner`
    permissions: CLAUDE_PERMISSIONS,
    permissionFlags: ['--permission-mode'],
    resume: CLAUDE_RESUME,
    modelArgs: MODEL_FLAG, // claude --model <alias or id>
    headless: true,
    docsUrl: 'https://code.claude.com/docs/en/cli-reference',
    detect: { bin: 'claude', dirs: ['.claude'] },
  },
  {
    id: 'codex',
    ask: ASK.codex,
    shellEnv: ['CODEX_THREAD_ID', 'CODEX_SESSION_ID'], // codex-rs/protocol/src/shell_environment.rs on main — read from the source, not seen in a real agent shell
    label: 'Codex',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    commands: 'skills',
    runner: 'codex exec --json',
    output: 'codex-jsonl',
    permissions: CODEX_PERMISSIONS,
    permissionFlags: ['--sandbox', '-s'],
    resume: CODEX_RESUME,
    modelArgs: MODEL_SHORT, // codex exec -m <id>
    headless: true,
    docsUrl: 'https://developers.openai.com/codex/cli/reference',
    detect: { bin: 'codex', dirs: ['.codex'] },
  },
  {
    id: 'cursor',
    ask: ASK.cursor,
    shellEnv: ['CURSOR_AGENT'], // a forum thread says it was removed in 2025.08.27 and would come back — unconfirmed
    label: 'Cursor',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    commands: 'skills',
    runner: 'cursor-agent -p',
    modelArgs: MODEL_FLAG, // cursor-agent --model <id> (https://cursor.com/docs/cli/reference/parameters)
    headless: true,
    docsUrl: 'https://cursor.com/docs/cli/overview',
    detect: { bin: 'cursor-agent', dirs: ['.cursor'] },
  },
  {
    id: 'gemini',
    ask: ASK.gemini,
    shellEnv: ['GEMINI_CLI'], // docs/tools/shell.md: "it sets the GEMINI_CLI=1 environment variable in the subprocess"
    label: 'Gemini CLI',
    entries: [{ path: 'GEMINI.md', content: GEMINI_MD }],
    commands: 'gemini',
    runner: 'gemini -p',
    modelArgs: MODEL_SHORT, // gemini -m <id>
    modelPromptFlag: '-p',
    headless: true,
    docsUrl: 'https://github.com/google-gemini/gemini-cli',
    detect: { bin: 'gemini', dirs: ['.gemini'] },
  },
  {
    id: 'opencode',
    ask: ASK.opencode,
    shellEnv: ['OPENCODE'], // packages/opencode/src/index.ts: OPENCODE=1
    label: 'OpenCode',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    commands: 'opencode',
    runner: 'opencode run --quiet',
    modelArgs: MODEL_FLAG, // opencode run --model <provider/model>
    headless: true,
    docsUrl: 'https://opencode.ai/docs/cli/',
    detect: { bin: 'opencode', dirs: ['.opencode'] },
  },
  {
    id: 'kiro',
    label: 'Kiro CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    runner: 'kiro-cli chat --no-interactive --trust-all-tools',
    headless: true,
    docsUrl: 'https://kiro.dev/docs/cli/headless/',
    detect: { bin: 'kiro-cli', dirs: ['.kiro'] },
  },
  {
    id: 'antigravity',
    label: 'Antigravity',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    commands: 'skills',
    runner: 'agy -p',
    headless: true,
    docsUrl: 'https://antigravity.google/docs/cli/headless/',
    detect: { bin: 'agy', dirs: [] },
  },
  {
    id: 'kimi',
    ask: ASK.kimi, // no environment variable of its own found for its shell tool: it is not recognised by `spectoflow ask`
    label: 'Kimi CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    runner: null, // no confirmed non-interactive one-shot mode — see the note above REGISTRY
    headless: false,
    docsUrl: 'https://github.com/MoonshotAI/kimi-cli',
    detect: { bin: 'kimi', dirs: [] },
  },
  {
    id: 'copilot',
    ask: ASK.copilot,
    shellEnv: ['COPILOT_AGENT_SESSION_ID', 'COPILOT_CLI'], // github/copilot-cli changelog (v1.0.29)
    label: 'GitHub Copilot CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }], // also reads CLAUDE.md/GEMINI.md and its own .github/copilot-instructions.md natively
    commands: 'skills',
    runner: 'copilot -s --allow-all-tools -p',
    modelArgs: MODEL_FLAG, // copilot --model <id>
    modelPromptFlag: '-p',
    headless: true,
    docsUrl: 'https://docs.github.com/copilot/concepts/agents/about-copilot-cli',
    // No detect.dirs on purpose: `.github/` is common on any project with GitHub Actions, whether or
    // not Copilot CLI is set up — using it as a signal would falsely mark Copilot "installed" on
    // countless unrelated projects. PATH detection (the bin) only.
    detect: { bin: 'copilot', dirs: [] },
  },
  {
    id: 'droid',
    label: 'Factory Droid CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    runner: 'droid exec',
    headless: true,
    docsUrl: 'https://docs.factory.ai/droid-exec/overview',
    detect: { bin: 'droid', dirs: ['.factory'] },
  },
  {
    id: 'auggie',
    label: 'Auggie CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }],
    runner: 'auggie --quiet --print',
    headless: true,
    docsUrl: 'https://docs.augmentcode.com/cli/overview',
    detect: { bin: 'auggie', dirs: ['.augment'] },
  },
  {
    id: 'goose',
    shellEnv: ['AGENT_SESSION_ID'], // crates/goose/src/agents/platform_extensions/developer/shell.rs on main
    label: 'Goose CLI',
    entries: [{ path: 'AGENTS.md', content: ROOT_AGENTS_MD }], // memory-file convention not confirmed AGENTS.md-native — harmless default
    runner: 'goose run -t',
    headless: true,
    docsUrl: 'https://block.github.io/goose/',
    detect: { bin: 'goose', dirs: ['.goose'] },
  },
];

const byId = (id) => REGISTRY.find((a) => a.id === id);

// Root memory files an agent loads natively. A project often already has one (AGENTS.md is shared
// by most tools and usually team-maintained), so we never replace it: we append a delimited pointer
// section instead, otherwise the agent reading it would never be told spectoflow exists.
const MEMORY_FILES = ['AGENTS.md', 'GEMINI.md', 'CLAUDE.md'];
const POINTER_START = '<!-- spectoflow:start -->';
const POINTER_END = '<!-- spectoflow:end -->';
const POINTER_BLOCK = `${POINTER_START}\n${ROOT_AGENTS_MD.replace(/^# .*\n/, '## spectoflow\n').trimEnd()}\n${POINTER_END}\n`;

// The brain was `.spectoflow/AGENTS.md` before 0.28 — renamed so it can't be mistaken for the
// project-root AGENTS.md. Pointers written back then are rewritten in place, never duplicated.
const BRAIN = '.spectoflow/SPECTOFLOW.md';
const LEGACY_BRAIN = '.spectoflow/AGENTS.md';
const ENTRY_FILES = [...MEMORY_FILES, '.claude/commands/spectoflow.md'];
const commandsLib = require('./commands');

// Bring one existing entry file up to date: rewrite a legacy pointer, then (memory files only)
// append the pointer section if it still has none. Returns what it did (or would do, on dryRun).
function linkEntry(fp, rel, dryRun) {
  const before = fs.readFileSync(fp, 'utf8');
  let text = before.split(LEGACY_BRAIN).join(BRAIN);
  const repointed = text !== before;
  const appended = MEMORY_FILES.includes(rel) && !text.includes(BRAIN);
  if (appended) text = text.replace(/\s*$/, '') + '\n\n' + POINTER_BLOCK;
  // A pointer section we appended earlier is ours: bring it to the current text (it lists the five commands).
  let refreshed = false;
  const a = text.indexOf(POINTER_START), b = text.indexOf(POINTER_END);
  if (!appended && MEMORY_FILES.includes(rel) && a >= 0 && b > a) {
    const next = text.slice(0, a) + POINTER_BLOCK.trimEnd() + text.slice(b + POINTER_END.length);
    if (next !== text) { text = next; refreshed = true; }
  }
  if ((repointed || appended || refreshed) && !dryRun) fs.writeFileSync(fp, text);
  return { repointed, appended, refreshed };
}

// Write the native entry-file shims for each selected agent. Shared files (AGENTS.md across
// codex/cursor) are handled once. An entry file that already exists is linked instead (linkEntry).
function generate(projectRoot, agents) {
  const list = (agents && agents.length ? agents : ['claude', 'codex']).map(byId).filter(Boolean);
  const written = [], appended = [], repointed = [], seen = new Set();
  for (const a of list) {
    for (const e of a.entries) {
      if (seen.has(e.path)) continue;
      seen.add(e.path);
      const fp = path.join(projectRoot, e.path);
      if (!fs.existsSync(fp)) {
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, e.content);
        written.push(e.path);
        continue;
      }
      const r = linkEntry(fp, e.path, false);
      if (r.appended) appended.push(e.path);
      if (r.repointed) repointed.push(e.path);
    }
  }
  const cmds = syncCommands(projectRoot, list.map((a) => a.id));
  return { written, appended, repointed, commands: cmds };
}

// Write / refresh the five commands for the given agents (idempotent, shared files once). An absent file is
// created; an existing one is rewritten only if it carries our marker (so a hand-edited command is never
// touched) and differs. The old `.claude/commands/spectoflow.md` becomes an alias of /sf — only where it already
// exists, and only while it is still the text we wrote. With `dryRun`, reports without writing.
function syncCommands(projectRoot, agentIds, dryRun = false) {
  const out = { created: [], refreshed: [], alias: false };
  const formats = new Set((agentIds || []).map((id) => (byId(id) || {}).commands).filter(Boolean));
  const seen = new Set();
  const put = (file) => {
    if (seen.has(file.path)) return;
    seen.add(file.path);
    const fp = path.join(projectRoot, file.path);
    if (!fs.existsSync(fp)) {
      if (!dryRun) { fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, file.content); }
      out.created.push(file.path);
      return;
    }
    const cur = fs.readFileSync(fp, 'utf8');
    if (cur !== file.content && commandsLib.isGenerated(cur)) {
      if (!dryRun) fs.writeFileSync(fp, file.content);
      out.refreshed.push(file.path);
    }
  };
  for (const fmt of formats) commandsLib.filesFor(fmt).forEach(put);
  const legacy = path.join(projectRoot, '.claude', 'commands', 'spectoflow.md');
  if (fs.existsSync(legacy)) {
    const cur = fs.readFileSync(legacy, 'utf8').split(LEGACY_BRAIN).join(BRAIN);
    const alias = commandsLib.FORMATS.claude.render(commandsLib.aliasCommand());
    if (cur !== alias && (cur === LEGACY_SLASH_CMD || commandsLib.isGenerated(cur))) {
      if (!dryRun) fs.writeFileSync(legacy, alias);
      out.alias = true;
    }
  }
  return out;
}

// For `update`: link every entry file that exists — never creates one for an agent the project may
// not use.
function ensurePointers(projectRoot, dryRun = false) {
  const out = { appended: [], repointed: [], refreshed: [] };
  for (const rel of ENTRY_FILES) {
    const fp = path.join(projectRoot, rel);
    if (!fs.existsSync(fp)) continue;
    const r = linkEntry(fp, rel, dryRun);
    if (r.appended) out.appended.push(rel);
    if (r.repointed) out.repointed.push(rel);
    if (r.refreshed) out.refreshed.push(rel);
  }
  return out;
}

// Default runner commands of earlier versions: a project that still has one never customized it, so it is
// treated as the default (trusted without asking) and run as the current default.
const LEGACY_RUNNERS = {
  claude: ['claude -p --permission-mode acceptEdits'],
  codex: ['codex exec'],
};
function currentRunner(which, cmd) {
  const a = byId(which);
  if (a && a.runner && cmd && (LEGACY_RUNNERS[which] || []).includes(cmd)) return a.runner;
  return cmd;
}

// { id: runner } defaults for the given agents — used to seed config.runners at init.
function defaultRunners(agents) {
  const out = {};
  for (const id of agents) {
    const a = byId(id);
    if (a && a.runner) out[id] = a.runner; // headless:false agents (e.g. kimi) have no runner to seed
  }
  return out;
}

// The dashboard's flat view of REGISTRY (id/label/bin/dirs/runner/headless/docsUrl) — one roster for
// the CLI and the dashboard, now that the dashboard ships in this package (D64).
function knownAgents() {
  return REGISTRY.map((a) => ({ id: a.id, label: a.label, bin: a.detect.bin, dirs: a.detect.dirs || [], runner: a.runner, output: a.output || 'text', headless: a.headless, docsUrl: a.docsUrl, model: typeof a.modelArgs === 'function' }));
}

const PERMISSION_PROFILES = ['read', 'build', 'deliver', 'yolo'];
// The extra arguments that run `agentId`'s registry command under `profile` → { args, replaces } or null when the
// agent has no permission mapping (its command then runs as registered). `ctx` = { read, build, deliver }: the
// command prefixes each profile may run (lib/permissions.js).
function permissionArgs(agentId, profile, ctx) {
  const a = byId(agentId);
  const m = a && a.permissions && a.permissions[profile];
  if (!m) return null;
  const args = typeof m === 'function' ? m({ read: [], build: [], deliver: [], ...(ctx || {}) }) : m.slice();
  return { args, replaces: a.permissionFlags || [] };
}

// The arguments that continue `agentId`'s session `sessionId`, or null (no resume for this agent, or an id that is not a
// plain token — it would end up on a command line).
function resumeArgs(agentId, sessionId) {
  const a = byId(agentId);
  if (!a || typeof a.resume !== 'function' || !require('./agent-output').isSessionId(sessionId)) return null;
  return a.resume(sessionId);
}
// The agent's own selectable-question tool (D93) → { tool, how } or null — what `spectoflow ask` tells THAT agent to ask with. Registry
// entries carry `ask: { tool, how }` only where the agent's own docs name a tool (cited at the entry).
const askHint = (agentId) => { const a = byId(agentId); return a && a.ask ? a.ask : null; };
// Model selection (D97a): does `agentId`'s registry command take a model flag, and the arguments for one id → string[] | null. The id must be a
// plain token that cannot be read as an option (lib/models.js validates it first; this refuses a leading dash again, it ends up on a command line).
const supportsModel = (agentId) => { const a = byId(agentId); return !!(a && typeof a.modelArgs === 'function'); };
function modelArgs(agentId, id) {
  const a = byId(agentId);
  if (!a || typeof a.modelArgs !== 'function' || typeof id !== 'string' || !id || id[0] === '-') return null;
  return a.modelArgs(id);
}
// The command parts with the model arguments in the right place: before the prompt flag the string ends on (gemini, copilot), else at the end.
function applyModel(parts, agentId, id) {
  const extra = modelArgs(agentId, id);
  if (!extra) return parts;
  const a = byId(agentId);
  const at = a.modelPromptFlag && parts[parts.length - 1] === a.modelPromptFlag ? parts.length - 1 : parts.length;
  return [...parts.slice(0, at), ...extra, ...parts.slice(at)];
}
// Extra arguments that make a run's output stream (typed answer) for a dashboard chat run, from the registry only; [] when the agent has none.
function streamArgs(agentId) { const a = byId(agentId); return a && Array.isArray(a.streamArgs) ? a.streamArgs.slice() : []; }
const canResume = (agentId) => { const a = byId(agentId); return !!(a && typeof a.resume === 'function'); };

module.exports = { supportsModel, modelArgs, applyModel, streamArgs, askHint, generate, ensurePointers, resumeArgs, canResume, syncCommands, LEGACY_SLASH_CMD, defaultRunners, REGISTRY, knownAgents, currentRunner, LEGACY_RUNNERS, BRAIN, LEGACY_BRAIN, PERMISSION_PROFILES, permissionArgs };
