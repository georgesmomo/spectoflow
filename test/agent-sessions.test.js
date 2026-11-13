'use strict';
// Phase 5: the session of an agent run (captured from its output, never trusted blindly), the model, and the cost of a
// resumed run. The fixtures are REAL Claude Code 2.1.322 runs (tool and skill lists trimmed): a first run, and the same
// session resumed with `claude -p --resume <id>`.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createParser } = require('../lib/agent-output');

const J = (o) => JSON.stringify(o);
const feed = (kind, lines, opts) => { const p = createParser(kind, { now: () => 1000, ...opts }); const out = []; for (const l of lines) out.push(...p.line(l)); return { out, p }; };
const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8').split('\n').filter(Boolean);

test('real claude stream-json (2.1.322): the session id and the model come from the init event, the usage from result', () => {
  const { out, p } = feed('claude-stream-json', fixture('claude-real-first.jsonl'));
  assert.deepStrictEqual(out, ['Bonjour']);
  assert.strictEqual(p.sessionId(), 'fe44b622-23da-480c-9a1b-6ea8c08ccb67');
  assert.strictEqual(p.model(), 'claude-haiku-5-5');
  const u = p.usage();
  assert.strictEqual(u.sessionId, 'fe44b622-23da-480c-9a1b-6ea8c08ccb67');
  assert.strictEqual(u.model, 'claude-haiku-5-5');
  assert.strictEqual(u.outputTokens, 7);
  assert.strictEqual(u.cacheCreationTokens, 26777);
  assert.strictEqual(u.costUsd, 0.00549943);
  assert.strictEqual(p.sessionCost(), 0.00549943);
});

test('a resumed claude run keeps the same session id, and its own cost is the session total minus what was already billed', () => {
  const lines = fixture('claude-real-resumed.jsonl');
  const fresh = feed('claude-stream-json', lines).p;
  assert.strictEqual(fresh.sessionId(), 'fe44b622-23da-480c-9a1b-6ea8c08ccb67', '--resume keeps the session id');
  assert.strictEqual(fresh.usage().costUsd, 0.011959250000000001, 'with no prior, the reported total is the cost');
  const p = feed('claude-stream-json', lines, { priorCostUsd: 0.00549943 }).p;
  assert.ok(Math.abs(p.usage().costUsd - 0.00645982) < 1e-9, `delta ${p.usage().costUsd}`);
  assert.strictEqual(p.sessionCost(), 0.011959250000000001, 'the cumulative total is kept for the next resume');
  assert.strictEqual(p.usage().outputTokens, 124, "tokens are the invocation's own");
  // A total below the prior (a version that reports per invocation) is taken as it is, never negative.
  const q = feed('claude-stream-json', lines, { priorCostUsd: 5 }).p;
  assert.strictEqual(q.usage().costUsd, 0.011959250000000001);
});

test('codex: the thread id of thread.started is the session (real output of codex 0.166, a failing turn included)', () => {
  const { p } = feed('codex-jsonl', [
    J({ type: 'thread.started', thread_id: '01a1d231-eac8-7182-a1d6-1f570297b80c' }),
    J({ type: 'turn.started' }),
    J({ type: 'turn.failed', error: { message: 'The model is not supported' } }),
  ]);
  assert.strictEqual(p.sessionId(), '01a1d231-eac8-7182-a1d6-1f570297b80c');
  assert.strictEqual(p.model(), null);
});

test('a session id that could be read as an option, or is not a plain token, is never kept; neither is a odd model name', () => {
  for (const bad of ['--dangerously-skip-permissions', '-x', 'a b', 'a;b', '', 'x'.repeat(200)]) {
    const { p } = feed('claude-stream-json', [J({ type: 'system', subtype: 'init', session_id: bad, model: 'm' })]);
    assert.strictEqual(p.sessionId(), null, JSON.stringify(bad));
    assert.strictEqual(feed('codex-jsonl', [J({ type: 'thread.started', thread_id: bad })]).p.sessionId(), null);
  }
  const { p } = feed('claude-stream-json', [J({ type: 'system', subtype: 'init', session_id: 'ok-1', model: '--odd model' })]);
  assert.strictEqual(p.model(), null);
});
