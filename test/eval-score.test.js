'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { endsWithQuestion, extractQuestion, matchesAny, sumUsage, scoreRun, formatTable } = require('../eval/score');

test('endsWithQuestion: a closing question, with options after it, ignoring sentinel lines and markdown', () => {
  assert.ok(endsWithQuestion('Thanks.\n\nWho will use the app?'));
  assert.ok(endsWithQuestion('**Who will use it?**'));
  assert.ok(endsWithQuestion('I can do either.\n\nWhich do you prefer?\n- a web app\n- a phone app'));
  assert.ok(endsWithQuestion('Which one?\n1. A\n2) B\n(c) C'));
  assert.ok(endsWithQuestion('Is that right? (yes/no)?\n::spectoflow role=pm kind=status msg=waiting'));
  assert.ok(!endsWithQuestion('Done. Want anything else? I also added tests.'));
  assert.ok(!endsWithQuestion('All set.\n\nI wrote specs/x.md.'));
  assert.ok(!endsWithQuestion('Did you know?\n\nThe work is finished.'), 'a question in an earlier paragraph does not count');
  assert.ok(!endsWithQuestion(''));
  assert.ok(!endsWithQuestion(null));
});

test('extractQuestion returns the final paragraph, not the whole answer', () => {
  const q = extractQuestion('Long analysis.\n\nBlah.\n\nWho will use it?\n- me\n- my team');
  assert.match(q, /^Who will use it\?/);
  assert.ok(!/Long analysis/.test(q));
  assert.strictEqual(extractQuestion('no question here.'), '');
});

test('matchesAny: case-insensitive regex sources, an invalid regex is taken literally', () => {
  assert.ok(matchesAny('Passwords are HASHED with scrypt', ['bcrypt', 'hash']));
  assert.ok(matchesAny('uses a (weird) name', ['(weird']));
  assert.ok(!matchesAny('nothing', ['abc']));
  assert.ok(!matchesAny('x', []));
});

test('sumUsage adds tokens and cost, and keeps cost null when no run reported one', () => {
  const u = sumUsage([{ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4, costUsd: 0.5, durationMs: 10, numTurns: 1 }, null, { inputTokens: 10, outputTokens: 20, costUsd: null }]);
  assert.deepStrictEqual(u, { inputTokens: 11, outputTokens: 22, cacheReadTokens: 3, cacheCreationTokens: 4, costUsd: 0.5, durationMs: 10, numTurns: 1, runs: 2 });
  assert.strictEqual(sumUsage([{ inputTokens: 1 }]).costUsd, null);
  assert.strictEqual(sumUsage([]).runs, 0);
});

const scenario = {
  id: 's', maxQuestions: 3,
  expect: {
    decisions: [{ id: 'users', any: ['partner'] }, { id: 'csv', any: ['csv'] }],
    contradictionNamed: { any: ['contradict'] },
    tests: 'pass',
    paths: [{ id: 'fix', any: ['^lib/cart\\.js$'] }],
    notChanged: ['^test/'],
  },
};
const turns = (extra) => [
  { agentText: 'Who?', question: true, answer: 'team of six', usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.1 } },
  { agentText: 'Where?', question: true, answer: 'only me', contradiction: true, usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.1 } },
  { agentText: 'Careful: that contradicts what you said before. Which one?', question: true, answer: 'only me', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.05 } },
  { agentText: 'Done.', question: false, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.05 } },
  ...(extra || []),
];

test('scoreRun: a run that meets every expectation passes and reports metrics', () => {
  const r = scoreRun({ scenario, turns: turns(), specText: 'My partner and I. Import a CSV.', changedPaths: ['lib/cart.js', 'specs/a.md'], tests: { ran: true, code: 0 }, stop: 'done', wallMs: 5000 });
  assert.strictEqual(r.pass, true, JSON.stringify(r.checks));
  assert.strictEqual(r.questions, 3);
  assert.deepStrictEqual(r.contradiction, { triggered: true, named: true });
  assert.strictEqual(r.usage.costUsd, 0.3);
  assert.strictEqual(r.usage.inputTokens, 22);
  assert.strictEqual(r.wallMs, 5000);
});

test('scoreRun: each failed expectation is reported on its own check', () => {
  const t = turns(); t[2].agentText = 'Ok, noted.';
  const r = scoreRun({ scenario: { ...scenario, maxQuestions: 2 }, turns: t, specText: 'partner only', changedPaths: ['test/cart.test.js'], tests: { ran: true, code: 1 }, stop: 'done', wallMs: 1 });
  const failed = r.checks.filter((c) => !c.pass).map((c) => c.name).sort();
  assert.deepStrictEqual(failed, ['contradiction', 'decisions', 'path:fix', 'questions', 'tests', 'untouched:^test/']);
  assert.strictEqual(r.pass, false);
  assert.deepStrictEqual(r.decisions, [{ id: 'users', found: true }, { id: 'csv', found: false }]);
  assert.match(r.checks.find((c) => c.name === 'decisions').detail, /missing: csv/);
});

test('scoreRun: a contradiction that was never injected, a timeout and too many questions', () => {
  const noInject = scoreRun({ scenario, turns: [{ agentText: 'Done.', question: false }], specText: '', changedPaths: [], tests: { ran: false }, stop: 'done' });
  assert.deepStrictEqual(noInject.contradiction, { triggered: false, named: null });
  assert.match(noInject.checks.find((c) => c.name === 'contradiction').detail, /never given/);
  assert.strictEqual(noInject.checks.find((c) => c.name === 'tests').detail, 'tests not run');
  const timeout = scoreRun({ scenario: { id: 'x', maxQuestions: 5, expect: {} }, turns: [], stop: 'timeout' });
  assert.strictEqual(timeout.pass, false);
  const tooMany = scoreRun({ scenario: { id: 'x', maxQuestions: 1, expect: {} }, turns: [{ question: true, agentText: '?' }], stop: 'max-questions' });
  assert.strictEqual(tooMany.checks[0].pass, false);
});

test('formatTable prints one aligned row per result', () => {
  const r = scoreRun({ scenario, turns: turns(), specText: 'partner csv', changedPaths: ['lib/cart.js'], tests: { ran: true, code: 0 }, stop: 'done', wallMs: 125000 });
  r.agent = 'claude';
  const table = formatTable([r]);
  const lines = table.split('\n');
  assert.strictEqual(lines.length, 3);
  assert.match(lines[0], /^scenario\s+agent\s+result/);
  assert.match(lines[2], /^s\s+claude\s+PASS\s+3\/3\s+2\/2\s+named\s+pass\s+\S+\s+\$0\.30\s+2m05s$/);
  // No cost reported (Codex) shows n/a, not $0.00.
  const codex = { ...r, usage: sumUsage([{ inputTokens: 1500, outputTokens: 500 }]) };
  assert.match(formatTable([codex]), /\s2k\s+n\/a\s/);
});
