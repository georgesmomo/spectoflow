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
  // The shipped scenario delivers with Docker; here only the conversation is under test.
  const s = { ...run.loadScenarios('greenfield-budget')[0], deliver: false, continue: { until: { file: 'specs/mock.md' } } };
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

test('parseArgs: model, simulated-user model, budget and shell profile are validated', () => {
  const o = run.parseArgs(['--agent=claude', '--model=sonnet', '--sim-model=haiku', '--budget=4', '--shell=deliver']);
  assert.strictEqual(o.model, 'sonnet'); assert.strictEqual(o.simModel, 'haiku'); assert.strictEqual(o.budget, 4); assert.strictEqual(o.shell, 'deliver');
  assert.strictEqual(run.parseArgs(['--agent=claude']).budget, null);
  assert.throws(() => run.parseArgs(['--agent=claude', '--budget=0']), /--budget/);
  assert.throws(() => run.parseArgs(['--agent=claude', '--budget=lots']), /--budget/);
  assert.throws(() => run.parseArgs(['--agent=claude', '--shell=root']), /--shell/);
  assert.throws(() => run.parseArgs(['--agent=claude', '--model=a b;rm']), /--model/);
});

test('the greenfield scenario goes all the way: the user lives at home, delivery is expected, the user may say "go on"', () => {
  const [s] = run.loadScenarios('greenfield-budget');
  assert.strictEqual(s.deliver, true);
  assert.strictEqual(s.expect.delivered, true);
  assert.ok(s.continue && s.continue.max >= 1 && s.continue.text);
  assert.ok(s.persona.facts.some((f) => /home/i.test(f) && /computer/i.test(f)), 'the persona says where it runs');
  assert.ok(s.expect.ledger.min >= 1 && s.expect.oneAtATime === true);
});

test('shellArgs: the product permission profile, widened for the spectoflow loop, Docker only when delivering', () => {
  assert.deepStrictEqual(run.shellArgs('claude', 'none', process.cwd()), []);
  const build = run.shellArgs('claude', 'build', process.cwd());
  assert.ok(build.includes('Bash(spectoflow *)') && build.includes('Bash(curl *)') && build.includes('Bash(npm test *)'));
  assert.ok(!build.some((a) => /^Bash\(docker/.test(a)), 'no docker without delivery');
  assert.deepStrictEqual(build.slice(-2), ['--permission-mode', 'acceptEdits'], 'ends on a single-value flag, a variadic one can never swallow the prompt');
  assert.ok(build[build.indexOf('--disallowedTools') + 1] === 'Bash(git push *)');
  const deliver = run.shellArgs('claude', 'deliver', process.cwd());
  assert.ok(deliver.includes('Bash(docker compose *)') && deliver.includes('Bash(docker build *)'));
  assert.ok(!deliver.includes('Bash(docker *)') && !deliver.some((a) => /^Bash\(docker (rm|run|stop|kill|system|volume|network)/.test(a)), 'never the whole docker CLI: other containers may live on this machine');
  // Codex maps the profile to its sandbox, not to allow rules.
  assert.ok(run.shellArgs('codex', 'deliver', process.cwd()).includes('danger-full-access'));
  assert.ok(run.shellArgs('codex', 'build', process.cwd()).includes('workspace-write'));
});

test('the Claude command: own cost cap, the profile arguments replace the plain permission mode, resume goes last', () => {
  const { AGENTS } = require('../eval/agents');
  const plain = AGENTS.claude.turn({ sessionId: null, permissionMode: 'acceptEdits' });
  assert.deepStrictEqual(plain.slice(-2), ['--permission-mode', 'acceptEdits']);
  assert.ok(!plain.includes('--max-budget-usd'));
  const full = AGENTS.claude.turn({ sessionId: 'abc', extra: ['--allowedTools', 'Bash(x *)', '--permission-mode', 'dontAsk'], budgetUsd: 1.23456789 });
  assert.strictEqual(full[full.indexOf('--max-budget-usd') + 1], '1.2346');
  assert.strictEqual(full.filter((a) => a === '--permission-mode').length, 1);
  assert.deepStrictEqual(full.slice(-2), ['--resume', 'abc']);
});

test('scanStream: tool calls, shell commands and refused commands come out of a Claude stream', () => {
  const J = JSON.stringify;
  const raw = [
    J({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'Bash', input: { command: 'spectoflow next --request x' } }, { type: 'tool_use', name: 'Write', input: { file_path: 'a' } }] } }),
    J({ type: 'assistant', parent_tool_use_id: 'sub', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ignored: a sub-agent' } }] } }),
    'not json',
    J({ type: 'result', subtype: 'error_max_budget_usd', num_turns: 7, permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'docker rm -f x' } }] }),
  ].join('\n');
  const r = run.scanStream('claude-stream-json', raw);
  assert.strictEqual(r.tools, 2);
  assert.deepStrictEqual(r.bash, ['spectoflow next --request x']);
  assert.deepStrictEqual(r.denied, ['Bash: docker rm -f x']);
  assert.strictEqual(r.subtype, 'error_max_budget_usd');
  assert.strictEqual(r.numTurns, 7);
  assert.deepStrictEqual(run.scanStream('codex-jsonl', raw), { tools: 0, bash: [], denied: [], subtype: null, numTurns: null });
});

