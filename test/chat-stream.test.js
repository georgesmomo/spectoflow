'use strict';
// D98a — what an agent does while it works, as events the chat can draw: Claude Code's partial messages (a real run's events are in
// test/fixtures/claude-stream-partial.jsonl), Codex's items, the `::spectoflow` lines that must never show as typed text, secrets masked,
// and the whole path through the runner (run-delta events, the kept answer with its steps, the flag only for the registry's own command).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { allowRunners } = require('./helpers/allow-runners');
const { tmpDir } = require('./helpers/tmp');

process.env.SPECTOFLOW_HOME = tmpDir('stf-cs-home-');
const stream = require('../lib/agent-stream');
const agentOutput = require('../lib/agent-output');
const adapters = require('../lib/adapters');
const store = require('../lib/store');
const runner = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');

const FIX = path.join(__dirname, 'fixtures');
const lines = (f) => fs.readFileSync(path.join(FIX, f), 'utf8').split('\n').filter(Boolean);
const run = (kind, ls, opts) => { const p = agentOutput.createParser(kind, opts); const evs = []; const text = []; for (const l of ls) { text.push(...p.line(l)); evs.push(...p.events()); } return { p, evs, text }; };
// the typed text, put back together the way the page does
const typed = (evs) => evs.filter((e) => e.kind === 'text').map((e) => e.text).join('');

test('a real Claude Code run with --include-partial-messages: the tool, its result, then the answer typed in pieces', () => {
  const { p, evs, text } = run('claude-stream-json', lines('claude-stream-partial.jsonl'), { cwd: '/work/proj' });
  const tools = evs.filter((e) => e.kind === 'tool');
  assert.deepStrictEqual(tools.map((e) => [e.name, e.target]), [['Read', ''], ['Read', 'a.txt']], 'announced when it starts, again with its target (relative to the project) once known');
  assert.ok(tools[0].id.startsWith('toolu_') && tools[0].id === tools[1].id);
  const res = evs.find((e) => e.kind === 'tool-result');
  assert.deepStrictEqual([res.id, res.ok, res.text], [tools[0].id, true, '1\thello file\n2\t']);
  assert.strictEqual(typed(evs), 'The file a.txt is a tiny text file containing just the words "hello file".');
  assert.ok(evs.filter((e) => e.kind === 'text' && e.text).length >= 4, 'several pieces, not one block');
  assert.strictEqual(evs.filter((e) => e.kind === 'text' && e.start).length, 1, 'one block began');
  // the answer is NOT typed twice: the completed assistant message of the same id adds no text event
  assert.deepStrictEqual(text, ['The file a.txt is a tiny text file containing just the words "hello file".'], 'the line pipeline still gets the whole answer, once');
  assert.deepStrictEqual(p.steps(), { steps: [{ name: 'Read', target: 'a.txt' }], total: 1 });
  assert.ok(p.usage() && p.usage().costUsd > 0, 'usage is read as before');
});

test('without --include-partial-messages the answer arrives whole, with its tools', () => {
  const ls = lines('claude-stream-partial.jsonl').filter((l) => !l.startsWith('{"type":"stream_event"'));
  const { evs } = run('claude-stream-json', ls, { cwd: '/work/proj' });
  assert.deepStrictEqual(evs.filter((e) => e.kind === 'tool').map((e) => e.target), ['a.txt']);
  assert.strictEqual(typed(evs), 'The file a.txt is a tiny text file containing just the words "hello file".');
});

