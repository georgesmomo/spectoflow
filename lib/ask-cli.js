'use strict';
/*
 * `spectoflow ask` — a question put to the user in a TERMINAL session is also shown in the dashboard (D93).
 *
 *   spectoflow ask "<question>" --option "Label|one-line description" … [--recommend N] [--multi] [--no-other]
 *                  [--ledger "<topic>"] [--spec specs/x.md] [--kind approval] [--wait [--timeout S]] [--agent <id>] [--json]
 *   spectoflow ask --ask '<the JSON of a ::spectoflow ask line>'      the same fields, as one JSON object
 *   spectoflow ask --answer "<option label or the user's own words>" [--answer …] | --decided      what the user chose
 *   spectoflow ask --wait [--timeout S]      keep waiting for the dashboard's answer to the pending question
 *   spectoflow ask --status | --cancel | --how [--agent <id>]
 *
 * The agent records the question BEFORE it asks (the dashboard shows it), asks it with its own selectable-question tool — or, when it has
 * none, a numbered list — and records the answer AFTER. The first option is the recommended one unless --no-recommend / --recommend N.
 * `--wait` replaces the native prompt: the command blocks until the user answers in the DASHBOARD (or the timeout passes) — only for a user
 * who said they prefer it. Not for a run the dashboard started: that agent prints an `::spectoflow ask` line (lib/ask.js).
 *
 * Exit codes: 0 done · 1 refused or nothing to do · 3 --wait timed out (ask in the terminal instead).
 */
const fs = require('fs');
const path = require('path');
const terminal = require('./terminal-ask');
const adapters = require('./adapters');
const surface = require('./surface');

const VALUE_FLAGS = new Set(['option', 'recommend', 'ledger', 'spec', 'kind', 'timeout', 'agent', 'ask', 'answer', 'role']);

