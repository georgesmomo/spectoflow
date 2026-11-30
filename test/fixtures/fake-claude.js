'use strict';
// Test fixture: a fake `claude` (put on PATH under that name) that speaks `--output-format stream-json` like the real one
// (Claude Code 2.1.322) and records every invocation, so a test can check how a run was started and resumed.
//
//   STF_ARGV_LOG  a file; one JSON line per invocation: { argv }
//   STF_FAKE      ask     the first run (no --resume) puts a structured question and stops; a run that is resumed
//                         with the session id finishes and says what it was told
//                 plain   always finishes with a summary
//                 fail    says something, then dies with exit 1 and no result (a crash mid-run; the session id was already printed)
//                 lost    a RESUMED run says the session does not exist (like the real one: stderr + an error result, exit 1); a fresh one works
//                 …+reject  (e.g. `ask+reject`) a quality step finds a defect (ends with REJECTED: …) until it was sent back once
//   STF_SLEEP_MS  wait this long before answering (screenshots of a run in flight)
//   STF_ASK_ONLY  a regex: only a prompt that matches it gets the question (the other steps just work)
//
// The session id is fixed (a real one is a UUID); a resumed run reports the session's CUMULATIVE cost, as the real
// agent does (total_cost_usd of the second run = first + second), with its own tokens.
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (process.env.STF_ARGV_LOG) fs.appendFileSync(process.env.STF_ARGV_LOG, JSON.stringify({ argv, cwd: process.cwd() }) + '\n');
// STF_ENV_LOG: a file; one JSON line per invocation with the agent credentials this process was started with (an agent account's
// API key is handed over through the environment — a test checks it arrives, and only here).
if (process.env.STF_ENV_LOG) {
  const names = ['ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CURSOR_API_KEY', 'SPECTOFLOW_REMOTE_RUN'];
  fs.appendFileSync(process.env.STF_ENV_LOG, JSON.stringify({ env: Object.fromEntries(names.map((k) => [k, process.env[k] === undefined ? null : process.env[k]])) }) + '\n');
}

const SID = 'fake-session-0001';
const out = (o) => console.log(JSON.stringify(o));
const i = argv.indexOf('--resume');
const resumed = i >= 0 ? argv[i + 1] : null;
const prompt = argv[argv.length - 1] || '';
const mode = process.env.STF_FAKE || 'plain';
const role = (prompt.match(/capability: (\w+)/) || [])[1] || 'agent';
const say = (kind, msg) => `::spectoflow role=${role} kind=${kind} msg=${msg}`;

const nap = Number(process.env.STF_SLEEP_MS) || 0;
if (nap) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, nap);
out({ type: 'system', subtype: 'init', session_id: resumed || SID, model: 'fake-model-1' });
if (/lost/.test(mode) && resumed) {
  process.stderr.write('No conversation found with session ID: ' + resumed + '\n');
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, session_id: resumed, total_cost_usd: 0, usage: {}, errors: ['No conversation found with session ID: ' + resumed] });
  process.exit(1);
}
let text;
let cost = resumed ? 0.03 : 0.01, outTokens = resumed ? 20 : 10;
if (/ask/.test(mode) && !resumed && (role === 'agent' || role === 'intake') && (!process.env.STF_ASK_ONLY || new RegExp(process.env.STF_ASK_ONLY).test(prompt))) {
  const ask = { id: 'db', question: 'Which database should it use?', options: [{ label: 'SQLite', description: 'a file, nothing to run' }, { label: 'Postgres', recommended: true, description: 'a server' }], ledger: 'Database' };
  text = 'Before I go on, one thing.\n::spectoflow ask ' + JSON.stringify(ask);
} else if (/reject/.test(mode) && role === 'quality' && !/sent back/.test(prompt)) {
  text = 'Found a defect in the login handler.\nREJECTED: the SQL is built from user input';
} else if (/ask/.test(mode) && resumed) {
  text = [say('summary', 'Continued the session with: ' + (prompt.match(/Answer: (.*)/) || [])[1]), say('artifact', 'src/index.js'), 'all good'].join('\n');
} else {
  text = [say('summary', `Did the ${role} work`), say('artifact', 'src/index.js'), 'all good'].join('\n');
}
if (/fail/.test(mode)) { out({ type: 'assistant', session_id: resumed || SID, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Started on it, then something broke.' }] } }); process.exit(1); }
out({ type: 'assistant', session_id: resumed || SID, parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: resumed || SID, duration_ms: 500, num_turns: 1, total_cost_usd: cost,
  usage: { input_tokens: 5, output_tokens: outTokens, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 } });