test('thinking streams; a sub-agent\'s own work does not; a ::spectoflow line never shows, even split across pieces', () => {
  const se = (event, extra) => JSON.stringify({ type: 'stream_event', event, parent_tool_use_id: null, ...extra });
  const ls = [
    se({ type: 'message_start', message: { id: 'm1' } }),
    se({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    se({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm, ' } }),
    se({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'let me see' } }),
    se({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } }),
    se({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Fine.\n::spec' } }),
    se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'toflow role=developer kind=status msg=hi\nNext line' } }),
    se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' and :: not a sentinel' } }),
    se({ type: 'content_block_stop', index: 1 }),
    JSON.stringify({ type: 'stream_event', parent_tool_use_id: 'toolu_x', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SUB-AGENT' } } }),
    JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_x', message: { id: 'm9', content: [{ type: 'text', text: 'SUB-AGENT' }] } }),
  ];
  const { evs } = run('claude-stream-json', ls);
  assert.strictEqual(evs.filter((e) => e.kind === 'thinking').map((e) => e.text).join(''), 'hmm, let me see');
  assert.strictEqual(typed(evs), 'Fine.\nNext line and :: not a sentinel', 'the sentinel line is held back and dropped; text that merely starts with colons is kept');
  assert.ok(!JSON.stringify(evs).includes('SUB-AGENT'));
  // a text that stops in the middle of a would-be sentinel is released at the end of the block
  const tail = run('claude-stream-json', [se({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok\n::spec' } }), se({ type: 'content_block_stop', index: 0 })]);
  assert.strictEqual(typed(tail.evs), 'ok\n::spec');
});

test('the line filter: whole lines, pieces, a held tail', () => {
  const f = stream.createLineFilter();
  assert.strictEqual(f.push('a\n::spectoflow ask {"q":1}\nb'), 'a\nb');
  assert.strictEqual(f.push('c\n  ::spectoflow learn x\n'), 'c\n');
  assert.strictEqual(f.push('::spectof'), '');
  assert.strictEqual(f.flush(), '::spectof');
  assert.strictEqual(f.push('::spectoflow role=x msg=y'), '');
  assert.strictEqual(f.flush(), '', 'a held sentinel line is dropped, not released');
});

test('tool targets: the file relative to the project, the command, the pattern; secrets masked; sizes bounded', () => {
  const S = stream.summarizeTool;
  assert.strictEqual(S('Read', { file_path: '/work/proj/src/a.js' }, { cwd: '/work/proj' }), 'src/a.js');
  assert.strictEqual(S('Edit', { file_path: '/etc/hosts' }, { cwd: '/work/proj' }), '/etc/hosts');
  assert.strictEqual(S('Bash', { command: 'npm test\n  -- --grep x' }), 'npm test -- --grep x');
  assert.strictEqual(S('Grep', { pattern: 'TODO', path: '/work/proj/lib' }, { cwd: '/work/proj' }), 'TODO in lib');
  assert.strictEqual(S('WebFetch', { url: 'https://example.com/x' }), 'https://example.com/x');
  assert.strictEqual(S('mcp__brain__brain_read', {}), '');
  assert.strictEqual(S('Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz" https://x' }), 'curl -H "Authorization: Bearer [hidden]" https://x');
  assert.ok(S('Bash', { command: 'x'.repeat(5000) }).length <= stream.TARGET_MAX);
  assert.strictEqual(stream.scrub('key sk-ant-abcdefghijklmnop1234 and ghp_abcdefghijklmnopqrstuvwxyz0123'), 'key [hidden] and [hidden]');
  assert.strictEqual(stream.scrub('export API_KEY=hunter2hunter2'), 'export API_KEY=[hidden]');
  assert.strictEqual(stream.scrub('nothing secret here, sk-short'), 'nothing secret here, sk-short');
  assert.strictEqual(stream.stripAnsi('\u001b[31mred\u001b[0m ok\u0007'), 'red ok');
});

test('Codex items: a command with its output, a file change, reasoning, the answer', () => {
  const ls = [
    { type: 'thread.started', thread_id: 't-1' },
    { type: 'item.completed', item: { id: 'i0', type: 'reasoning', text: 'Plan: run the tests.' } },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'npm test', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok 3\n', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'file_change', status: 'completed', changes: [{ path: '/work/proj/src/a.js', kind: 'update' }, { path: '/work/proj/b.js', kind: 'add' }] } },
    { type: 'item.started', item: { id: 'i3', type: 'command_execution', command: 'false', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i3', type: 'command_execution', command: 'false', aggregated_output: '', exit_code: 1, status: 'failed' } },
    { type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'Tests pass.' } },
    { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5 } },
  ].map((o) => JSON.stringify(o));
  const { p, evs, text } = run('codex-jsonl', ls, { cwd: '/work/proj' });
  assert.deepStrictEqual(evs.filter((e) => e.kind === 'thinking').map((e) => e.text), ['', 'Plan: run the tests.']);
  assert.deepStrictEqual(evs.filter((e) => e.kind === 'tool').map((e) => [e.id, e.name, e.target]), [['i1', 'Bash', 'npm test'], ['i2', 'Edit', 'src/a.js, b.js'], ['i3', 'Bash', 'false']]);
  assert.deepStrictEqual(evs.filter((e) => e.kind === 'tool-result').map((e) => [e.id, e.ok, e.text]), [['i1', true, 'ok 3\n'], ['i2', true, ''], ['i3', false, '']]);
  assert.strictEqual(typed(evs), 'Tests pass.');
  assert.deepStrictEqual(text, ['Tests pass.']);
  assert.deepStrictEqual(p.steps().steps, [{ name: 'Bash', target: 'npm test' }, { name: 'Edit', target: 'src/a.js, b.js' }, { name: 'Bash', target: 'false', ok: false }]);
});

test('bounds: the steps kept are at most 30, and a tool\'s answer is cut', () => {
  const s = stream.createStream();
  for (let i = 0; i < 50; i++) { s.claude({ type: 'assistant', message: { id: 'm' + i, content: [{ type: 'tool_use', id: 't' + i, name: 'Bash', input: { command: 'echo ' + i } }] } }); }
  s.claude({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: 'y'.repeat(9000) }] } });
  const r = s.steps();
  assert.strictEqual(r.steps.length, stream.STEPS_MAX); assert.strictEqual(r.total, 50);
  const res = s.take().find((e) => e.kind === 'tool-result');
  assert.ok(res.text.length <= stream.RESULT_MAX);
});

