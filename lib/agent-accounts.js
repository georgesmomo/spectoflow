'use strict';
/*
 * Agent accounts (D85) — what the team server and the local hub both need to know about "which credentials does an
 * agent run use". Zero dependency, shared: the server requires it (Docker image copies this one file), the hub too.
 *
 * Two kinds of account, for every agent:
 *   api_key       — an API key the member entered; the SERVER stores it encrypted (server/src/vault.js) and sends it, in
 *                   the clear, only to the machine that runs the agent, which puts it in that one child process's
 *                   environment (lib/dashboard/runner.js childEnv) — never on disk, never in a log.
 *   subscription  — the member signed in to the agent's official CLI THEMSELVES, on the machine that runs it. The server
 *                   only records that this login exists, on which machine, and who may use it. spectoflow never collects,
 *                   stores or relays a subscription token (Anthropic's terms forbid it, see lib/agent-accounts.js VENDOR).
 *
 * The environment variable names below were checked against each vendor's own documentation (D85), never guessed. An agent
 * with no verified variable cannot take an API-key account (a subscription login can still be declared for it).
 */
const crypto = require('crypto');

// One row per agent of the registry (lib/adapters.js — a test keeps ids, labels and docs links in step).
const AGENTS = [
  { id: 'claude', label: 'Claude Code', apiKeyEnv: 'ANTHROPIC_API_KEY', docsUrl: 'https://code.claude.com/docs/en/cli-reference' },
  { id: 'codex', label: 'Codex', apiKeyEnv: 'CODEX_API_KEY', docsUrl: 'https://developers.openai.com/codex/cli/reference' },
  { id: 'cursor', label: 'Cursor', apiKeyEnv: 'CURSOR_API_KEY', docsUrl: 'https://cursor.com/docs/cli/overview' },
  { id: 'gemini', label: 'Gemini CLI', apiKeyEnv: 'GEMINI_API_KEY', docsUrl: 'https://github.com/google-gemini/gemini-cli' },
  { id: 'opencode', label: 'OpenCode', apiKeyEnv: null, docsUrl: 'https://opencode.ai/docs/cli/' },
  { id: 'kiro', label: 'Kiro CLI', apiKeyEnv: null, docsUrl: 'https://kiro.dev/docs/cli/headless/' },
  { id: 'antigravity', label: 'Antigravity', apiKeyEnv: null, docsUrl: 'https://antigravity.google/docs/cli/headless/' },
  { id: 'kimi', label: 'Kimi CLI', apiKeyEnv: null, docsUrl: 'https://github.com/MoonshotAI/kimi-cli' },
  { id: 'copilot', label: 'GitHub Copilot CLI', apiKeyEnv: null, docsUrl: 'https://docs.github.com/copilot/concepts/agents/about-copilot-cli' },
  { id: 'droid', label: 'Factory Droid CLI', apiKeyEnv: null, docsUrl: 'https://docs.factory.ai/droid-exec/overview' },
  { id: 'auggie', label: 'Auggie CLI', apiKeyEnv: null, docsUrl: 'https://docs.augmentcode.com/cli/overview' },
  { id: 'goose', label: 'Goose CLI', apiKeyEnv: null, docsUrl: 'https://block.github.io/goose/' },
];
const KINDS = ['api_key', 'subscription'];

// The short reminder shown when a personal subscription login is declared or shared on a project, with the vendor's own
// page. Claude: the passage of Claude Code's "Legal and compliance" page on authentication; Codex: its authentication page.
const VENDOR = {
  claude: {
    text: 'Anthropic does not allow routing requests through a Free, Pro, Max or Ultra plan on behalf of other users, '
      + 'and a third-party app may not collect or relay a Claude sign-in token. spectoflow never sees yours: you sign in to the official '
      + 'CLI yourself, on the machine that runs the agent. Sharing this login lets other members’ runs use your plan: check that '
      + 'your plan’s terms allow it, or share an API key instead.',
    url: 'https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use',
  },
  codex: {
    text: 'ChatGPT sign-in is meant for the person who signed in; for shared or automated use OpenAI recommends an API key. '
      + 'spectoflow never collects your ChatGPT credentials: you sign in to the official CLI yourself, on the machine that runs the agent. '
      + 'Check OpenAI’s terms before letting other members’ runs use your plan.',
    url: 'https://developers.openai.com/codex/auth',
  },
};
const GENERIC_VENDOR = 'spectoflow never collects a subscription token: you sign in to the official CLI yourself, on the machine that runs the agent. '
  + 'Check the vendor’s terms before letting other members’ runs use your personal plan.';

const agentById = (id) => AGENTS.find((a) => a.id === id) || null;
const isAgent = (id) => typeof id === 'string' && !!agentById(id);
const apiKeyEnvFor = (agent) => { const a = agentById(agent); return (a && a.apiKeyEnv) || null; };
// What a member is told about a personal subscription login for `agent`: { text, url }.
function vendorNote(agent) {
  const a = agentById(agent);
  if (VENDOR[agent]) return { ...VENDOR[agent] };
  return { text: GENERIC_VENDOR, url: a ? a.docsUrl : null };
}

// An API key goes in an environment variable and a header: printable ASCII, no spaces, a sane length.
function validateApiKey(key) {
  if (typeof key !== 'string') return 'An API key is required.';
  if (key.length < 16 || key.length > 512) return 'That does not look like an API key (16 to 512 characters).';
  if (!/^[\x21-\x7e]+$/.test(key)) return 'An API key has no spaces or special characters.';
  return null;
}
// What may be shown of a key afterwards: its last four characters and a short fingerprint to tell two keys apart.
const keyHint = (key) => '…' + String(key).slice(-4);
const fingerprint = (key) => crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 12);

// The environment a run of `agent` gets for an API-key account: { VAR: key }, or null when the agent has none.
function envFor(agent, secret) {
  const name = apiKeyEnvFor(agent);
  return name && typeof secret === 'string' && secret ? { [name]: secret } : null;
}

// An account reference as it travels from the server to the machine (and into a run record). `account` is what arrived on
// the wire — untrusted until here. Returns { id, kind, agent, secret? } or null when it is not a well-formed reference.
function normalizeRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, kind, agent, secret } = raw;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) return null;
  if (!KINDS.includes(kind) || !isAgent(agent)) return null;
  if (kind === 'subscription') return secret === undefined ? { id, kind, agent } : null;
  if (!apiKeyEnvFor(agent) || validateApiKey(secret)) return null;
  return { id, kind, agent, secret };
}
// The part of a reference that may be written down (a run record, an audit line): never the secret.
const publicRef = (ref) => (ref ? { id: ref.id, kind: ref.kind, agent: ref.agent } : null);

// What a relay op frame adds ({ actor: {userId}, account }) → { actor?, account? }, validated. An account that is there but
// malformed throws (status 400): a run must never quietly fall back to another credential.
function fromOpFrame(meta) {
  const m = meta || {};
  const actor = m.actor && typeof m.actor.userId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.actor.userId) ? { userId: m.actor.userId } : undefined;
  let account;
  if (m.account !== undefined && m.account !== null) {
    account = normalizeRef(m.account);
    if (!account) { const e = new Error('The agent account sent with this operation is not valid.'); e.status = 400; throw e; }
  }
  return { actor, account };
}

module.exports = { AGENTS, KINDS, VENDOR, agentById, isAgent, apiKeyEnvFor, vendorNote, validateApiKey, keyHint, fingerprint, envFor, normalizeRef, publicRef, fromOpFrame };
