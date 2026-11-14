'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { endsWithQuestion, extractQuestion, questionCount, looseQuestionCount, ledgerStats, matchesAny, sumUsage, scoreRun, formatTable } = require('../eval/score');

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
  assert.match(lines[2], /^s\s+claude\s+PASS\s+3\/3\s+2\/2\s+0\s+named\s+pass\s+-\s+\S+\s+\$0\.30\s+2m05s$/);
  // No cost reported (Codex) shows n/a, not $0.00.
  const codex = { ...r, usage: sumUsage([{ inputTokens: 1500, outputTokens: 500 }]) };
  assert.match(formatTable([codex]), /\s2k\s+n\/a\s/);
});

test('questionCount: one question per turn, several in a block, an option list is not a question', () => {
  assert.strictEqual(questionCount('I understood X.\nI would say Y, because Z — fine, or different?'), 1);
  assert.strictEqual(questionCount('Which do you prefer?\n- a web app\n- a phone app'), 1);
  assert.strictEqual(questionCount('Questions for you\n1. **Plan:** do you approve the plan?\n2. **Currency:** which one?\n3. **Develop:** may I switch it on?'), 3, 'a numbered list of questions is a block of questions');
  assert.strictEqual(questionCount('Who uses it? And where does it run?'), 2);
  assert.strictEqual(questionCount('Who uses it?\nHow many people?\nOn which devices?'), 3);
  assert.strictEqual(questionCount('Done.'), 0);
});

test('an implicit question (the agent closed with notes) is counted on the tail the user read', () => {
  const text = '**1. Is it OK to update the existing test?** (D-003)\n\n**2. Do you sign off on the spec?** Your approval is the go-ahead.\n\nIf you answer "yes" to both, I move on.';
  assert.strictEqual(looseQuestionCount(text), 2);
  assert.strictEqual(questionCount(text), 0, 'the strict count sees no closing question: that is why the user is asked');
  const sc = { id: 'g', maxQuestions: 9, expect: { oneAtATime: true } };
  const r = scoreRun({ scenario: sc, stop: 'done', specText: '', changedPaths: [], tests: { ran: false }, turns: [{ question: true, implicit: true, asked: text, agentText: text }, { question: true, implicit: true, asked: 'Who uses it? Say yes, or decide.', agentText: 'Who uses it? Say yes, or decide.' }] });
  assert.strictEqual(r.blockTurns, 1);
  assert.strictEqual(r.checks.find((c) => c.name === 'one-question-at-a-time').pass, false);
});

test('ledgerStats counts live decisions by source and the superseded ones apart', () => {
  const spec = ['## Decisions', '- D-001 Web app for the household (source: user, 2026-11-12)', '- ~~D-002 Cents~~ → D-003',
    '- D-003 Decimal euros (source: assumption, 2026-11-12)', 'D-004 not a list item', '* D-005 Phone first (source: user)'].join('\n');
  assert.deepStrictEqual(ledgerStats(spec), { count: 3, user: 2, assumption: 1, superseded: 1 });
  assert.deepStrictEqual(ledgerStats(''), { count: 0, user: 0, assumption: 0, superseded: 0 });
});

test('scoreRun: the stack must be put to the user in a message that waits for their answer', () => {
  const sc = { id: 'g', maxQuestions: 9, expect: { stackProposed: true } };
  const base = { scenario: sc, stop: 'done', specText: '', changedPaths: [], tests: { ran: false } };
  const silent = scoreRun({ ...base, turns: [{ question: true, agentText: 'Who uses it, and on which devices?' }, { question: true, agentText: 'Do you sign off on this spec? It is a shared web app.' }, { question: false, agentText: 'Built with Node.js and SQLite.' }] });
  assert.strictEqual(silent.checks.find((c) => c.name === 'stack-proposed').pass, false, 'naming it only in the final report is not proposing it');
  const asked = scoreRun({ ...base, turns: [{ question: true, agentText: 'Who uses it?' }, { question: true, agentText: 'I would build it with Node.js and SQLite in Docker, because it is light. OK?' }] });
  assert.strictEqual(asked.checks.find((c) => c.name === 'stack-proposed').pass, true);
  assert.match(asked.checks.find((c) => c.name === 'stack-proposed').detail, /question 2 of 2/);
});

test('scoreRun: the ledger, one-question-at-a-time and delivery checks', () => {
  const sc = { id: 'g', maxQuestions: 9, expect: { ledger: { min: 2 }, oneAtATime: true, delivered: true } };
  const base = { scenario: sc, stop: 'done', specText: '- D-001 a (source: user)\n- D-002 b (source: assumption)', changedPaths: [], tests: { ran: false } };
  const good = scoreRun({ ...base, turns: [{ question: true, agentText: 'Who uses it?' }, { question: false, agentText: 'Done.' }],
    delivery: { ok: true, url: 'http://localhost:3000', probes: [{ status: 200 }, { status: 200 }] } });
  assert.strictEqual(good.pass, true, JSON.stringify(good.checks));
  assert.deepStrictEqual(good.ledger, { count: 2, user: 1, assumption: 1, superseded: 0 });
  assert.deepStrictEqual(good.delivered, { ok: true, code: null, url: 'http://localhost:3000' });
  const block = scoreRun({ ...base, turns: [{ question: true, agentText: 'Who uses it? And where does it run?' }], delivery: { ok: true, probes: [{ status: 200 }] } });
  assert.strictEqual(block.checks.find((c) => c.name === 'one-question-at-a-time').pass, false);
  assert.strictEqual(block.blockTurns, 1);
  const thin = scoreRun({ ...base, specText: '- D-001 a (source: user)', turns: [], delivery: { ok: true, probes: [{ status: 200 }] } });
  assert.strictEqual(thin.checks.find((c) => c.name === 'ledger').pass, false);
  // Delivery: not checked, failed with a code, or "ok" while the app does not answer — none passes.
  assert.strictEqual(scoreRun({ ...base, turns: [] }).checks.find((c) => c.name === 'delivered').detail, 'delivery was not checked');
  const failed = scoreRun({ ...base, turns: [], delivery: { ok: false, code: 'health-failed', reason: 'no answer', probes: [] } });
  assert.match(failed.checks.find((c) => c.name === 'delivered').detail, /health-failed/);
  const silent = scoreRun({ ...base, turns: [], delivery: { ok: true, url: 'http://x', probes: [{ status: 502 }] } });
  assert.strictEqual(silent.checks.find((c) => c.name === 'delivered').pass, false);
  // A run stopped by its budget never counts as finished.
  const broke = scoreRun({ scenario: { id: 'x', maxQuestions: 5, expect: {} }, turns: [], stop: 'budget' });
  assert.strictEqual(broke.pass, false);
  assert.match(broke.checks.find((c) => c.name === 'finished').detail, /budget/);
});