test('goalReached: a healthy recorded delivery, or a file, ends the "go on" nudges', () => {
  const dir = tmpDir('stf-eval-goal-');
  fs.mkdirSync(path.join(dir, '.spectoflow'), { recursive: true });
  assert.strictEqual(run.goalReached({ id: 'x' }, dir), true, 'no goal, nothing to wait for');
  const del = { deliver: true };
  assert.strictEqual(run.goalReached(del, dir), false);
  assert.deepStrictEqual(run.goalOf(del), { delivered: true });
  assert.deepStrictEqual(run.goalOf({ expect: { tests: 'pass', paths: [{ id: 'a', any: ['x'] }] } }), { tests: true, paths: [{ id: 'a', any: ['x'] }] });
  assert.strictEqual(run.goalOf({ expect: { tests: 'skip' } }), null);
  fs.writeFileSync(path.join(dir, '.spectoflow', 'runtime.json'), JSON.stringify({ delivery: { ok: false } }));
  assert.strictEqual(run.goalReached(del, dir), false);
  fs.writeFileSync(path.join(dir, '.spectoflow', 'runtime.json'), JSON.stringify({ delivery: { ok: true } }));
  assert.strictEqual(run.goalReached(del, dir), true);
  assert.strictEqual(run.goalReached({ continue: { until: { file: 'specs/a.md' } } }, dir), false);
  fs.mkdirSync(path.join(dir, 'specs')); fs.writeFileSync(path.join(dir, 'specs', 'a.md'), '#');
  assert.strictEqual(run.goalReached({ continue: { until: { file: 'specs/a.md' } } }, dir), true);
});

test('a budget stops the run, the cost of a resumed session is counted once, and spectoflow sees the spend', async () => {
  const s = { id: 'budgeted', prompt: 'x', persona: {}, maxQuestions: 9, expect: {} };
  process.env.EVAL_MOCK_QUESTIONS = '5';
  try {
    const r = await run.runScenario(s, { ...mockOpts(), budget: 0.0025, keep: true });
    try {
      assert.strictEqual(r.stop, 'budget');
      assert.strictEqual(r.turns.length, 3, 'stopped before a fourth turn');
      assert.ok(Math.abs(r.usage.costUsd - 0.003) < 1e-9, 'cumulative session costs 0.001, 0.002, 0.003 → 3 × 0.001, not 0.006');
      assert.ok(Math.abs(r.budget.spent - 0.003) < 1e-9 && r.budget.cap === 0.0025);
      assert.strictEqual(r.checks.find((c) => c.name === 'finished').pass, false);
      const cfg = JSON.parse(fs.readFileSync(path.join(r.projectDir, '.spectoflow', 'config.json'), 'utf8'));
      assert.strictEqual(cfg.budgets.perDay, 0.0025, 'the day ceiling spectoflow next checks');
      const rt = JSON.parse(fs.readFileSync(path.join(r.projectDir, '.spectoflow', 'runtime.json'), 'utf8'));
      const day = Object.values(rt.usage.byDay)[0];
      assert.ok(Math.abs(day.costUsd - 0.003) < 1e-9 && day.runs === 3, 'each turn is recorded the way the dashboard records a run');
    } finally { fs.rmSync(r.projectDir, { recursive: true, force: true }); }
  } finally { delete process.env.EVAL_MOCK_QUESTIONS; }
});

