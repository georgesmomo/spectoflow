'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createParser, parseAll, createCollector, isOutputKind } = require('../lib/agent-output');

const J = (o) => JSON.stringify(o);
const feed = (kind, lines) => { const p = createParser(kind, { now: () => 1000 }); const out = []; for (const l of lines) out.push(...p.line(l)); return { out, p }; };

const CLAUDE_RESULT = { type: 'result', subtype: 'success', is_error: false, result: 'pong', session_id: 'S1', duration_ms: 4794, num_turns: 3, total_cost_usd: 0.2211,
  usage: { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 11382, cache_creation_input_tokens: 27350 } };

test('claude stream-json: assistant text lines come out, system/rate-limit/result do not, usage is read from result', () => {
  const { out, p } = feed('claude-stream-json', [
    J({ type: 'system', subtype: 'init', session_id: 'S1' }),
    J({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'line one\n::spectoflow role=qa kind=status msg=ok\n' }, { type: 'tool_use', name: 'Bash' }] } }),
    J({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ignored' }] } }),
    J({ type: 'rate_limit_event', rate_limit_info: {} }),
    J(CLAUDE_RESULT),
  ]);
  assert.deepStrictEqual(out, ['line one', '::spectoflow role=qa kind=status msg=ok']);
  assert.deepStrictEqual(p.usage(), { inputTokens: 2, outputTokens: 4, cacheReadTokens: 11382, cacheCreationTokens: 27350, costUsd: 0.2211, durationMs: 4794, numTurns: 3, sessionId: 'S1', model: null });
  assert.strictEqual(p.sessionId(), 'S1');
});

test("claude stream-json: a sub-agent's assistant text is not the run's voice", () => {
  const { out } = feed('claude-stream-json', [J({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'text', text: 'inner' }] } })]);
  assert.deepStrictEqual(out, []);
});

test('claude stream-json: non-JSON and untyped JSON lines pass through as text', () => {
  const { out } = feed('claude-stream-json', ['plain line', '{not json', '{"foo":1}', '[1,2]']);
  assert.deepStrictEqual(out, ['plain line', '{not json', '{"foo":1}', '[1,2]']);
});

test('claude stream-json: a failure with no assistant text surfaces the result message; no result event means no usage', () => {
  const { out, p } = feed('claude-stream-json', [J({ type: 'result', subtype: 'error', is_error: true, result: 'Not logged in', session_id: 'S', usage: {} })]);
  assert.deepStrictEqual(out, ['Not logged in']);
  assert.strictEqual(p.usage().costUsd, null);
  assert.strictEqual(feed('claude-stream-json', ['hello']).p.usage(), null);
});

test('claude stream-json: result text is not repeated when the assistant already spoke', () => {
  const { out } = feed('claude-stream-json', [J({ type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } }), J(CLAUDE_RESULT)]);
  assert.deepStrictEqual(out, ['pong']);
});

test('codex jsonl: agent messages are text, turn usage is summed (cached input split out), thread id is the session', () => {
  const { out, p } = feed('codex-jsonl', [
    J({ type: 'thread.started', thread_id: 'T1' }),
    J({ type: 'turn.started' }),
    J({ type: 'item.completed', item: { id: 'i0', type: 'reasoning', text: 'thinking' } }),
    J({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'hello\nworld' } }),
    J({ type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'ls' } }),
    J({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7, reasoning_output_tokens: 3 } }),
    J({ type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5 } }),
  ]);
  assert.deepStrictEqual(out, ['hello', 'world']);
  assert.deepStrictEqual(p.usage(), { inputTokens: 110, outputTokens: 12, cacheReadTokens: 40, cacheCreationTokens: 0, costUsd: null, durationMs: 0, numTurns: 2, sessionId: 'T1', model: null });
});

test('codex jsonl: a failed turn is reported once (error + turn.failed carry the same message), warnings stay quiet', () => {
  const { out, p } = feed('codex-jsonl', [
    J({ type: 'thread.started', thread_id: 'T' }),
    J({ type: 'item.completed', item: { id: 'i0', type: 'error', message: 'Model metadata for `x` not found.' } }),
    J({ type: 'error', message: 'model not supported' }),
    J({ type: 'turn.failed', error: { message: 'model not supported' } }),
  ]);
  assert.deepStrictEqual(out, ['error: model not supported']);
  assert.strictEqual(p.usage(), null);
});

test('text kind: every line is text, never usage', () => {
  const { out, p } = feed('text', [J(CLAUDE_RESULT), 'x']);
  assert.strictEqual(out.length, 2);
  assert.strictEqual(p.usage(), null);
  assert.ok(isOutputKind('codex-jsonl') && !isOutputKind('nope'));
  assert.strictEqual(createParser('whatever').line('a')[0], 'a'); // unknown kind falls back to text
});

test('parseAll and the collector decode a whole captured output', () => {
  const raw = [J({ type: 'assistant', message: { content: [{ type: 'text', text: 'a\nb' }] } }), '', J(CLAUDE_RESULT)].join('\n');
  const r = parseAll('claude-stream-json', raw);
  assert.strictEqual(r.text, 'a\nb');
  assert.strictEqual(r.usage.outputTokens, 4);
  const c = createCollector('claude-stream-json');
  c.stdout(raw.slice(0, 20)); c.stdout(raw.slice(20)); c.stderr('warn: x\n');
  assert.strictEqual(c.result().text, 'a\nb\nwarn: x');
  const t = createCollector('text'); t.stdout('one\n'); t.stderr('two\n');
  assert.strictEqual(t.result().text, 'one\ntwo\n');
});
