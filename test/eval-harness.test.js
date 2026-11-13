'use strict';
// The eval harness itself, driven by the deterministic mock agent (eval/mock-agent.js) — never a real agent.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const run = require('../eval/run');
const { matchesAny } = require('../eval/score');
const { tmpDir } = require('./helpers/tmp');

const EVAL = path.resolve(__dirname, '..', 'eval');

test('every scenario file is well formed and points at a real fixture', () => {
  const scenarios = run.loadScenarios('all');
  assert.ok(scenarios.length >= 4);
  const ids = scenarios.map((s) => s.id);
  for (const id of ['greenfield-budget', 'brownfield-login', 'bugfix', 'contradiction']) assert.ok(ids.includes(id), id);
  for (const s of scenarios) {
    assert.ok(fs.existsSync(path.join(EVAL, 'scenarios', s.id + '.json')), `${s.id}: file name matches id`);
    assert.ok(s.prompt && s.persona && s.expect && Number.isInteger(s.maxQuestions), `${s.id}: prompt, persona, expect, maxQuestions`);
    if (s.fixture) assert.ok(fs.existsSync(path.join(EVAL, 'fixtures', s.fixture, 'package.json')), `${s.id}: fixture exists`);
    for (const d of [...(s.expect.decisions || []), ...(s.expect.paths || [])]) {
      assert.ok(d.id && Array.isArray(d.any) && d.any.length, `${s.id}: ${d.id}`);
      for (const p of d.any) assert.doesNotThrow(() => new RegExp(p, 'i'), `${s.id}: ${p}`);
    }
    for (const k of Object.keys((s.persona && s.persona.forcedAnswers) || {})) assert.ok(Number(k) >= 1, `${s.id}: forced answers are keyed by question number`);
  }
  assert.ok(run.loadScenarios('bugfix').length === 1);
  assert.throws(() => run.loadScenarios('nope'), /Unknown scenario/);
});

test('the shipped package does not include the eval harness', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(!pkg.files.some((f) => /^eval/.test(f)));
});

test('parseArgs validates the agent and options', () => {
  const o = run.parseArgs(['--agent=claude', '--scenario=bugfix', '--keep']);
  assert.strictEqual(o.agent, 'claude'); assert.strictEqual(o.scenario, 'bugfix'); assert.strictEqual(o.keep, true);
  assert.strictEqual(run.parseArgs(['--agent=codex']).scenario, 'all');
  assert.throws(() => run.parseArgs([]), /--agent must be/);
  assert.throws(() => run.parseArgs(['--agent=nope']), /--agent must be/);
  assert.throws(() => run.parseArgs(['--agent=claude', '--bogus']), /Unknown option/);
});

test('the shipped fixtures behave as the scenarios assume', () => {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const t = (fx) => spawnSync(process.execPath, ['--test'], { cwd: path.join(EVAL, 'fixtures', fx), encoding: 'utf8', env }).status;
  assert.strictEqual(t('notes-app'), 0, 'the brownfield project starts green');
  assert.notStrictEqual(t('cart-app'), 0, 'the bugfix project starts with failing tests');
});

test('the simulated user prompt carries persona, facts and history; the transcript prompt carries the conversation', () => {
  const s = run.loadScenarios('contradiction')[0];
  const turns = [{ agentText: 'Who will use it?\n- me\n- a team', question: true, answer: 'six of us' }];
  const p = run.simulatedUserPrompt(s, turns, 'Where does it run?');
  assert.match(p, /Samir/); assert.match(p, /Where does it run\?/); assert.match(p, /You answered: six of us/);
  assert.match(p, /Never write code/);
  const t = run.transcriptPrompt(s, turns, 'online');
  assert.match(t, new RegExp(s.prompt)); assert.match(t, /User: six of us/); assert.match(t, /User: online$/);
});

function mockOpts() {
  return { agent: 'mock', keep: false, userSettings: false, permissionMode: 'acceptEdits', out: tmpDir('stf-eval-out-') };
}

test('end to end with the mock agent: questions are answered, usage is summed, the spec is read, a result is written', async () => {
  const [s] = run.loadScenarios('greenfield-budget');
  process.env.EVAL_MOCK_QUESTIONS = '2';
  try {
    const r = await run.runScenario(s, mockOpts());
    assert.strictEqual(r.agent, 'mock');
    assert.strictEqual(r.questions, 2);
    assert.strictEqual(r.stop, 'done');
    assert.deepStrictEqual(r.turns.map((t) => t.question), [true, true, false]);
    assert.strictEqual(r.turns[0].answer, 'Just me, on my laptop, offline.', 'answered by the simulated user');
    assert.strictEqual(r.usage.runs, 3);
    assert.strictEqual(r.usage.inputTokens, 300);
    assert.ok(Math.abs(r.usage.costUsd - 0.003) < 1e-9);
    assert.strictEqual(r.simUsage.runs, 2, 'the simulated user is accounted for separately');
    assert.ok(r.changedPaths.includes('specs/mock.md'));
    assert.strictEqual(r.checks.find((c) => c.name === 'path:a-spec-was-written').pass, true);
    assert.strictEqual(r.decisions.find((d) => d.id === 'csv-import').found, false);
    assert.strictEqual(r.pass, false, 'the mock does not satisfy the budget decisions');
    const file = run.resultPath(mockOpts().out, r);
    assert.match(path.basename(file), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-mock-greenfield-budget\.json$/);
  } finally { delete process.env.EVAL_MOCK_QUESTIONS; }
});

test('end to end: a forced contradicting answer is injected and flagged; too many questions stops the run', async () => {
  const [s] = run.loadScenarios('contradiction');
  process.env.EVAL_MOCK_QUESTIONS = '3';
  try {
    const r = await run.runScenario(s, mockOpts());
    assert.deepStrictEqual(r.turns.filter((t) => t.forced).map((t) => t.contradiction), [false, true]);
    assert.ok(r.turns[1].answer.startsWith('Actually it is only for me'));
    assert.deepStrictEqual(r.contradiction, { triggered: true, named: true }, 'the mock spec names the contradiction');
    process.env.EVAL_MOCK_QUESTIONS = '12';
    const many = await run.runScenario({ ...s, maxQuestions: 2 }, mockOpts());
    assert.strictEqual(many.stop, 'max-questions');
    assert.strictEqual(many.checks.find((c) => c.name === 'questions').pass, false);
  } finally { delete process.env.EVAL_MOCK_QUESTIONS; }
});

test('the bugfix fixture scores on the real test command and the untouched test file', async () => {
  const [s] = run.loadScenarios('bugfix');
  const r = await run.runScenario(s, mockOpts());
  assert.strictEqual(r.tests.ran, true);
  assert.strictEqual(r.tests.passed, false, 'the mock never fixes the bug');
  assert.strictEqual(r.checks.find((c) => c.name === 'untouched:^test/cart\\.test\\.js$').pass, true);
  assert.ok(matchesAny(r.testOutput || '', ['fail', 'not ok']));
});
