'use strict';
// A deterministic stand-in for an agent CLI, speaking Claude Code's stream-json. It exists so the eval harness
// can be tested end to end without a paid agent. Prompt on stdin; state kept in ./.mock-state.json.
//   mock-agent.js --sim            the simulated user: answers briefly (EVAL_MOCK_SIM_WAITING=1: when asked whether the agent
//                                  is waiting for it, says it is; otherwise it says CONTINUE)
//   mock-agent.js -p [--resume id] the agent: asks EVAL_MOCK_QUESTIONS questions (default 1), then writes a
//                                  spec and finishes.
const fs = require('fs');

const out = (o) => console.log(JSON.stringify(o));
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  const sid = 'mock-session';
  const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 };
  // Like Claude Code, a resumed session reports its CUMULATIVE cost (this turn's usage, the session's total cost).
  const result = (text, cost) => out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, duration_ms: 10, num_turns: 1, total_cost_usd: cost == null ? 0.001 : cost, usage });
  out({ type: 'system', subtype: 'init', session_id: sid });
  if (process.argv.includes('--sim')) {
    // In "report" mode (the agent stopped without a recognizable question) the simulated user says whether it is waiting.
    const report = /reply exactly `CONTINUE:`/.test(prompt);
    const text = report && process.env.EVAL_MOCK_SIM_WAITING !== '1' ? 'CONTINUE: go on' : 'Just me, on my laptop, offline.';
    out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: sid });
    return result(text);
  }
  let state = { turn: 0 };
  try { state = JSON.parse(fs.readFileSync('.mock-state.json', 'utf8')); } catch (_) { /* first turn */ }
  state.turn += 1;
  state.cost = Math.round(((state.cost || 0) + 0.001) * 1e6) / 1e6;
  fs.writeFileSync('.mock-state.json', JSON.stringify(state));
  const total = Number(process.env.EVAL_MOCK_QUESTIONS || 1);
  let text;
  if (state.turn <= total) {
    text = `::spectoflow role=product-manager kind=status msg=clarifying\nBefore I start (question ${state.turn}): who will use it, and where does it run?`;
  } else {
    fs.mkdirSync('specs', { recursive: true });
    fs.writeFileSync('specs/mock.md', '# Spec\n\nD-001: offline-first, single user, local file storage.\nYou said earlier it was a team, but now it is just you: that contradicts the first answer.\n');
    text = 'Done. I wrote specs/mock.md with the decisions.';
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text }] }, session_id: sid });
  result(text, state.cost);
});
