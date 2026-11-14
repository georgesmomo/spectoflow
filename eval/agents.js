'use strict';
/*
 * How the eval harness drives each agent CLI, headless. Two kinds of calls:
 *   - a TURN of the agent under test (cwd = the scenario project; first turn, or a resumed session), and
 *   - the SIMULATED USER (a fresh one-shot process in an empty directory, tools off where the CLI allows it).
 * The prompt always goes through stdin (never argv): some flags are variadic (`claude --tools <tools...>`) and
 * would swallow a trailing prompt, and stdin has no length limit.
 *
 * Claude Code flags and the stream-json shape were verified against Claude Code 2.1.x (including `--resume` with
 * a stdin prompt, which keeps the session id). The Codex commands follow `codex exec --help` /
 * `codex exec resume --help` (0.166) but could not be run to the end here: the account used had no model Codex
 * accepts. `mock` is a deterministic stub (eval/mock-agent.js) so the harness itself is testable for free.
 */
const path = require('path');

const MOCK = path.join(__dirname, 'mock-agent.js');

// opts: { sessionId, permissionMode, userSettings, extra, budgetUsd }
//   extra     the registry's permission arguments for the run's profile (lib/permissions.js shape: they end with
//             `--permission-mode <mode>`, so a variadic `--allowedTools` can never swallow what follows); they replace
//             the plain `--permission-mode` below
//   budgetUsd what is left of the scenario's budget — Claude Code stops the turn itself at that amount (`--max-budget-usd`)
const AGENTS = {
  claude: {
    output: 'claude-stream-json',
    bin: 'claude',
    turn({ sessionId, permissionMode, userSettings, extra, budgetUsd }) {
      return ['-p', '--output-format', 'stream-json', '--verbose',
        // Only the project's own settings: the result must not depend on the evaluator's plugins and MCP servers.
        ...(userSettings ? [] : ['--setting-sources', 'project,local']),
        ...(budgetUsd > 0 ? ['--max-budget-usd', String(Math.round(budgetUsd * 10000) / 10000)] : []),
        ...(extra && extra.length ? extra : ['--permission-mode', permissionMode || 'acceptEdits']),
        ...(sessionId ? ['--resume', sessionId] : [])];
    },
    sim: () => ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence'],
    resumable: true,
  },
  codex: {
    output: 'codex-jsonl',
    bin: 'codex',
    turn({ sessionId, extra }) {
      // `extra` (--sandbox …, -c approval_policy) goes before the `resume` subcommand: `exec resume` has no --sandbox of its own.
      const common = ['--json', '--skip-git-repo-check', ...(extra && extra.length ? extra : ['-c', 'sandbox_mode="workspace-write"'])];
      return sessionId ? ['exec', ...common, 'resume', sessionId, '-'] : ['exec', ...common, '-'];
    },
    sim: ({ cwd }) => ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-c', 'sandbox_mode="read-only"', '-C', cwd, '-'],
    resumable: true,
  },
  mock: {
    output: 'claude-stream-json',
    bin: process.execPath,
    prefix: [MOCK],
    turn({ sessionId }) { return ['-p', ...(sessionId ? ['--resume', sessionId] : [])]; },
    sim: () => ['--sim'],
    resumable: true,
  },
};

module.exports = { AGENTS };
