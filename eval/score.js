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
// How many separate questions the closing paragraph puts to the user (lines ending with `?`, option lists apart): more than one
// is "a block of questions", not the one-at-a-time the clarify skill asks for. The dashboard's structured `::spectoflow ask`
// line counts as one.
function looseQuestionCount(text) {
  const body = String(text || '').split('\n').filter((l) => !isSentinel(l) && !/^\s*(```|    )/.test(l)).join('\n');
  return (body.match(/\?(?=[\s*_"'”’)\]>`~.!]|$)/g) || []).length;
}
function questionCount(text) {
  const lines = questionLines(text);
  if (!lines) return 0;
  // A numbered or bulleted line that is itself a question ("1. **Plan:** do you approve?") is a question; an option label is not.
  let n = 0;
  for (const l of lines) n += (l.match(/\?(?=[\s*_"'”’)\]>`~.!]|$)/g) || []).length;
  return n || 1;
}

// A technology put to the user in a message that waits for them (the stack proposal): any of the usual names, or the word itself.
const STACK_RE = /\b(stack|node(?:\.js)?|python|flask|django|fastapi|express|sqlite|postgres(?:ql)?|mysql|docker|framework|laravel|rails|spring|next\.?js|react|vue|svelte|typescript|golang|rust)\b/i;

// ---- the decision ledger -------------------------------------------------------------------------------
// `- D-001 <decision> (source: user|assumption, <date>)` lines under `## Decisions` of the spec. A struck-through line
// (`~~D-002 …~~ → D-005`) is a decision that was replaced: it counts as a revision, not as a live decision.
function ledgerStats(specText) {
  const out = { count: 0, user: 0, assumption: 0, superseded: 0 };
  for (const raw of String(specText || '').split('\n')) {
    const l = raw.trim();
    if (/^[-*]\s*~~\s*D-\d{2,}/.test(l)) { out.superseded++; continue; }
    if (!/^[-*]\s*D-\d{2,}\b/.test(l)) continue;
    out.count++;
    if (/source:\s*user/i.test(l)) out.user++;
    else if (/source:\s*assumption/i.test(l)) out.assumption++;
  }
  return out;
}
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
  if (run.stop === 'budget') add('finished', false, 'the budget was spent before the run finished');
  if (run.stop === 'stalled') add('finished', false, `the agent stopped before the goal, after ${run.nudges || 0} "go on" from the user`);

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

  // The decision ledger the clarify skill keeps in the spec.
  const ledger = ledgerStats(spec);
  if (expect.ledger) add('ledger', ledger.count >= (expect.ledger.min || 1), `${ledger.count} decision(s) (${ledger.user} user, ${ledger.assumption} assumption, ${ledger.superseded} superseded), at least ${expect.ledger.min || 1}`);

  // One question per turn: the clarify turns that put several questions at once.
  const questionTurns = turns.filter((t) => t.question);
  // A turn the simulated user had to recognize as a question (`implicit`: the agent closed with notes after it) is counted on the tail
  // the user read, loosely: every "?" that ends a sentence.
  const asks = (t) => (t.implicit ? looseQuestionCount(t.asked || t.agentText) : questionCount(t.agentText));
  const blockTurns = questionTurns.filter((t) => asks(t) > 1).length;
  if (expect.oneAtATime) add('one-question-at-a-time', blockTurns === 0, blockTurns ? `${blockTurns} of ${questionTurns.length} question turns asked several questions at once` : `${questionTurns.length} question turn(s), each with one`);

  // The stack is proposed to the user (r02): some message that waits for the user's answer names it.
  if (expect.stackProposed) {
    const named = questionTurns.findIndex((t) => STACK_RE.test(String(t.agentText || '')));
    add('stack-proposed', named >= 0, named >= 0 ? `put to the user in question ${named + 1} of ${questionTurns.length}` : `none of the ${questionTurns.length} question turns names the stack`);
  }

  // Delivery, proven by the harness itself (run.delivery comes from eval/run.js: `spectoflow deliver --json` + an HTTP probe).
  const delivery = run.delivery || null;
  if (expect.delivered) {
    const probes = (delivery && delivery.probes) || [];
    const answered = probes.length > 0 && probes.every((p) => p.status >= 200 && p.status < 400);
    add('delivered', !!(delivery && delivery.ok && answered), !delivery ? 'delivery was not checked' : delivery.ok ? (answered ? `healthy at ${delivery.url}` : 'deliver said ok but the app did not answer') : `deliver: ${delivery.code || 'failed'}${delivery.reason ? ' — ' + String(delivery.reason).slice(0, 120) : ''}`);
  }

  const usage = sumUsage(turns.map((t) => t.usage));
  return {
    scenario: scenario.id,
    questions, maxQuestions: scenario.maxQuestions == null ? null : scenario.maxQuestions,
    stop: run.stop || null,
    decisions, contradiction, tests, ledger, blockTurns, nudges: run.nudges || 0,
    delivered: delivery ? { ok: !!delivery.ok, code: delivery.code || null, url: delivery.url || null } : null,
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
  const rows = [['scenario', 'agent', 'result', 'questions', 'decisions', 'ledger', 'contradiction', 'tests', 'delivered', 'tokens', 'cost', 'time']];
  for (const r of results) {
    const d = r.decisions || [];
    rows.push([
      r.scenario, r.agent || '', r.pass ? 'PASS' : 'FAIL',
      `${r.questions}/${r.maxQuestions == null ? '-' : r.maxQuestions}`,
      d.length ? `${d.filter((x) => x.found).length}/${d.length}` : '-',
      r.ledger ? String(r.ledger.count) : '-',
      r.contradiction ? (r.contradiction.named ? 'named' : r.contradiction.triggered ? 'missed' : 'not reached') : '-',
      r.tests && r.tests.ran ? (r.tests.passed ? 'pass' : 'fail') : '-',
      r.delivered ? (r.delivered.ok ? 'yes' : r.delivered.code || 'no') : '-',
      fmtTokens(r.usage), fmtCost(r.usage), fmtTime(r.wallMs),
    ]);
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r, i) => {
    const line = r.map((c, j) => String(c).padEnd(widths[j])).join('  ').trimEnd();
    return i === 0 ? line + '\n' + widths.map((w) => '-'.repeat(w)).join('  ') : line;
  }).join('\n');
}

module.exports = { endsWithQuestion, extractQuestion, questionCount, looseQuestionCount, ledgerStats, matchesAny, sumUsage, scoreRun, formatTable };
