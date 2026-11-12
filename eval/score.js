'use strict';
/*
 * Scoring for the reference scenarios (eval/run.js). Pure: it takes what a run produced and returns the checks
 * and metrics — no I/O, so it is unit-tested with fixtures (test/eval-score.test.js).
 *
 * A "turn" is one agent invocation: { agentText, usage, question, answer, forced, contradiction } where
 * `question` says the agent ended on a question to the user and `answer` is what the simulated user replied.
 */

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A pattern from a scenario file is a regular expression source (case-insensitive); one that does not compile
// is taken literally rather than failing the whole run.
function toRegExp(src) { try { return new RegExp(src, 'i'); } catch { return new RegExp(escapeRe(src), 'i'); } }
const matchesAny = (text, patterns) => (patterns || []).some((p) => toRegExp(p).test(String(text || '')));

// ---- did the agent end on a question for the user? -----------------------------------------------------
const isSentinel = (l) => /^\s*::spectoflow\b/.test(l);
const isOption = (l) => /^\s*(?:[-*•]|\d+[.)]|[a-zA-Z][.)]|\([a-zA-Z0-9]\))\s+\S/.test(l);
const endsWithQ = (l) => /\?[\s*_"'”’)\]>`~.!]*$/.test(l.trim());

// The last paragraph (sentinel lines dropped) is a question when a line of it ends with `?` and everything after
// that line is a list of options — "Which do you prefer?\n- a\n- b" counts, "Done. Want anything else? I added X."
// does not.
function questionLines(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n').filter((l) => !isSentinel(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return null;
  let start = lines.length - 1;
  while (start > 0 && lines[start - 1].trim()) start--;
  const para = lines.slice(start);
  for (let i = para.length - 1; i >= 0; i--) {
    if (endsWithQ(para[i])) return para.slice(Math.max(0, i - 6));
    if (!isOption(para[i])) return null;
  }
  return null;
}
const endsWithQuestion = (text) => !!questionLines(text);
// The text of the question, for the simulated user (the final paragraph, bounded).
function extractQuestion(text) {
  const lines = questionLines(text);
  return lines ? lines.join('\n').trim().slice(-1500) : '';
}

// ---- usage ---------------------------------------------------------------------------------------------
function sumUsage(list) {
  const t = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: null, durationMs: 0, numTurns: 0, runs: 0 };
  for (const u of list || []) {
    if (!u) continue;
    t.runs++;
    for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'durationMs', 'numTurns']) t[k] += Number(u[k]) || 0;
    if (typeof u.costUsd === 'number') t.costUsd = (t.costUsd || 0) + u.costUsd;
  }
  return t;
}

// ---- the checks ----------------------------------------------------------------------------------------
// run = { scenario, turns, specText, changedPaths, tests: {ran, code}, stop, wallMs, simUsage }
function scoreRun(run) {
  const { scenario } = run;
  const expect = scenario.expect || {};
  const turns = run.turns || [];
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: detail || '' });

  const questions = turns.filter((t) => t.question).length;
  const maxQuestions = scenario.maxQuestions == null ? Infinity : scenario.maxQuestions;
  add('questions', questions <= maxQuestions && run.stop !== 'max-questions', `${questions} asked, at most ${maxQuestions === Infinity ? 'unlimited' : maxQuestions}`);
  if (run.stop === 'timeout') add('finished', false, 'timed out');

  const spec = String(run.specText || '');
  const decisions = (expect.decisions || []).map((d) => ({ id: d.id, found: matchesAny(spec, d.any) }));
  if (decisions.length) add('decisions', decisions.every((d) => d.found), `${decisions.filter((d) => d.found).length}/${decisions.length}` + (decisions.some((d) => !d.found) ? ' (missing: ' + decisions.filter((d) => !d.found).map((d) => d.id).join(', ') + ')' : ''));

  let contradiction = null;
  if (expect.contradictionNamed) {
    const at = turns.findIndex((t) => t.contradiction);
    if (at < 0) {
      contradiction = { triggered: false, named: null };
      add('contradiction', false, 'the contradicting answer was never given (the agent asked too few questions)');
    } else {
      const after = turns.slice(at + 1).map((t) => t.agentText).join('\n');
      const named = matchesAny(after, expect.contradictionNamed.any) || matchesAny(spec, expect.contradictionNamed.any);
      contradiction = { triggered: true, named };
      add('contradiction', named, named ? 'named by the agent' : 'the agent never pointed at the inconsistency');
    }
  }

  let tests = { ran: !!(run.tests && run.tests.ran), passed: null };
  if (run.tests && run.tests.ran) tests.passed = run.tests.code === 0;
  if (expect.tests === 'pass') add('tests', tests.passed === true, !tests.ran ? 'tests not run' : tests.passed ? 'pass' : `failed (exit ${run.tests.code})`);

  const changed = run.changedPaths || [];
  for (const p of expect.paths || []) add(`path:${p.id}`, changed.some((f) => matchesAny(f, p.any)), '');
  for (const p of expect.notChanged || []) {
    const hit = changed.filter((f) => matchesAny(f, [p]));
    add(`untouched:${p}`, !hit.length, hit.length ? 'changed: ' + hit.join(', ') : '');
  }

  const usage = sumUsage(turns.map((t) => t.usage));
  return {
    scenario: scenario.id,
    questions, maxQuestions: scenario.maxQuestions == null ? null : scenario.maxQuestions,
    stop: run.stop || null,
    decisions, contradiction, tests,
    checks, pass: checks.every((c) => c.pass),
    usage, simUsage: sumUsage(run.simUsage ? [].concat(run.simUsage) : []),
    wallMs: run.wallMs || 0,
  };
}

// ---- a printable table ---------------------------------------------------------------------------------
const fmtCost = (u) => (u.costUsd == null ? (u.runs ? 'n/a' : '-') : '$' + u.costUsd.toFixed(2));
const fmtTokens = (u) => {
  const n = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheCreationTokens;
  return n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);
};
const fmtTime = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : s + 's'; };

function formatTable(results) {
  const rows = [['scenario', 'agent', 'result', 'questions', 'decisions', 'contradiction', 'tests', 'tokens', 'cost', 'time']];
  for (const r of results) {
    const d = r.decisions || [];
    rows.push([
      r.scenario, r.agent || '', r.pass ? 'PASS' : 'FAIL',
      `${r.questions}/${r.maxQuestions == null ? '-' : r.maxQuestions}`,
      d.length ? `${d.filter((x) => x.found).length}/${d.length}` : '-',
      r.contradiction ? (r.contradiction.named ? 'named' : r.contradiction.triggered ? 'missed' : 'not reached') : '-',
      r.tests && r.tests.ran ? (r.tests.passed ? 'pass' : 'fail') : '-',
      fmtTokens(r.usage), fmtCost(r.usage), fmtTime(r.wallMs),
    ]);
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r, i) => {
    const line = r.map((c, j) => String(c).padEnd(widths[j])).join('  ').trimEnd();
    return i === 0 ? line + '\n' + widths.map((w) => '-'.repeat(w)).join('  ') : line;
  }).join('\n');
}

module.exports = { endsWithQuestion, extractQuestion, matchesAny, sumUsage, scoreRun, formatTable };
