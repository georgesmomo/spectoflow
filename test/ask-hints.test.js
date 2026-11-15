'use strict';
// Selectable questions per agent (D93): the registry names each first-rank agent's own tool, each root file carries only what its agent needs,
// the brain / skill / commands say the same rule, and a terminal session is told not to print `::spectoflow` lines.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const adapters = require('../lib/adapters');
const surface = require('../lib/surface');
const commandsLib = require('../lib/commands');
const { tmpDir } = require('./helpers/tmp');

const TPL = path.resolve(__dirname, '..', 'templates');
const read = (rel) => fs.readFileSync(path.join(TPL, rel), 'utf8');

test('the registry names each first-rank agent\'s own question tool (sources are in the comment above ASK)', () => {
  const tools = Object.fromEntries(['claude', 'codex', 'kimi', 'opencode', 'gemini', 'cursor', 'copilot'].map((id) => [id, adapters.askHint(id)]));
  assert.deepStrictEqual(Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, v && v.tool])), {
    claude: 'AskUserQuestion', codex: 'request_user_input', kimi: 'AskUserQuestion', opencode: 'question', gemini: 'ask_user', cursor: 'AskQuestion', copilot: 'ask_user',
  });
  for (const t of Object.values(tools)) assert.ok(t.how && t.how.length > 40);
  assert.match(tools.codex.how, /Plan mode/, 'Codex only has it in Plan mode');
  assert.match(tools.cursor.how, /model/, 'Cursor\'s tool depends on the model');
  for (const id of ['droid', 'auggie', 'goose', 'kiro', 'antigravity']) assert.strictEqual(adapters.askHint(id), null, `${id}: no tool found, numbered options`);
});

test('the agent that runs a shell is recognised from the variables its CLI sets; unknown → null', () => {
  assert.strictEqual(surface.detectAgent({ CLAUDECODE: '1' }), 'claude');
  assert.strictEqual(surface.detectAgent({ CODEX_THREAD_ID: 'abc' }), 'codex');
  assert.strictEqual(surface.detectAgent({ OPENCODE: '1' }), 'opencode');
  assert.strictEqual(surface.detectAgent({ GEMINI_CLI: '1' }), 'gemini');
  assert.strictEqual(surface.detectAgent({ HOME: '/x' }), null);
  assert.strictEqual(surface.detectAgent({ CLAUDECODE: '' }), null, 'an empty variable is not a signal');
});

test('each root file carries its own agent\'s instruction: CLAUDE.md and GEMINI.md name one tool, the shared AGENTS.md names them all', () => {
  const d = tmpDir('stf-hints-');
  adapters.generate(d, ['claude', 'gemini', 'codex']);
  const claude = fs.readFileSync(path.join(d, 'CLAUDE.md'), 'utf8');
  const gemini = fs.readFileSync(path.join(d, 'GEMINI.md'), 'utf8');
  const shared = fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8');
  assert.match(claude, /`AskUserQuestion`/); assert.doesNotMatch(claude, /request_user_input|ask_user/);
  assert.match(gemini, /`ask_user`/); assert.doesNotMatch(gemini, /AskUserQuestion|request_user_input/);
  for (const tool of ['AskUserQuestion', 'request_user_input', 'question', 'ask_user', 'AskQuestion']) assert.match(shared, new RegExp('`' + tool + '`'));
  for (const f of [claude, gemini, shared]) {
    assert.match(f, /never print `::spectoflow …` lines/);
    assert.match(f, /spectoflow ask "<question>" --option/);
    assert.match(f, /spectoflow ask --answer/);
    assert.match(f, /workflowAutoEnable/);
    assert.doesNotMatch(f, /is `true`\.\nNever disable/, 'the old "enable only when true" wording is gone');
  }
  // an existing AGENTS.md gets the same pointer section (update refreshes it)
  const e = tmpDir('stf-hints-e-');
  fs.writeFileSync(path.join(e, 'AGENTS.md'), '# Mine\n');
  adapters.generate(e, ['codex']);
  assert.match(fs.readFileSync(path.join(e, 'AGENTS.md'), 'utf8'), /selectable question/);
});

test('the brain, the clarify skill and the commands state the rule (terminal: native tool + spectoflow ask; dashboard: the ask line)', () => {
  const brain = read('SPECTOFLOW.md'), clarify = read('skills/clarify/SKILL.md');
  for (const t of [brain, clarify]) {
    assert.match(t, /selectable question/);
    assert.match(t, /spectoflow ask --how/);
    assert.match(t, /--answer/);
    assert.match(t, /never print `::spectoflow …` lines|Never print `::spectoflow …` lines/);
    assert.match(t, /::spectoflow ask \{/);
  }
  assert.match(clarify, /--kind approval/);
  assert.match(clarify, /In a run the dashboard started, report the validated brief/, 'the output contract is conditional');
  assert.ok(Buffer.byteLength(brain) <= 12000);
  const sf = commandsLib.FORMATS.claude.render(commandsLib.load()[0]);
  assert.match(sf, /selectable question/);
  // the core skills that mention the sentinel say it is for a dashboard run
  for (const s of ['write-spec', 'write-plan', 'implement', 'write-tests', 'code-review']) assert.match(read(`skills/${s}/SKILL.md`), /dashboard run only/i, s);
});

test('the dashboard run\'s prompt note keeps the agent off its own question tool and reminds a resumed session', () => {
  const ask = require('../lib/ask');
  assert.match(ask.PROTOCOL_NOTE, /AskUserQuestion/);
  assert.match(ask.PROTOCOL_NOTE, /never plain prose/);
  assert.match(ask.ASK_REMINDER, /::spectoflow ask/);
});

test('the dashboard strings of the terminal card exist in all six languages with the same variables', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'lib', 'dashboard', 'public', 'i18n.js'), 'utf8');
  for (const key of ['ask.terminalAsks', 'ask.terminalValidate', 'ask.terminalNote', 'ask.terminalWait', 'ask.theAgent']) {
    const found = [...src.matchAll(new RegExp(`'${key.replace('.', '\\.')}':'((?:[^'\\\\]|\\\\.)*)'`, 'g'))].map((m) => m[1]);
    assert.strictEqual(found.length, 6, key);
    const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
    for (const f of found) assert.strictEqual(vars(f), vars(found[0]), `${key} keeps its variables`);
  }
});
