'use strict';
/*
 * Who is doing the work (D94). A person watching the dashboard wants to know WHICH agent and WHICH model is on their project — Claude Code with
 * Sonnet, Codex with GPT — not only that "something runs". spectoflow cannot see inside an agent, so the agent says it, once:
 *
 *   spectoflow next … --by claude-code --model claude-sonnet-5-5
 *
 * `--by` / `--model` are stored on the run (`state.by`, and on each step when it starts: `node.by`) and shown in the run bar, the step drawer and
 * the task drawer. Missing: what the environment says (Claude Code sets CLAUDECODE; a model only when a variable names it), else nothing is
 * shown — never a guess. The text is bounded and plain: it is data from the agent, rendered as text.
 */
const LABELS = {
  'claude-code': 'Claude Code', claude: 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', gemini: 'Gemini CLI', cursor: 'Cursor', opencode: 'OpenCode',
  copilot: 'GitHub Copilot', 'github-copilot': 'GitHub Copilot', kiro: 'Kiro', goose: 'Goose', droid: 'Factory Droid', auggie: 'Auggie', antigravity: 'Antigravity', kimi: 'Kimi',
};
const slug = (s) => String(s || '').toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/[^a-z0-9.-]/g, '').replace(/^-+|-+$/g, '').slice(0, 40);
const cleanModel = (s) => String(s || '').replace(/[^\w.:/\-+()[\] ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);

// What the environment of this process says about the agent it runs under.
function detect(env = process.env) {
  let agent = null;
  if (env.CLAUDECODE === '1' || env.CLAUDE_CODE_ENTRYPOINT) agent = 'claude-code';
  else if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED) agent = 'codex';
  else if (env.GEMINI_CLI) agent = 'gemini-cli';
  else if (env.OPENCODE) agent = 'opencode';
  const model = cleanModel(env.SPECTOFLOW_MODEL || env.ANTHROPIC_MODEL || env.CODEX_MODEL || '');
  return { agent, model: model || null };
}

// `--by` / `--model` (and the environment for what they leave out) → { agent, label, model } | null (nothing known: nothing shown).
function normalize({ by, model } = {}, env = process.env) {
  const d = detect(env);
  const agent = slug(by) || d.agent;
  const m = cleanModel(model) || (slug(by) && slug(by) !== d.agent ? '' : d.model) || '';
  if (!agent && !m) return null;
  return { agent: agent || null, label: agent ? (LABELS[agent] || String(by || agent).trim().slice(0, 40)) : null, model: m || null };
}

// The same, from parsed CLI flags (lib/flow/cli.js parseArgs object).
const fromFlags = (a, env) => normalize({ by: a.one('by'), model: a.one('model') }, env);

// The agent the active run was told about, for a command that has no `--by` of its own (`spectoflow task …` logs it).
function ofRun(root) {
  try {
    const runs = require('./runs');
    const rec = runs.latest(root, { driver: 'agent', statuses: ['running', 'awaiting_approval', 'awaiting_answer', 'paused', 'interrupted', 'blocked'] });
    const s = rec && runs.load(root, rec.id);
    return (s && s.by) || null;
  } catch { return null; }
}

module.exports = { LABELS, slug, cleanModel, detect, normalize, fromFlags, ofRun };
