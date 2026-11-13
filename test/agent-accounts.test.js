'use strict';
// lib/agent-accounts.js: the catalog the team server and the local hub share (D85).
const { test } = require('node:test');
const assert = require('node:assert');
const adapters = require('../lib/adapters');
const acc = require('../lib/agent-accounts');

test('the catalog follows the agent registry: same agents, same labels, same documentation links', () => {
  assert.deepStrictEqual(acc.AGENTS.map((a) => a.id), adapters.knownAgents().map((a) => a.id), 'order and ids');
  for (const a of adapters.knownAgents()) {
    const mine = acc.agentById(a.id);
    assert.strictEqual(mine.label, a.label, a.id);
    assert.strictEqual(mine.docsUrl, a.docsUrl, a.id);
  }
});

test('the API-key variables are the documented ones, and only for agents where that was verified', () => {
  assert.deepStrictEqual(Object.fromEntries(acc.AGENTS.filter((a) => a.apiKeyEnv).map((a) => [a.id, a.apiKeyEnv])), {
    claude: 'ANTHROPIC_API_KEY', codex: 'CODEX_API_KEY', cursor: 'CURSOR_API_KEY', gemini: 'GEMINI_API_KEY',
  });
  assert.deepStrictEqual(acc.envFor('claude', 'sk-ant-xxxxxxxxxxxxxxxx'), { ANTHROPIC_API_KEY: 'sk-ant-xxxxxxxxxxxxxxxx' });
  assert.deepStrictEqual(acc.envFor('codex', 'key-xxxxxxxxxxxxxxxxxxxx'), { CODEX_API_KEY: 'key-xxxxxxxxxxxxxxxxxxxx' });
  assert.strictEqual(acc.envFor('goose', 'key-xxxxxxxxxxxxxxxxxxxx'), null, 'no verified variable: nothing is injected');
  assert.strictEqual(acc.envFor('claude', ''), null);
  assert.strictEqual(acc.envFor('claude', undefined), null);
});

test('API keys: a plausible printable token, nothing else; the hint shows four characters', () => {
  assert.strictEqual(acc.validateApiKey('sk-ant-api03-abcdefghijklmnop'), null);
  for (const bad of [undefined, null, 12345, '', 'short', 'x'.repeat(513), 'two words in here 1234567', 'tab\there-0123456789abc', 'new\nline-0123456789abcd', 'accentué-0123456789abcd']) assert.ok(acc.validateApiKey(bad), JSON.stringify(bad));
  assert.strictEqual(acc.keyHint('sk-ant-api03-abcdWXYZ'), '…WXYZ');
  assert.match(acc.fingerprint('k'.repeat(20)), /^[0-9a-f]{12}$/);
  assert.notStrictEqual(acc.fingerprint('a'.repeat(20)), acc.fingerprint('b'.repeat(20)));
});

test('a reference that travels to the machine is normalised, and the part that may be written down has no secret', () => {
  const ok = { id: 'abc_DEF-1', kind: 'api_key', agent: 'claude', secret: 'sk-ant-api03-abcdefghijklmnop', extra: 'dropped' };
  assert.deepStrictEqual(acc.normalizeRef(ok), { id: 'abc_DEF-1', kind: 'api_key', agent: 'claude', secret: 'sk-ant-api03-abcdefghijklmnop' });
  assert.deepStrictEqual(acc.publicRef(acc.normalizeRef(ok)), { id: 'abc_DEF-1', kind: 'api_key', agent: 'claude' });
  assert.strictEqual(acc.publicRef(null), null);
  assert.ok(!JSON.stringify(acc.publicRef(ok)).includes('sk-ant'));
  assert.deepStrictEqual(acc.normalizeRef({ id: 's1', kind: 'subscription', agent: 'codex' }), { id: 's1', kind: 'subscription', agent: 'codex' });
});

test('the vendor reminder: Claude and Codex have their own text and official link, every other agent a generic one with its docs', () => {
  const claude = acc.vendorNote('claude');
  assert.match(claude.text, /does not allow routing requests through a Free, Pro, Max or Ultra plan/);
  assert.match(claude.text, /never sees yours/);
  assert.strictEqual(claude.url, 'https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use');
  assert.match(acc.vendorNote('codex').text, /recommends an API key/);
  assert.match(acc.vendorNote('codex').url, /^https:\/\/developers\.openai\.com\/codex\/auth/);
  const goose = acc.vendorNote('goose');
  assert.match(goose.text, /never collects a subscription token/);
  assert.strictEqual(goose.url, acc.agentById('goose').docsUrl);
  assert.ok(acc.AGENTS.every((a) => /^https:\/\//.test(acc.vendorNote(a.id).url)), 'every agent has an https link');
  // The reminders must not claim spectoflow touches the token.
  for (const a of acc.AGENTS) assert.ok(!/we (store|keep|collect|relay) your/i.test(acc.vendorNote(a.id).text), a.id);
});
