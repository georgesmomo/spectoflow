'use strict';
// Test fixture: a fake `claude` that streams like the real one with --include-partial-messages (Claude Code 2.1.322): thinking, a Read, a Bash
// with its output, then the answer typed in pieces — with a `::spectoflow` line inside the answer, which must never show as typed text.
// STF_STREAM_MS: the pause between events (default 5; the browser check uses 150 to watch it type). STF_ARGV_LOG: one JSON line per call.
// STF_STREAM_BIG: a number of kilobytes of text to type in one go (the bound on a run's streamed text).
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (process.env.STF_ARGV_LOG) fs.appendFileSync(process.env.STF_ARGV_LOG, JSON.stringify({ argv, cwd: process.cwd() }) + '\n');
const SID = 'stream-session-0001';
const gap = Number(process.env.STF_STREAM_MS || 5);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const se = (event, mid) => out({ type: 'stream_event', event, parent_tool_use_id: null, api_message_id: mid });
const MID1 = 'msg_01', MID2 = 'msg_02', MID3 = 'msg_03';
const steps = [];
const at = (fn) => steps.push(fn);

at(() => out({ type: 'system', subtype: 'init', session_id: SID, model: 'fake-stream-1', cwd: process.cwd() }));
// message 1: thinking, then a Read
at(() => se({ type: 'message_start', message: { id: MID1, role: 'assistant', content: [] } }, MID1));
at(() => se({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }, MID1));
at(() => se({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'I should look at the file first.' } }, MID1));
at(() => se({ type: 'content_block_stop', index: 0 }, MID1));
at(() => se({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_read', name: 'Read', input: {} } }, MID1));
at(() => se({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path": "' + process.cwd() + '/src/index.js"}' } }, MID1));
at(() => out({ type: 'assistant', session_id: SID, parent_tool_use_id: null, message: { id: MID1, content: [{ type: 'thinking', thinking: 'I should look at the file first.' }, { type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: process.cwd() + '/src/index.js' } }], usage: { input_tokens: 3, output_tokens: 20 } } }));
at(() => se({ type: 'content_block_stop', index: 1 }, MID1));
at(() => out({ type: 'user', session_id: SID, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_read', content: '1\tconsole.log("hi")\n' }] } }));
// message 2: a Bash whose output carries a secret
at(() => se({ type: 'message_start', message: { id: MID2, role: 'assistant', content: [] } }, MID2));
at(() => se({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: {} } }, MID2));
at(() => out({ type: 'assistant', session_id: SID, parent_tool_use_id: null, message: { id: MID2, content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'npm test' } }], usage: { input_tokens: 3, output_tokens: 10 } } }));
at(() => out({ type: 'user', session_id: SID, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: [{ type: 'text', text: 'tests 3\npass 3\nANTHROPIC_API_KEY=sk-ant-abcdefghijklmnop1234\n' }] }] } }));
// message 3: the answer, typed
at(() => se({ type: 'message_start', message: { id: MID3, role: 'assistant', content: [] } }, MID3));
at(() => se({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, MID3));
const pieces = process.env.STF_STREAM_BIG
  ? [String('x'.repeat(1024) + '\n').repeat(Number(process.env.STF_STREAM_BIG))]
  : ['All 3 tests ', 'pass.\n::spectoflow role=developer ', 'kind=status msg=tests green\n', 'Here is a ', 'snippet:\n\n```js\nconsole.log(', '"hi")\n```\n', 'Done.'];
for (const piece of pieces) at(() => se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }, MID3));
const full = pieces.join('');
at(() => out({ type: 'assistant', session_id: SID, parent_tool_use_id: null, message: { id: MID3, content: [{ type: 'text', text: full }], usage: { input_tokens: 3, output_tokens: 40 } } }));
at(() => se({ type: 'content_block_stop', index: 0 }, MID3));
at(() => out({ type: 'result', subtype: 'success', is_error: false, result: full, session_id: SID, duration_ms: 500, num_turns: 3, total_cost_usd: 0.002, usage: { input_tokens: 9, output_tokens: 70, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 } }));

let i = 0;
(function next() {
  if (i >= steps.length) return;
  steps[i++]();
  if (i < steps.length) setTimeout(next, gap); else setTimeout(() => process.exit(0), 20);
})();