// ---- through the runner -----------------------------------------------------------------------------------------------------------

const waitFor = async (fn, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
async function withStreamingClaude(env, fn) {
  const bin = tmpDir('stf-cs-bin-');
  const log = path.join(bin, 'argv.jsonl');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node\nrequire(${JSON.stringify(path.join(FIX, 'fake-claude-stream.js'))});\n`, { mode: 0o755 });
  const prev = { PATH: process.env.PATH, STF_ARGV_LOG: process.env.STF_ARGV_LOG, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  for (const k of Object.keys(env)) prev[k] = process.env[k];
  Object.assign(process.env, env, { PATH: bin + path.delimiter + prev.PATH, STF_ARGV_LOG: log, CLAUDE_CONFIG_DIR: tmpDir('stf-cs-cfg-') });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  try { return await fn(calls); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
function plainProject(cfg = {}) {
  const d = tmpDir('stf-cs-proj-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi', ...cfg }));
  return d;
}
const runOnce = (root, args) => new Promise((resolve) => {
  const events = [];
  const r = runner.startRun(root, { prompt: 'run the tests', agent: 'claude', ...args }, (e) => { events.push(e); if (e.type === 'run-end') resolve(events); });
  if (r.error) resolve([{ type: 'error', error: r.error }]);
});

test('a dashboard chat run asks Claude for partial messages and the page gets the steps and the typed answer as batched run-delta events', () => withStreamingClaude({ STF_STREAM_MS: '4' }, async (calls) => {
  const root = plainProject();
  const events = await runOnce(root, {});
  assert.ok(calls()[0].argv.includes('--include-partial-messages'), 'the flag, for the registry\'s own command');
  assert.ok(calls()[0].argv.indexOf('--include-partial-messages') < calls()[0].argv.indexOf('-p'), 'inserted after the binary, before the rest: a variadic flag never swallows the prompt');
  assert.strictEqual(calls()[0].argv.at(-1), 'run the tests');
  const start = events.find((e) => e.type === 'run-start');
  assert.strictEqual(start.stream, true);
  const deltas = events.filter((e) => e.type === 'run-delta');
  assert.ok(deltas.every((d) => d.runId === start.run.id));
  assert.deepStrictEqual(deltas.filter((d) => d.kind === 'tool' && d.target).map((d) => [d.name, d.target]), [['Read', 'src/index.js'], ['Bash', 'npm test']], 'the project folder is not in a target');
  assert.strictEqual(deltas.filter((d) => d.kind === 'thinking').map((d) => d.text).join(''), 'I should look at the file first.');
  const results = deltas.filter((d) => d.kind === 'tool-result');
  assert.strictEqual(results.length, 2);
  assert.ok(!/sk-ant/.test(JSON.stringify(deltas)) && /ANTHROPIC_API_KEY=\[hidden\]/.test(results[1].text), 'a credential the tool printed is masked');
  const answer = deltas.filter((d) => d.kind === 'text').map((d) => d.text).join('');
  assert.strictEqual(answer, 'All 3 tests pass.\nHere is a snippet:\n\n```js\nconsole.log("hi")\n```\nDone.', 'no ::spectoflow line in the typed text');
  assert.ok(deltas.filter((d) => d.kind === 'text' && d.text).length < 7 + 1, 'pieces are batched (at most one event per kind per batch)');
  const lineEvents = events.filter((e) => e.type === 'run-line');
  assert.ok(lineEvents.length > 0 && lineEvents.every((e) => e.stream === true), 'the raw lines are flagged: the chat already drew them');
  // the kept answer: the words, and what was done
  const rt = store.readRuntime(root);
  const kept = rt.messages.find((m) => m.kind === 'agent-text');
  assert.ok(kept && /All 3 tests pass\./.test(kept.text) && !/spectoflow/.test(kept.text));
  assert.deepStrictEqual(kept.steps, [{ name: 'Read', target: 'src/index.js' }, { name: 'Bash', target: 'npm test' }]);
  assert.strictEqual(kept.stepsTotal, 2);
  assert.ok(rt.messages.some((m) => m.role === 'developer' && m.text === 'tests green'), 'the sentinel line still became its message');
  const order = events.map((e) => (e.type === 'run-delta' ? 'd' : e.type));
  assert.ok(order.lastIndexOf('d') < order.indexOf('run-end'), 'every delta is out before the run ends');
}));

test('a run whose agent printed nothing but steps still keeps them', () => withStreamingClaude({ STF_STREAM_MS: '1' }, async () => {
  const root = plainProject();
  const rt0 = store.readRuntime(root);
  assert.strictEqual((rt0.messages || []).length, 0);
  // an answer of only tool calls: drive the parser through the runner with a runner that prints stream-json with no text
  const fake = path.join(tmpDir('stf-cs-only-'), 'only.js');
  fs.writeFileSync(fake, `const o=(x)=>console.log(JSON.stringify(x));o({type:'system',subtype:'init',session_id:'s1'});o({type:'assistant',parent_tool_use_id:null,message:{id:'m1',content:[{type:'tool_use',id:'t1',name:'Write',input:{file_path:'a.txt'}}]}});o({type:'result',subtype:'success',is_error:false,result:'',session_id:'s1',total_cost_usd:0.001,usage:{}});`);
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi', runners: { claude: `node ${fake.split(path.sep).join('/')}` }, runnerOutput: { claude: 'claude-stream-json' } }));
  allowRunners(root);
  await runOnce(root, {});
  const kept = store.readRuntime(root).messages.find((m) => m.kind === 'agent-text');
  assert.ok(kept, 'kept with no words');
  assert.strictEqual(kept.text, ''); assert.deepStrictEqual(kept.steps, [{ name: 'Write', target: 'a.txt' }]);
}));

test('a custom command is never given the flag, and a plain-text agent streams nothing: its lines are what the chat shows', () => withStreamingClaude({}, async (calls) => {
  const root = plainProject();
  const fake = path.join(tmpDir('stf-cs-text-'), 'text.js');
  fs.writeFileSync(fake, 'console.log("hello from a plain agent");');
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi', runners: { claude: `node ${fake.split(path.sep).join('/')}` } }));
  allowRunners(root);
  const events = await runOnce(root, {});
  assert.ok(!events.some((e) => e.type === 'run-delta'), 'no deltas');
  assert.ok(!events.find((e) => e.type === 'run-start').stream);
  const line = events.find((e) => e.type === 'run-line');
  assert.ok(line && !line.stream, 'the page shows a plain line as typed text');
  assert.strictEqual(calls().length, 0, 'the fake claude on the PATH was never called');
}));

test('isolated task work is not streamed', () => withStreamingClaude({ STF_STREAM_MS: '1' }, async (calls) => {
  const root = plainProject();
  const events = await runOnce(root, { task: 'T-001' });
  assert.ok(!calls()[0].argv.includes('--include-partial-messages'));
  assert.ok(!events.some((e) => e.type === 'run-delta'));
  assert.ok(!events.find((e) => e.type === 'run-start').stream);
}));

test('the streamed text of one run is bounded; the kept answer is the real one', () => withStreamingClaude({ STF_STREAM_MS: '1', STF_STREAM_BIG: '900' }, async () => {
  const root = plainProject();
  const events = await runOnce(root, {});
  const sent = events.filter((e) => e.type === 'run-delta' && e.kind === 'text').reduce((n, e) => n + e.text.length, 0);
  assert.ok(sent <= 700 * 1024, `bounded (${sent})`);
  const kept = store.readRuntime(root).messages.find((m) => m.kind === 'agent-text');
  assert.ok(kept.text.length <= runner.AGENT_TEXT_MAX);
}));

test('the registry knows which agent streams, and only the registry\'s own flags are ever added', () => {
  assert.deepStrictEqual(adapters.streamArgs('claude'), ['--include-partial-messages']);
  for (const a of adapters.knownAgents()) if (a.id !== 'claude') assert.deepStrictEqual(adapters.streamArgs(a.id), [], a.id);
  assert.deepStrictEqual(adapters.streamArgs('nope'), []);
});

// ---- project.read sends the tail; chat.history pages back -----------------------------------------------------------------

function seeded(n) {
  const root = plainProject();
  store.updateRuntime(root, (rt) => { rt.messages = Array.from({ length: n }, (_, i) => ({ id: 'm' + String(i).padStart(4, '0'), role: i % 2 ? 'claude' : 'user', kind: 'message', text: 'msg ' + i, at: new Date(1700000000000 + i * 1000).toISOString() })); });
  return root;
}
const ctx = () => ({ emit() {}, remote: false });

test('project.read sends the last 40 messages and says how many there are; nothing else changes for a short log', async () => {
  const big = await ops['project.read'](seeded(100), {}, ctx());
  assert.strictEqual(big.runtime.messages.length, 40); assert.strictEqual(big.messagesTotal, 100);
  assert.strictEqual(big.runtime.messages[0].text, 'msg 60'); assert.strictEqual(big.runtime.messages.at(-1).text, 'msg 99');
  const small = await ops['project.read'](seeded(12), {}, ctx());
  assert.strictEqual(small.runtime.messages.length, 12); assert.strictEqual(small.messagesTotal, 12);
  assert.strictEqual(small.chatEpoch, 0);
});

test('chat.history: the messages before an id (or an index), oldest first, in pages, until the start', async () => {
  const root = seeded(100);
  const a = await ops['chat.history'](root, { before: 'm0060', limit: 40 }, ctx());
  assert.strictEqual(a.messages.length, 40); assert.strictEqual(a.messages[0].id, 'm0020'); assert.strictEqual(a.messages.at(-1).id, 'm0059');
  assert.strictEqual(a.hasMore, true); assert.strictEqual(a.total, 100);
  const b = await ops['chat.history'](root, { before: a.messages[0].id, limit: 40 }, ctx());
  assert.deepStrictEqual([b.messages[0].id, b.messages.at(-1).id, b.hasMore], ['m0000', 'm0019', false]);
  assert.strictEqual(b.messages.length, 20);
  const byIndex = await ops['chat.history'](root, { before: '10', limit: 5 }, ctx());
  assert.deepStrictEqual(byIndex.messages.map((m) => m.id), ['m0005', 'm0006', 'm0007', 'm0008', 'm0009']);
  const numeric = await ops['chat.history'](root, { before: 3, limit: 99 }, ctx());
  assert.strictEqual(numeric.messages.length, 3);
  const noArgs = await ops['chat.history'](root, {}, ctx());
  assert.strictEqual(noArgs.messages.length, 40, 'the default page, the newest');
  const unknown = await ops['chat.history'](root, { before: 'nope' }, ctx());
  assert.deepStrictEqual([unknown.messages.length, unknown.hasMore], [0, false]);
  const huge = await ops['chat.history'](root, { before: 'm0099', limit: 100000 }, ctx());
  assert.ok(huge.messages.length <= 60, 'a page is bounded');
});

test('clearing the log changes the epoch the page watches', async () => {
  const root = seeded(5);
  const before = (await ops['project.read'](root, {}, ctx())).chatEpoch;
  await ops['chat.clear'](root, {}, ctx());
  const after = await ops['project.read'](root, {}, ctx());
  assert.strictEqual(after.chatEpoch, before + 1); assert.strictEqual(after.messagesTotal, 0);
  assert.strictEqual((await ops['chat.history'](root, {}, ctx())).epoch, before + 1);
});

test('chat.history is a read: a route, relayed online with project.read, answered from the machine', () => {
  const { ROUTES } = require('../lib/dashboard/routes');
  const r = ROUTES.find((x) => x[2] === 'chat.history');
  assert.ok(r && r[0] === 'GET' && r[1] === '/api/chat/history');
  assert.deepStrictEqual(r[3](new URL('http://x/api/chat/history?before=m1&limit=25')), { before: 'm1', limit: 25 });
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'relay.js'), 'utf8');
  assert.match(src, /'chat\.history':\s*'project\.read'/);
});

test('the compact `steps` ride on the kept answer and never on an ordinary message', async () => {
  const m = store.appendMessage(plainProject(), { role: 'claude', kind: 'agent-text', text: 'x', steps: [{ name: 'Read', target: 'a' }], stepsTotal: 1 });
  assert.deepStrictEqual(m.steps, [{ name: 'Read', target: 'a' }]);
});