function parse(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('='), name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (VALUE_FLAGS.has(name)) {
        const v = eq > 0 ? a.slice(eq + 1) : (argv[i + 1] !== undefined && !(String(argv[i + 1]).startsWith('--') && name === 'ledger') ? argv[++i] : '');
        (flags[name] = flags[name] || []).push(v);
      } else flags[name] = [true];
    } else pos.push(a);
  }
  return { flags, pos, one: (n) => (flags[n] ? flags[n][flags[n].length - 1] : undefined), has: (n) => n in flags, all: (n) => flags[n] || [] };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What the agent is told to do next, in the words of ITS agent (the registry knows each one's tool).
function nativeLine(agent) {
  const h = adapters.askHint(agent);
  return h
    ? `Ask it now with your own selectable-question tool — ${h.tool}: ${h.how}`
    : 'Ask it now with your own selectable-question tool if you have one (one question, 2-4 options, the recommended one first, an "other" free-text choice); otherwise print it as a numbered list — "1) … (recommended: why)", "2) …", "or tell me something else" — and wait for the user to reply.';
}

async function main(argv, { cwd = process.cwd(), c, out = console.log, env = process.env, sleepFn = sleep } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String };
  const a = parse(argv);
  const json = a.has('json');
  const emit = (obj, text) => out(json ? JSON.stringify(obj, null, 2) : text);
  const root = cwd;
  if (a.has('how')) {
    const id = a.one('agent') && a.one('agent') !== true ? a.one('agent') : surface.detectAgent(env);
    const h = id && adapters.askHint(id);
    const text = h
      ? `${adapters.REGISTRY.find((x) => x.id === id).label}: native selectable questions — ${h.tool}. ${h.how}`
      : 'No native selectable-question tool known for this agent: print a numbered list (1) recommended first, with the reason; the last line "or tell me something else") and wait for the reply.';
    emit({ agent: id || null, tool: h ? h.tool : null, how: h ? h.how : null, surface: surface.of(env) }, text + `\n${surface.line(env)}\nAlways: spectoflow ask "<question>" --option "Label|why" … BEFORE asking, spectoflow ask --answer "<their choice>" AFTER.`);
    return 0;
  }

  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const agent = a.one('agent') || surface.detectAgent(env) || 'agent';

  if (surface.isDashboardRun(env)) {
    emit({ ok: false, refused: 'dashboard-run' }, `${color.y('!')} A person reads this run through the dashboard, not a terminal: do not use spectoflow ask. Put the question on ONE line and stop —\n  ::spectoflow ask {"question":"…","options":[{"label":"…","recommended":true},{"label":"…"}],"ledger":"<topic>"}`);
    return 1;
  }

  if (a.has('status')) {
    const cur = terminal.current(root);
    emit({ pending: cur || null }, cur ? `Pending (${cur.kind}, ${cur.agent}${cur.stepName ? ', ' + cur.stepName : ''}): ${cur.question}${cur.options.length ? '\n' + cur.options.map((o, i) => `  ${i + 1}) ${o.label}${o.recommended ? ' (recommended)' : ''}`).join('\n') : ''}` : 'No question is waiting.');
    return 0;
  }
  if (a.has('cancel')) { const had = terminal.clear(root); emit({ cancelled: had }, had ? `${color.g('✓')} the pending question is withdrawn.` : 'No question was waiting.'); return 0; }

  if (a.has('answer') || a.has('decided')) {
    const r = terminal.answer(root, a.all('answer').filter((x) => x !== true), { decided: a.has('decided') });
    if (r.error) { emit({ ok: false, error: r.error }, `${color.y('!')} ${r.error}`); return 1; }
    emit({ ok: true, answer: r.answer.decided ? null : r.answer.text, decided: !!r.answer.decided, ledger: r.ledger || null },
      `${color.g('✓')} recorded${r.answer.decided ? ': you decide — record your choice in the ledger as an assumption (source: assumption)' : `: ${r.answer.text}`}${r.ledger && r.ledger.id ? `\n  ${r.ledger.id} written to ${r.ledger.spec} — do not write that decision yourself` : (r.record.ledger ? '' : '\n  (not in the decision ledger: add a "D-nnn" line yourself if it settles a decision of the spec)')}`);
    return 0;
  }

  // Record a question (unless this call only keeps waiting for the pending one).
  let rec;
  const wait = a.has('wait');
  const text = a.pos.join(' ').trim();
  if (a.has('ask') || text) {
    let input;
    if (a.has('ask')) {
      try { input = JSON.parse(a.one('ask')); } catch { out(`${color.y('!')} --ask takes ONE JSON object, the fields of an ::spectoflow ask line`); return 1; }
    } else {
      const opts = a.all('option').filter((x) => typeof x === 'string' && x.trim()).map((o) => { const i = o.indexOf('|'); return i > 0 ? { label: o.slice(0, i).trim(), description: o.slice(i + 1).trim() } : { label: o.trim() }; });
      const rec1 = a.has('no-recommend') ? 0 : Number(a.one('recommend')) || (opts.length ? 1 : 0);
      if (rec1 && opts[rec1 - 1]) opts[rec1 - 1].recommended = true;
      input = { question: text, options: opts, multi: a.has('multi'), allowOther: !a.has('no-other'), kind: a.one('kind') };
      if (a.has('ledger')) input.ledger = a.one('ledger') ? a.one('ledger') : true;
      if (a.one('spec')) input.spec = a.one('spec');
      if (a.one('role')) input.role = a.one('role');
    }
    if (a.one('kind') && !input.kind) input.kind = a.one('kind');
    rec = terminal.open(root, input, { agent, waitable: wait });
    if (!rec) { out(`${color.y('!')} no question given: spectoflow ask "<question>" --option "Label|why" …`); return 1; }
    if (!wait) {
      const lines = [`${color.g('✓')} recorded — the dashboard shows ${rec.kind === 'approval' ? 'this validation' : 'this question'} (${rec.options.length ? rec.options.length + ' option' + (rec.options.length > 1 ? 's' : '') : 'free text'}), and says it is answered in the terminal.`,
        nativeLine(agent), `Then, once they answered: spectoflow ask --answer "<the label of the option they chose, or their own words>"   (they said "you decide": spectoflow ask --decided)`];
      emit({ ok: true, id: rec.id, kind: rec.kind, agent, native: adapters.askHint(agent) || null, surface: surface.of(env) }, lines.join('\n'));
      return 0;
    }
  } else if (wait) {
    rec = terminal.current(root);
    if (!rec) { out('No question is waiting: spectoflow ask "<question>" --option … --wait'); return 1; }
    terminal.heartbeat(root, rec.id);
  } else {
    out('Usage: spectoflow ask "<question>" --option "Label|why" … | --answer "<their choice>" | --wait | --status | --cancel | --how   (spectoflow ask --help)');
    return 1;
  }

  // --wait: block until the dashboard's answer (or the timeout).
  const timeout = Math.max(1, Math.min(Number(a.one('timeout')) || 110, 1800)) * 1000;
  if (!json) out(`${color.dim(`waiting for the answer in the dashboard${rec.waitable ? '' : ''} (up to ${Math.round(timeout / 1000)} s)…`)}`);
  const started = Date.now();
  let beat = Date.now();
  for (;;) {
    const p = terminal.poll(root, rec.id);
    if (p.gone) { emit({ ok: false, gone: true }, 'The question was withdrawn or answered elsewhere. Carry on from what the user told you.'); return 1; }
    if (p.answer) {
      const closed = terminal.close(root, p.answer, { via: 'dashboard' });
      const ans = closed.answer || p.answer;
      emit({ ok: true, answer: ans.decided ? null : ans.text, decided: !!ans.decided, via: 'dashboard', ledger: closed.ledger || null },
        `${color.g('✓')} the user answered in the dashboard: ${ans.decided ? 'you decide — choose, and record it in the ledger as an assumption' : ans.text}${closed.ledger && closed.ledger.id ? `\n  ${closed.ledger.id} written to ${closed.ledger.spec}` : ''}`);
      return 0;
    }
    if (Date.now() - started >= timeout) {
      emit({ ok: false, timeout: true, id: rec.id }, `${color.y('!')} no answer in the dashboard after ${Math.round(timeout / 1000)} s. Keep waiting: spectoflow ask --wait   — or ask it in the terminal now (${nativeLine(agent)}), then spectoflow ask --answer "…".`);
      return 3;
    }
    if (Date.now() - beat > 5000) { terminal.heartbeat(root, rec.id); beat = Date.now(); }
    await sleepFn(700);
  }
}

module.exports = { main, parse };