test('an agent that stops short of the goal is asked to go on, a limited number of times, and it is counted', async () => {
  process.env.EVAL_MOCK_QUESTIONS = '0';
  try {
    const never = { id: 'nudge', prompt: 'x', persona: {}, maxQuestions: 9, expect: {}, continue: { max: 2, text: 'go on', until: { file: 'specs/never.md' } } };
    const r = await run.runScenario(never, mockOpts());
    assert.strictEqual(r.nudges, 2);
    assert.strictEqual(r.stop, 'stalled', 'still short of the goal after every allowed "go on"');
    assert.deepStrictEqual(r.turns.map((t) => t.nudged), [true, true, false]);
    assert.strictEqual(r.turns[0].answer, 'go on');
    assert.strictEqual(r.checks.find((c) => c.name === 'finished').pass, false);
    const reached = await run.runScenario({ ...never, continue: { max: 2, text: 'go on', until: { file: 'specs/mock.md' } } }, mockOpts());
    assert.strictEqual(reached.nudges, 0);
    assert.strictEqual(reached.turns.length, 1);
  } finally { delete process.env.EVAL_MOCK_QUESTIONS; }
});

test('an agent that waits for the user without ending on a "?" is recognized by the simulated user, counted as a question and answered', async () => {
  // Real agents close with notes after their question, or ask in the form of a statement: the heuristic cannot see it.
  process.env.EVAL_MOCK_QUESTIONS = '0';
  process.env.EVAL_MOCK_SIM_WAITING = '1';
  try {
    const s = { id: 'implicit', prompt: 'x', persona: {}, maxQuestions: 2, expect: {}, continue: { max: 1, until: { file: 'specs/mock.md' } } };
    // The mock writes specs/mock.md on its first turn, so the goal is reached and nobody is consulted...
    const r = await run.runScenario(s, mockOpts());
    assert.strictEqual(r.turns.length, 1); assert.strictEqual(r.questions, 0);
    // ...while a goal that is not reached makes the simulated user look at the last message: it is waiting → a question.
    const waiting = await run.runScenario({ ...s, continue: { max: 1, until: { file: 'specs/never.md' } } }, mockOpts());
    assert.strictEqual(waiting.turns[0].implicit, true);
    assert.strictEqual(waiting.turns[0].question, true);
    assert.strictEqual(waiting.turns[0].answer, 'Just me, on my laptop, offline.');
    assert.strictEqual(waiting.nudges, 0);
    assert.strictEqual(waiting.stop, 'max-questions', 'every stop counts as a question while the user says it is waiting');
  } finally { delete process.env.EVAL_MOCK_QUESTIONS; delete process.env.EVAL_MOCK_SIM_WAITING; }
});

test('agentTestCommand: the plain test command the agent ran last, from its own stream — no shell, no pipes, no unknown programs', () => {
  const t = (...bash) => [{ bash }];
  assert.deepStrictEqual(run.agentTestCommand(t('ls', 'cd /tmp/p && python3 -m unittest discover -s tests -t . 2>&1 | grep -v apport | tail -20')),
    ['python3', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.']);
  assert.deepStrictEqual(run.agentTestCommand(t('npm test 2>&1 | tail -5', 'node app.js')), ['npm', 'test']);
  assert.deepStrictEqual(run.agentTestCommand(t('FOO=1 pytest -q tests/', 'npm test')), ['npm', 'test'], 'the last one wins');
  assert.deepStrictEqual(run.agentTestCommand(t('go test ./... ; rm -rf /')), ['go', 'test', './...'], 'what follows an operator is dropped, never run');
  assert.strictEqual(run.agentTestCommand(t('rm -rf / && npm test')), null, 'a command that merely contains one is not one');
  assert.strictEqual(run.agentTestCommand(t('python3 manage.py run', 'docker compose up --wait')), null);
  assert.strictEqual(run.agentTestCommand([]), null);
  assert.strictEqual(run.agentTestCommand(undefined), null);
});

test('spectoflowCalls: how the agent used the spectoflow CLI (a run with no next never used the flow engine)', () => {
  const calls = run.spectoflowCalls([{ bash: ['spectoflow next --request x', 'cd /p && spectoflow done spec --summary y', 'spectoflow workflow enable Deliver', 'spectoflow add devops', 'spectoflow deliver --json', 'spectoflow dashboard status', 'ls'] }, { bash: ['spectoflow next'] }, {}]);
  assert.deepStrictEqual(calls, { next: 2, done: 1, flow: 0, workflow: 1, add: 1, env: 0, deliver: 1, context: 0, other: 1 });
});
