'use strict';
// A stub agent that speaks Claude Code's `--output-format stream-json`: an init event, one assistant message
// with a sentinel line and a plain line, a stray non-JSON line, and a final result event with usage.
const sid = 'sess-123';
const out = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: sid });
out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { content: [
  { type: 'text', text: '::spectoflow role=developer kind=status msg=finished T-001\nall good from the stream' },
  { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
] } });
out('a stray plain line');
out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: sid, duration_ms: 1234, num_turns: 2, total_cost_usd: 0.05,
  usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 400 } });
