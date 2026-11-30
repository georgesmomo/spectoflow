'use strict';
// Test fixture: an agent that writes the files named in STF_WRITE (comma-separated, relative to where it runs) and, when
// STF_CONFIG_EDIT is a JSON object, merges it into .spectoflow/config.json (an agent tampering with its own limits).
// STF_STREAM=<n> instead makes it speak Claude Code's stream-json: n assistant messages carrying token usage, one second
// apart, then a result with a cost — a run a budget can stop half way. `STF_COST` sets that cost, STF_MODEL the model.
const fs = require('fs');
const path = require('path');

const write = (list) => {
  for (const f of String(list || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    fs.mkdirSync(path.dirname(f) === '.' ? '.' : path.dirname(f), { recursive: true });
    fs.writeFileSync(f, 'written by the agent\n');
  }
};
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');

// D97c: an agent that leaves without its final report. STF_EXIT_NOW=<code> exits before anything is said; STF_DIE=<code> exits after the n messages
// without a result (a crash); STF_HANG=1 says the n messages then waits to be stopped (STF_TRAP makes the stop a clean exit 143).
if (process.env.STF_EXIT_NOW) process.exit(Number(process.env.STF_EXIT_NOW));
if (process.env.STF_TRAP) process.on('SIGTERM', () => process.exit(143)); // like Claude Code: it catches SIGTERM and leaves by itself
if (process.env.STF_STREAM) {
  const n = Number(process.env.STF_STREAM), model = process.env.STF_MODEL || 'stub-model-1';
  out({ type: 'system', subtype: 'init', session_id: 'sess-stub', model });
  let i = 0;
  const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 } };
  const tick = () => {
    i++;
    // a message is announced once per content block, with the same id and usage: the meter must count it once
    out({ type: 'assistant', session_id: 'sess-stub', parent_tool_use_id: null, message: { id: `msg_${i}`, model, usage, content: [{ type: 'text', text: `step ${i}` }] } });
    out({ type: 'assistant', session_id: 'sess-stub', parent_tool_use_id: null, message: { id: `msg_${i}`, model, usage, content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: {} }] } });
    if (i >= n && process.env.STF_HANG) { setInterval(() => {}, 1000); return; }
    if (i >= n && process.env.STF_DIE) process.exit(Number(process.env.STF_DIE));
    if (i >= n) {
      out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 'sess-stub', duration_ms: 50, num_turns: n, total_cost_usd: Number(process.env.STF_COST || 0.01),
        usage: { input_tokens: 10 * n, output_tokens: 20 * n, cache_read_input_tokens: 1000 * n, cache_creation_input_tokens: 2000 * n, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2000 * n } } });
      process.exit(0);
    }
    setTimeout(tick, Number(process.env.STF_GAP_MS || 300));
  };
  tick();
} else {
  write(process.env.STF_WRITE);
  if (process.env.STF_CONFIG_EDIT) {
    const f = path.join('.spectoflow', 'config.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...JSON.parse(process.env.STF_CONFIG_EDIT) }, null, 2));
  }
  process.stdout.write('::spectoflow role=developer kind=summary msg=wrote what it was told\n');
  process.stdout.write('done\n');
}
