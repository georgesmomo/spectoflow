'use strict';
/*
 * `spectoflow next` / `done` / `flow …` — the flow engine for an agent working in its own session, no dashboard
 * needed (docs/refonte-1.0-plan.md, phase 3). The agent calls `next` to learn which steps to do now (with their skill,
 * persona and a brief of what the steps before reported), does them, reports each with `done`, and calls `next`
 * again — until the run is done. The same run lives in .spectoflow/runs/, so the dashboard shows it and a session
 * that ends midway resumes it. Text output is for the agent to read; `--json` is for scripts.
 *
 *   spectoflow next [--task <id>] [--request "<text>"] [--facts size=quick,type=bugfix,touches=auth|payment] [--from <step>] [--by claude-code --model <id>] [--json]
 *   spectoflow done <step> [--summary "<text>"] [--artifact <path>]… [--reject "<reason>"] [--tokens N] [--usd X] [--json]
 *   spectoflow flow status|resume|abort|log [--json]      spectoflow flow approve <step> [--deny]
 *   spectoflow flow skip <step> [--note "…"]               the user turned one step down for this run: skipped, the run goes on
 *   spectoflow flow add-step "<Name>" --reason "<why this run needs it>" [--after <step>|--before <step>] [--cap <capability>] [--skill <skill>] [--keep] [--json]
 *                                                        a step the workflow does not have, added to THIS run (D96b) — only when the request really needs it
 *
 * With no supervising process, governance is enforced at the two moments spectoflow is called (lib/flow/agent-guard.js, D88): `next`
 * refuses when the day / task budget is spent and will not hand out a step behind a policy gate; `done` refuses a step that wrote a
 * forbidden path or changed more files than the policy allows; approving a policy gate or sign-off needs a person: a terminal of their
 * own, or the dashboard's Approve button. A shell an agent runs has no terminal — and neither has a `!` command typed inside Claude Code
 * or Codex (measured in both, D90) — so those are refused; `next` tells the agent exactly what to relay to the user.
 */
const fs = require('fs');
const path = require('path');
const flow = require('./index');
const guard = require('./agent-guard');
const announce = require('./announce');
const tasksLib = require('../tasks');
const who = require('./who');
const follow = require('../follow');
const surface = require('../surface');
const modelsLib = require('../models');
const storeLib = require('../store');
const terminalAsk = require('../terminal-ask');

const VALUE_FLAGS = new Set(['from', 'summary', 'artifact', 'reject', 'task', 'request', 'facts', 'run', 'limit', 'note', 'tokens', 'usd', 'by', 'model', 'reason', 'after', 'before', 'cap', 'skill']);
const RUN_NOW = ['running'];

function parseArgs(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (VALUE_FLAGS.has(name)) {
        const v = eq > 0 ? a.slice(eq + 1) : (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--') ? argv[++i] : '');
        (flags[name] = flags[name] || []).push(v);
      } else flags[name] = [true];
    } else pos.push(a);
  }
  return { flags, pos, one: (n) => (flags[n] ? flags[n][flags[n].length - 1] : undefined), has: (n) => n in flags, all: (n) => flags[n] || [] };
}

// Ask on the terminal; no terminal (an agent's shell, a pipe, CI) = no approval. (Same rule as `spectoflow deliver` for a gated target.)
async function ttyApprove(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(`\n  ${question} [y/N] `, resolve));
  rl.close();
  return /^y(es)?$/i.test(String(answer).trim());
}

// What the user must do to approve a step themselves — the words `next` hands the agent to relay. A second terminal window works
// (it is a real terminal); a `!` command typed inside Claude Code or Codex does not (no terminal there either); the dashboard does.
const shellQuote = (p) => (/^[\w@%+=:,./~-]+$/.test(p) ? p : `"${p.replace(/(["$`\\])/g, '\\$1')}"`);
const approveCommand = (root, id) => `cd ${shellQuote(root)} && spectoflow flow approve ${id}`;
// The block `next` / `done` print for an agent: what to say to the user (verbatim), and not to approve itself.
function approvalLines(root, id, sentence) {
  return [
    '      Tell the user, in these words, then wait. Do not start the step and do not run flow approve yourself (an agent shell is refused):',
    `        "${sentence}`,
    '         - in the dashboard: spectoflow dashboard, then the Approve button (Workflow tab or chat panel), or',
    `         - in a terminal of your own — a second window, not this chat (a "!" command here has no terminal): ${approveCommand(root, id)}`,
    '         Then tell me, and I\'ll carry on."',
    '      When they say they approved: spectoflow next',
  ];
}

// `approve`: how a policy approval is asked (default: a terminal prompt) — tests inject one.
function main(argv, { cwd = process.cwd(), c, out = console.log, approve = ttyApprove } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String, amber: String };
  return run(argv, cwd, color, out, approve).then((code) => code || 0, (e) => {
    out(`${color.y('!')} ${e.message}`);
    return e && e.status === 404 ? 2 : 1;
  });
}

async function run(argv, root, c, out, askUser) {
  const cmd = argv[0];
  const a = parseArgs(argv.slice(cmd === 'flow' ? 2 : 1));
  const json = a.has('json');
  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const emit = (obj, text) => out(json ? JSON.stringify(obj, null, 2) : text);
  const sub = cmd === 'flow' ? argv[1] : cmd;
  if (sub === 'next') return next(root, a, c, emit, json);
  if (sub === 'done') return done(root, a, c, emit, json);
  if (cmd === 'flow') {
    if (sub === 'status') return status(root, a, c, emit);
    if (sub === 'resume') return resume(root, a, c, emit, json);
    if (sub === 'abort') return abort(root, a, c, emit);
    if (sub === 'approve') return approve(root, a, c, emit, askUser);
    if (sub === 'skip') return skipStep(root, a, c, emit);
    if (sub === 'add-step') return addStepCmd(root, a, c, emit);
    if (sub === 'log') return logCmd(root, a, c, emit);
  }
  out(`Usage: spectoflow next | done <step> | flow status|resume|abort|approve <step>|skip <step>|add-step "<Name>" --reason "…"|log   (spectoflow flow --help)`);
  return 1;
}

// ---- helpers ------------------------------------------------------------------------------------------------------

// The run a command is about: --run <id>, else the unfinished one (agent first), else — for read-only commands — the newest.
function pick(root, a, { anyDriver = false, latest = false } = {}) {
  const id = a.one('run');
  if (id) return flow.load(root, id);
  const s = flow.active(root, 'agent') || (anyDriver ? flow.active(root) : null) || (latest ? flow.runs.latest(root) : null);
  return s ? flow.load(root, s.id) : null;
}
const icon = { done: '✓', running: '▶', pending: '○', skipped: '↷', awaiting_approval: '⏸', awaiting_answer: '?', failed: '✗', blocked: '■' };
const gateText = (g) => (g === 'policy' ? 'policy gate — explicit approval is needed in every mode (yolo included)' : 'the user validates before this step starts');
const facts = (f) => Object.entries(f || {}).map(([k, v]) => `${k}=${Array.isArray(v) ? (v.join('|') || 'none') : v}`).join(' ');

// The model config.json → models picks for a step (D97a), for the agent whose shell this is → { agent, id, source } or null.
function stepModel(root, s) {
  try {
    const cfg = storeLib.readConfig(root);
    const agent = surface.detectAgent() || cfg.agent || 'claude';
    const m = modelsLib.effective(cfg, agent, { persona: s.agent, step: s.id });
    return m ? { agent, ...m } : null;
  } catch { return null; }
}

function describeStep(s, id, c) {
  const lines = [];
  const who = s.agent ? `agent ${c.bold(s.agent)}${s.agentFile ? ` (${s.agentFile})` : ''}` : (s.unresolved ? c.y(s.unresolved) : 'no agent resolved');
  const free = s.added && !s.cap && !s.skill && !s.agent;
  lines.push(`  [${c.cy(s.id)}] ${c.bold(s.name)} — ${free ? 'a free step: no persona, no skill — do it with your own judgment' : who}${s.skillFile ? ` · skill ${s.skillFile}` : ''}`);
  if (s.added) lines.push(`      ${c.dim(`added to this run${s.added.by && s.added.by.label ? ' by ' + s.added.by.label : ''}: ${s.added.reason}`)}`);
  const tags = [s.required ? 'required' : null, s.check ? `verified by code: check:${s.check}` : null, s.onReject ? `a negative verdict goes back to ${s.onReject} (loop ${s.loops}/${s.max})` : null, s.profile ? `profile:${s.profile}` : null].filter(Boolean);
  if (tags.length) lines.push(`      ${c.dim(tags.join(' · '))}`);
  if (s.feedback) lines.push(`      ${c.y('sent back')}: ${s.feedback}`);
  return lines;
}

// Tasks waiting for the user's check (D95b): the agent tells them where, and what to say.
function validateLines(root, c) {
  const wait = tasksLib.list(root).filter((t) => t.status === 'to_validate');
  if (!wait.length) return [];
  const first = wait[0].id;
  return ['', c.bold('Tell the user, in one line:'), `  "${wait.length} task${wait.length > 1 ? 's are' : ' is'} waiting for your check in the dashboard (Board → Validate / Send back), or say 'validate ${first}'."`,
    c.dim(`  If they say so here: spectoflow task done ${first} --confirmed --by user   (they send one back: spectoflow task todo ${first} --note "<their comment>" --by user)`)];
}

// What to tell the user about a step added during the run (D96b).
const addedSentence = (x) => `I added a step to this run: ${x.name} — ${String(x.reason).replace(/[.\s]+$/, '')}.`;

// Steps switched on after their place in the run had passed (D97d). A design step waits for the next request; a check / build step is a CATCH-UP.
const lateSentence = (x) => `${x.name} was switched on after its place in this run had passed, so it will run with your next request, not now.`;
const catchUpSentence = (x) => `${x.name} was switched on after the run had moved on: I'm running it now as a catch-up, for the code as it is${x.after && x.after.length ? ` (${x.after.join(', ')} ran before it was switched on and ${x.after.length > 1 ? 'are' : 'is'} not repeated)` : ''}.`;
const catchUpRunSentence = (names) => `${names.join(', ')} ${names.length > 1 ? 'were' : 'was'} switched on after the last run: running ${names.length > 1 ? 'them' : 'it'} now as a catch-up, for the current code.`;
const redeliverSentence = (x) => `${x.name} already ran before ${x.because.join(', ')} ${x.because.length > 1 ? 'were' : 'was'} switched on. If the catch-up changed the code, offer the user a new delivery (not automatic): spectoflow deliver.`;
function lateOf(state) {
  return state.order.filter((id) => { const n = state.nodes[id]; return n.state === 'skipped' && n.skip && n.skip.code === 'enabled-late' && !n.skip.told; }).map((id) => ({ step: id, name: state.nodes[id].name }));
}
function catchUpOf(state) {
  return state.order.filter((id) => { const n = state.nodes[id]; return n.catchUp && ['pending', 'running', 'awaiting_approval', 'awaiting_answer'].includes(n.state); }).map((id) => ({
    step: id, name: state.nodes[id].name, after: state.order.filter((k) => state.nodes[k].state === 'done' && (state.nodes[k].staleAfter || []).includes(id)).map((k) => state.nodes[k].name),
  }));
}

function renderNext(root, state, ctx, c) {
  const v = flow.view(root, state);
  const lines = [];
  lines.push(`${c.amber('spectoflow')} · run ${state.runId} · ${v.status}${state.task ? ` · task ${state.task}` : ''}${state.request ? ` · ${state.request.slice(0, 100)}` : ''}`);
  lines.push(c.dim(`facts: ${facts(state.facts)}${state.strict ? ' · strict' : ''}`));
  // Which facts were defaults (nobody gave them) and what the request hints at: the agent corrects with `next --facts` (D91).
  if (ctx.assumed && ctx.assumed.length) lines.push(c.dim(`assumed (not given): ${ctx.assumed.map((x) => `${x.fact}=${x.value} (${x.why})`).join(', ')} — wrong? spectoflow next --facts size=…,type=…,touches=…,target=… re-plans the run`));
  for (const h of (ctx.hints || [])) lines.push(c.y(`hint: ${h}`));
  if (ctx.unknownFacts && ctx.unknownFacts.length) lines.push(c.y(`ignored unknown fact(s): ${ctx.unknownFacts.join(', ')} (known: size, type, touches, target, rigor, mode)`));
  for (const w of state.warnings || []) lines.push(c.y(`warning: ${w}`));
  if (ctx.linked) lines.push(...linkedLines(ctx.linked, state.status === 'done', c));
  if (ctx.ignoredText) lines.push(c.y(`a run is already in progress — "${ctx.ignoredText.slice(0, 80)}" was not taken as a new request. To start another: spectoflow flow abort, then spectoflow next "…".`));
  if (ctx.synced && ctx.synced.length) {
    lines.push('', c.bold('workflow.md changed during the run — tell the user in one plain line:'));
    for (const e of ctx.synced) { const st = v.steps.find((x) => x.id === e.node); lines.push(`  ${e.note.startsWith('enabled') ? '+' : '-'} ${st ? st.name : e.node} — ${e.note}`); }
  }
  if (ctx.added && ctx.added.length) {
    lines.push('', c.bold('A step was added to this run — tell the user in one plain line (what it is and why), then do it like the others:'));
    for (const x of ctx.added) lines.push(`  + "${addedSentence(x)}"`);
  }
  if (ctx.catchUpRun && ctx.catchUpRun.length) {
    lines.push('', c.bold('A catch-up run — tell the user in one plain line, then do the step like the others:'), `  + "${catchUpRunSentence(ctx.catchUpRun)}"`);
  } else if (ctx.catchUps && ctx.catchUps.length) {
    lines.push('', c.bold('Catch-up — tell the user in one plain line, then do the step like the others:'));
    for (const x of ctx.catchUps) lines.push(`  + "${catchUpSentence(x)}"`);
  }
  if (ctx.late && ctx.late.length) {
    lines.push('', c.bold('Switched on too late for this run — tell the user in one plain line (said once):'));
    for (const x of ctx.late) lines.push(`  ↷ "${lateSentence(x)}"`);
  }
  if (ctx.redeliver && ctx.redeliver.length) {
    lines.push('', c.bold('A new delivery? You decide (never automatic):'));
    for (const x of ctx.redeliver) lines.push(`  ⟳ ${redeliverSentence(x)}`);
  }
  if (ctx.prepared && (ctx.prepared.enabled.length || ctx.prepared.installed.length)) {
    lines.push('', c.bold('Switched on for this request — tell the user in one plain line (what it means for them, not the module or step names), no question:'));
    if (ctx.prepared.installed.length) lines.push(`  + installed the ${ctx.prepared.installed.join(', ')} module (markdown files only: an agent persona and a skill)`);
    for (const n of ctx.prepared.enabled) { const st = v.steps.find((x) => x.name === n); lines.push(`  + ${n} — off in workflow.md, but this request calls for it${st && st.when ? ` (${st.when})` : ''}`); }
  }
  const skipped = v.steps.filter((s) => s.state === 'skipped' && s.skipCode === 'when');
  // What will not run, as ONE plain sentence for the user (D90): the agent relays it as it is, it does not have to compose one.
  const skipNote = announce.announcement(root, state, { factDriven: flow.FACT_DRIVEN });
  if (ctx.announce && skipNote.line) {
    lines.push('', c.bold('Tell the user, in one line, before the first step:'), `  "${skipNote.line}"`);
  }
  // Off in workflow.md although the facts call for it, and nothing was allowed to switch it on: the user decides.
  const wanted = v.steps.filter((s) => s.state === 'skipped' && s.skipCode === 'disabled' && s.skipWanted && flow.FACT_DRIVEN.has(s.id));
  if (ctx.announce && wanted.length) {
    lines.push('', c.bold('Off, but this request calls for it — ask the user (their workflow review is done and workflowAutoEnable is off):'));
    for (const s of wanted) lines.push(`  ⏸ ${s.name} — switched off in workflow.md; if they agree: spectoflow workflow enable "${s.name}" (this run picks it up on the next spectoflow next)`);
  }
  if (ctx.tasksStarted && ctx.tasksStarted.length) {
    const q = ctx.tasksQueued || [];
    lines.push('', c.dim(`task${ctx.tasksStarted.length > 1 ? 's' : ''} ${ctx.tasksStarted.join(', ')} ${ctx.tasksStarted.length > 1 ? 'are' : 'is'} now "in progress" on the dashboard (at most ${tasksLib.maxParallel(root)} at a time — config maxParallelTasks). Work task by task: build it, then spectoflow task finish <id> --note "<what was done; what to check>" (it goes to "to validate", or done in autopilot / yolo), which names the next one to start${q.length ? `; still to do: ${q.join(', ')}` : ''}. An unfinished one goes back to to do when the step is done.`));
  }
  // Tasks the user sent back with a comment (D95b): fix those first.
  const back = tasksLib.sentBack(root);
  if (back.length) {
    lines.push('', c.bold(`The user sent ${back.length > 1 ? back.length + ' tasks' : 'a task'} back — fix ${back.length > 1 ? 'them' : 'it'} first (spectoflow task start <id>, then finish with a note):`));
    for (const b of back) lines.push(`  ↩ ${b.id} ${b.title} — "${b.note || 'no comment'}"`);
  }
  const running = v.steps.filter((s) => s.state === 'running');
  const waiting = v.steps.filter((s) => s.state === 'awaiting_approval');
  if (running.length) {
    lines.push('', c.dim(surface.line()));
    lines.push('', c.bold(running.length > 1 ? 'Steps to do now (independent: any order, or in parallel):' : 'Step to do now:'));
    for (const s of running) {
      lines.push(...describeStep(s, s.id, c));
      // A model chosen for this persona or step (not the plain project default, which the session already follows): say it, so a sub-agent can use it.
      const sm = stepModel(root, s);
      if (sm && sm.source !== 'models.default') lines.push(`      ${c.dim(`Model for this step: ${sm.id} (from ${sm.source}) — if you can pick a model for this work (a sub-agent, a fresh session), use it; otherwise carry on.`)}`);
      const b = flow.engine.brief(state, s.id);
      if (b.done) lines.push('      brief — what the steps before reported:', ...b.done.split('\n').map((l) => `        ${l}`));
      if (b.answers.length) lines.push('      the user answered:', ...b.answers.map((x) => `        - ${x.question || 'question'} → ${x.answer}`));
      lines.push(`      when finished: spectoflow done ${s.id} --summary "<what you did and decided>" [--artifact <path>]   ${c.dim('(a negative verdict: --reject "<why>")')}`);
    }
  }
  if (waiting.length) {
    lines.push('', c.bold('Waiting for the user:'));
    for (const s of waiting) {
      lines.push(...describeStep(s, s.id, c));
      if (s.gate === 'policy' && s.stage !== 'signoff') {
        // A policy gate (D88): not handed out, and not the agent's to approve — a person does it, in a terminal of their own or in the dashboard.
        const why = String(s.reason || '').replace(/^policy gate:?\s*/, '');
        lines.push(`      ${c.y('⛔')} gate: ${gateText(s.gate)}${why ? ` — ${why}` : ''}. This step is NOT handed out.`,
          ...approvalLines(root, s.id, `${s.name} needs your approval (policy${why ? ': ' + why : ''}). Approve it yourself, either way:`));
      } else if (s.stage === 'signoff') {
        lines.push(`      sign-off: ${gateText('policy')}${s.reason ? ` — ${s.reason}` : ''}.`,
          ...approvalLines(root, s.id, `${s.name} needs your sign-off (policy${s.reason ? ': ' + s.reason : ''}). Sign it off yourself, either way:`));
      } else {
        // A run the dashboard started cannot run `flow approve` at all (its permission profile denies it, D97b): the person clicks Approve on the card.
        if (surface.isDashboardRun()) lines.push(`      gate: ${gateText(s.gate)}. Ask them in the chat; they approve with the Approve button on the dashboard (the card in the chat or the Workflow tab) — \`flow approve\` is not available to you here. Then wait: spectoflow next carries on once it is approved.`);
        else lines.push(`      gate: ${gateText(s.gate)}. Ask them; if they agree run: spectoflow flow approve ${s.id}   ${c.dim('(refused: spectoflow flow approve ' + s.id + ' --deny)')}`);
      }
    }
  }
  if (state.status === 'done' || !running.some((s) => s.cap === 'implementation')) lines.push(...validateLines(root, c));
  if (state.status === 'done') lines.push('', c.g('✓ All steps are done — the run is complete.'));
  else if (state.status === 'blocked') {
    const b = v.steps.find((s) => s.state === 'blocked');
    lines.push('', c.y(`■ BLOCKED: ${b ? `${b.name} — ${b.reason}` : 'a step is blocked'}`), `  Tell the user. ${c.bold('spectoflow flow resume')} tries again with a fresh loop budget; ${c.bold('spectoflow flow abort')} ends the run.`);
  } else if (['failed', 'paused', 'interrupted', 'cancelled'].includes(state.status)) {
    lines.push('', c.y(`The run is ${state.status}.`), `  ${state.status === 'cancelled' ? 'Start a new one with spectoflow next --request "…".' : `${c.bold('spectoflow flow resume')} continues it (done steps are not repeated); ${c.bold('spectoflow flow abort')} ends it.`}`);
  } else if (!running.length && !waiting.length) lines.push('', c.dim('Nothing is ready: steps are waiting on others. spectoflow flow status shows where.'));
  return { text: lines.join('\n'), view: v, skipped, skipNote, running, waiting };
}

// Working in a git worktree of its own (Claude Code's auto mode makes one): the user's checkout does not have the work until it is merged back (D94).
function linkedLines(l, finished, c) {
  const into = l.mainBranch ? `${l.mainBranch}` : 'the project\'s branch';
  return ['', c.bold(finished ? 'The run is done — bring the work back to the user\'s project NOW:' : 'You are working in a git worktree (an isolated copy of the project) — tell the user so, in one plain line:'),
    `  "I'm working in an isolated copy of your project (branch ${l.branch || 'detached'}). It will come back into your project when it is merged."`,
    `  The user's project (${l.main || 'the main checkout'}) does not have this work until then. Bring it back before Deliver and at the end of the run: ${c.bold('spectoflow bring')} (merges it into ${into}) —`,
    '  in autopilot / yolo do it yourself; otherwise ask first, or the user clicks "Bring the work into my project" in the dashboard. Never leave their project silently empty.'];
}

// ---- next ----------------------------------------------------------------------------------------------------------

async function next(root, a, c, emit, json) {
  const factsArg = a.one('facts');
  // `spectoflow next "add a CSV export"`: the text without --request is the request, when no run is in progress (D95a).
  const positional = a.pos.length ? a.pos.join(' ').trim() : '';
  const requestArg = a.one('request') || (positional && !flow.active(root, 'agent') ? positional : undefined);
  try { terminalAsk.clear(root); } catch { /* a question left in the dashboard is not worth a failed next */ } // the agent moved on: a question nobody closed stops showing
  let rec = flow.active(root, 'agent'), state, started = null, synced = [], ignoredText = '';
  // Budget (D88): nothing is handed out once the day / task ceiling is reached by what was recorded. A person raises it, an agent does not
  // (a change to config.json's budgets is flagged by `done`).
  if (rec || requestArg || a.one('task') || flow.catchup.pending(root)) {
    const taskKey = rec ? (flow.load(root, rec.id).task || null) : (a.one('task') || null);
    const blocked = guard.budgetBlock(root, { task: taskKey });
    if (blocked) {
      if (rec) { try { flow.runs.append(root, rec.id, [{ type: 'budget-exceeded', note: blocked.message }]); } catch { /* the refusal stands without a log line */ } }
      emit({ ok: false, refused: 'budget-exceeded', ...blocked, run: rec ? rec.id : null },
        `${c.y('⛔')} ${c.bold('budget-exceeded')}: ${blocked.message}.\n  No step is handed out. Tell the user: only a person raises the budgets (.spectoflow/config.json → budgets, or the Costs tab) or waits for the next day — then run spectoflow next again.`);
      return 1;
    }
  }
  if (rec) {
    state = flow.load(root, rec.id);
    const task = a.one('task');
    if (task && state.task !== task) throw new flow.FlowError(`a run for ${state.task ? 'task ' + state.task : 'another request'} is in progress (${state.runId}) — finish it, or: spectoflow flow abort`, 409);
    if (factsArg) {
      const unknown = flow.expr.normalizeFacts(factsArg).unknown;
      const rp = flow.replan(root, state.runId, flow.expr.parseFactsArg(factsArg));
      state = rp.state;
      started = { unknownFacts: unknown, replanned: true, prepared: rp.prepared };
    } else {
      // The run follows workflow.md: a step the owner switched on (or off) since the last `next` joins (or leaves) it.
      const sy = flow.sync(root, state.runId);
      state = sy.state;
      synced = sy.events.filter((e) => e.type === 'workflow-synced');
    }
    if (positional && !a.one('request')) ignoredText = positional;
  } else {
    const other = flow.active(root, 'dashboard');
    if (other && ['running', 'awaiting_approval', 'awaiting_answer'].includes(other.status)) throw new flow.FlowError(`the dashboard is running a flow (${other.id}) — wait for it, or: spectoflow flow abort --run ${other.id}`, 409);
    const request = requestArg, task = a.one('task');
    // No request: a step switched on after the last run finished (end-to-end tests, say) starts a catch-up run by itself (D97d).
    const cu = !request && !task ? flow.startCatchUp(root) : null;
    if (cu) { state = cu.state; started = { unknownFacts: [], prepared: null, assumed: [], hints: [], catchUpRun: cu.steps }; }
    else {
      if (!request && !task) throw new flow.FlowError('no run in progress — start one with spectoflow next "<what the user asked>" (or --request) [--task T-012] [--facts size=…,type=…,touches=…]');
      const graph = require('../store').readWorkflowGraph(root);
      if (!graph.errors.length && !graph.nodes.some((n) => n.enabled)) throw new flow.FlowError('no step is enabled in .spectoflow/workflow.md');
      started = flow.startRun(root, { request, task, facts: factsArg, from: a.one('from'), driver: 'agent' });
      started.announce = true;
      state = started.state;
    }
  }
  // Who does the work (D94): said once with --by / --model, kept on the run, shown in the dashboard.
  const by = (a.one('by') || a.one('model')) ? who.fromFlags(a) : (state.by || who.fromFlags(a));
  if (by && JSON.stringify(by) !== JSON.stringify(state.by || null)) state = flow.setBy(root, state.runId, by).state;
  const tasksStarted = [], tasksQueued = [];
  // Begin every step that is ready: it starts (with a snapshot of the folder, for `done` to compare with) or — behind a gate — waits for approval.
  for (let n = 0; n < 50; n++) {
    const nx = flow.engine.next(state);
    const r = nx.ready[0];
    if (!r) break;
    const begun = flow.begin(root, state.runId, r.id, { by });
    state = begun.state;
    if (begun.tasks && begun.tasks.started.length) tasksStarted.push(...begun.tasks.started);
    if (begun.tasks && begun.tasks.queued) tasksQueued.push(...begun.tasks.queued);
    if (!begun.awaiting) guard.takeBase(root, state, r.id);
  }
  const linked = follow.linkedInfo(root);
  const added = state.order.filter((id) => state.nodes[id].added && !state.nodes[id].added.told).map((id) => ({ step: id, name: state.nodes[id].name, reason: state.nodes[id].added.reason, by: state.nodes[id].added.by || null }));
  const late = lateOf(state);
  const catchUps = started && started.catchUpRun ? [] : catchUpOf(state);
  const redeliver = flow.catchup.redeliver(root, state);
  const r = renderNext(root, state, { added, late, catchUps, redeliver, catchUpRun: started && started.catchUpRun, unknownFacts: started && started.unknownFacts, announce: !!(started && !started.catchUpRun), prepared: started && started.prepared, assumed: started && started.assumed, hints: started && started.hints, tasksStarted, tasksQueued, linked, synced, ignoredText }, c);
  // A policy gate holds a step back: the agent is told to ask the user and gets a non-zero exit when nothing else can proceed.
  const gated = r.waiting.filter((s) => s.gate === 'policy' && s.stage !== 'signoff');
  emit({
    run: r.view, surface: surface.of(), ready: r.running.map((s) => s.id), awaiting: r.waiting.map((s) => s.id), done: state.status === 'done', status: state.status,
    announce: started ? r.skipped.map((s) => `${s.name} — ${s.reason}`) : [],
    // The sentence to relay (null when nothing is skipped or the run was already announced) and the steps behind it.
    announcement: started ? r.skipNote.line : null, announcementItems: started ? r.skipNote.items.map((i) => ({ step: i.id, code: i.code, why: i.why })) : [],
    unknownFacts: (started && started.unknownFacts) || [],
    ...(linked ? { worktree: { branch: linked.branch, main: linked.main, mainBranch: linked.mainBranch, bring: 'spectoflow bring' } } : {}),
    ...(by ? { by } : {}),
    assumed: (started && started.assumed) || [], hints: (started && started.hints) || [],
    ...(started && started.prepared ? { switchedOn: started.prepared } : {}),
    ...(added.length ? { addedSteps: added.map((x) => ({ ...x, say: addedSentence(x) })) } : {}),
    ...(started && started.catchUpRun ? { catchUp: { run: true, steps: started.catchUpRun, say: catchUpRunSentence(started.catchUpRun) } } : (catchUps.length ? { catchUp: { run: false, steps: catchUps.map((x) => x.step), items: catchUps.map((x) => ({ ...x, say: catchUpSentence(x) })) } } : {})),
    ...(late.length ? { enabledLate: late.map((x) => ({ ...x, say: lateSentence(x) })) } : {}),
    ...(redeliver.length ? { redeliver: redeliver.map((x) => ({ ...x, say: redeliverSentence(x), command: 'spectoflow deliver' })) } : {}),
    ...(synced.length ? { workflowChanged: synced.map((e) => ({ step: e.node, change: e.note })) } : {}),
    ...(tasksStarted.length ? { tasksStarted, tasksQueued, maxParallelTasks: tasksLib.maxParallel(root) } : {}),
    ...(tasksLib.sentBack(root).length ? { sentBack: tasksLib.sentBack(root) } : {}),
    ...(tasksLib.list(root).some((t) => t.status === 'to_validate') ? { toValidate: tasksLib.list(root).filter((t) => t.status === 'to_validate').map((t) => t.id) } : {}),
    ...(started ? { offButWanted: r.view.steps.filter((s) => s.state === 'skipped' && s.skipCode === 'disabled' && s.skipWanted && flow.FACT_DRIVEN.has(s.id)).map((s) => s.name) } : {}),
    briefs: Object.fromEntries(r.running.map((s) => [s.id, flow.engine.brief(state, s.id)])),
    // The model config.json → models picks for each step handed out (D97a): { step: { agent, id, source } } — only the steps that have one.
    ...(() => { const mm = Object.fromEntries(r.running.map((s) => [s.id, stepModel(root, s)]).filter((x) => x[1])); return Object.keys(mm).length ? { model: mm } : {}; })(),
    ...(gated.length ? { refused: gated.map((s) => ({
      step: s.id, code: 'policy-gate', reason: s.reason || 'policy gate', question: `"${s.name}" needs your approval (policy).`,
      // What to relay: only a person approves — in the dashboard, or in a terminal of their own (the agent's shell is refused).
      approve: { by: 'the user', dashboard: true, command: approveCommand(root, s.id) },
      say: `${s.name} needs your approval (policy). Approve it yourself — in the dashboard (spectoflow dashboard, then the Approve button in the Workflow tab or the chat panel), or in a terminal of your own, a second window and not this chat: ${approveCommand(root, s.id)} — then tell me, and I'll carry on.`,
    })) } : {}),
  }, r.text);
  if (late.length) { try { flow.markLateTold(root, state.runId, late.map((x) => x.step)); } catch { /* said already: worst case it is said twice */ } }
  if (added.length) { try { flow.markAddedTold(root, state.runId, added.map((x) => x.step)); } catch { /* said already: worst case it is said twice */ } }
  if (state.status === 'blocked') return 1;
  return gated.length && !r.running.length ? 1 : 0;
}

// ---- done ----------------------------------------------------------------------------------------------------------

async function done(root, a, c, emit, json) {
  const id = a.pos[0];
  if (!id) throw new flow.FlowError('which step? spectoflow done <step> --summary "…"   (spectoflow next lists them)');
  const state0 = pick(root, a);
  if (!state0) throw new flow.FlowError('no run in progress — spectoflow next --request "…" starts one');
  try { terminalAsk.clear(root); } catch { /* see next */ }
  const node = state0.nodes[id];
  if (!node) throw new flow.FlowError(`no step "${id}" in run ${state0.runId} (steps: ${state0.order.filter((x) => state0.nodes[x].state !== 'skipped').join(', ')})`, 404);
  const waits = (n) => `"${n.name}" waits for the user's approval (${gateText(n.gateEff)}) — ${n.gateEff === 'policy' || n.stage === 'signoff' ? `only they can give it, in the dashboard or in a terminal of their own (${approveCommand(root, id)}); spectoflow next says what to tell them` : surface.isDashboardRun() ? 'they approve with the Approve button on the dashboard (flow approve is not available to you in a dashboard run); then spectoflow next' : `ask them, then: spectoflow flow approve ${id}`}`;
  if (node.state === 'awaiting_approval') throw new flow.FlowError(waits(node), 409);
  if (node.state === 'pending') {   // reported without `next` having started it: allowed when no gate stands in the way
    if (flow.begin(root, state0.runId, id).awaiting) throw new flow.FlowError(waits(node), 409);
  }
  // Policy (D88): what the step changed since `next` started it — a forbidden path, more files than the policy allows → refused, the step stays running.
  const chk = guard.check(root, state0, id);
  if (chk.violations.length) {
    const msg = guard.summarize(chk.violations);
    try { flow.runs.append(root, state0.runId, [{ type: 'policy-refused', node: id, note: msg }]); } catch { /* the refusal stands without a log line */ }
    emit({ ok: false, refused: 'policy', run: state0.runId, step: id, violations: chk.violations, changed: chk.changed },
      `${c.y('⛔')} ${c.bold(node.name)} is NOT done — ${msg}\n  The step stays running. Undo those changes (for a tracked file: git checkout -- <path>), then run spectoflow done ${id} again.\n  If the change is really needed, ask the user: only a person edits policy.md, and the policy of a run is fixed when it starts.`);
    return 1;
  }
  const doneBy = (a.one('by') || a.one('model')) ? who.fromFlags(a) : null;
  if (doneBy) { try { flow.setBy(root, state0.runId, doneBy, id); } catch { /* who is a nicety */ } }
  const rejected = a.one('reject');
  const result = {
    ok: true, summary: a.one('summary') || '', artifacts: a.all('artifact').filter(Boolean),
    ...(a.has('reject') ? { rejected: rejected || 'rejected' } : {}),
  };
  const r = await flow.finish(root, state0.runId, id, result);
  const n = r.state.nodes[id];
  if (n.state !== 'running') guard.clear(root, state0.runId, id);
  guard.recordSelfReported(root, { tokens: a.one('tokens'), usd: a.one('usd'), task: r.state.task, step: n.name });
  const lines = [];
  let code = 0;
  const ev = r.events;
  for (const u of chk.unchecked) lines.push(`${c.y('!')} policy could not be checked for this step: ${u}`);
  if (n.state === 'done') {
    lines.push(`${c.g('✓')} ${n.name} done${r.check ? c.dim(` (verified: ${r.check.kind}${r.check.command ? ` — ${r.check.command}` : ''})`) : ''}.`);
    // The plan's tasks followed the step (lib/flow/task-sync.js): said once, in a line.
    if (r.tasks && r.tasks.moved.length) lines.push(c.dim(`  tasks ${r.tasks.moved.map((x) => x.id).join(', ')} → ${tasksLib.LABEL[r.tasks.moved[0].to]}${r.tasks.moved[0].to === 'to_validate' ? ' (the user validates them in the dashboard)' : ''}`));
    if (r.tasks && r.tasks.reverted.length) lines.push(c.dim(`  tasks ${r.tasks.reverted.map((x) => x.id).join(', ')} were not implemented: back to to do`));
    // Plan tasks nobody did: a reminder, never a refusal (the user may have dropped them).
    if (r.tasks && r.tasks.remaining && r.tasks.remaining.length) lines.push(`${c.y('!')} ${r.tasks.remaining.length} plan task${r.tasks.remaining.length > 1 ? 's are' : ' is'} still to do: ${r.tasks.remaining.map((x) => x.id).join(', ')}. Not dropped on purpose? Do ${r.tasks.remaining.length > 1 ? 'them' : 'it'} first (spectoflow task start ${r.tasks.remaining[0].id}) or tell the user.`);
    if (r.tasks) lines.push(...validateLines(root, c));
  } else if (n.state === 'blocked') {
    code = 1;
    lines.push(`${c.y('■')} ${n.name} is blocked — ${n.reason}`, `  Tell the user. spectoflow flow resume tries again; spectoflow flow abort ends the run.`);
  } else if (n.state === 'awaiting_approval') {
    // A policy `signoff` rule (D87): the step is finished, but only the user can sign it off.
    lines.push(`${c.y('⏸')} ${n.name} is finished but waits for the user's sign-off — ${n.reason}`,
      ...approvalLines(root, id, `${n.name} is finished, but policy asks for your sign-off${n.reason ? ' (' + String(n.reason).replace(/^policy( sign-?off)?:?\s*/i, '') + ')' : ''}. Sign it off yourself, either way:`));
  } else if (n.state === 'pending' || n.state === 'running') {
    const loop = ev.find((e) => e.type === 'loop');
    if (r.check && !r.check.ok) code = 1;
    lines.push(`${c.y('↺')} ${n.name} is not done — ${r.check && !r.check.ok ? `the check failed: ${r.check.reason}` : (n.feedback || 'rejected')}`);
    if (loop) lines.push(`  Loop ${loop.note}. Fix it, then run spectoflow next.`);
  }
  const offer = n.state === 'done' ? flow.catchup.redeliver(root, r.state) : [];
  for (const x of offer) lines.push('', `${c.y('⟳')} ${redeliverSentence(x)}`);
  if (r.state.status === 'done' && !r.tasks) lines.push(...validateLines(root, c));
  lines.push(r.state.status === 'done' ? c.g('✓ All steps are done — the run is complete.') : c.dim('Next: spectoflow next'));
  if (r.state.status === 'done') { const linked = follow.linkedInfo(root); if (linked) lines.push(...linkedLines(linked, true, c)); }
  emit({ run: r.state.runId, step: id, state: n.state, status: r.state.status, check: r.check, events: ev, ...(r.tasks && r.tasks.remaining && r.tasks.remaining.length ? { tasksRemaining: r.tasks.remaining } : {}), ...(chk.unchecked.length ? { unchecked: chk.unchecked } : {}), ...(offer.length ? { redeliver: offer.map((x) => ({ ...x, say: redeliverSentence(x), command: 'spectoflow deliver' })) } : {}) }, lines.join('\n'));
  return code;
}

// ---- flow status / resume / abort / approve / log ----------------------------------------------------------------

function status(root, a, c, emit) {
  const state = pick(root, a, { anyDriver: true, latest: true });
  if (!state) { emit({ run: null }, 'No run yet. Start one with: spectoflow next --request "…"'); return 0; }
  const v = flow.view(root, state);
  const lines = [`${c.amber('spectoflow')} · run ${v.runId} (${v.driver}) · ${c.bold(v.status)}${v.task ? ` · task ${v.task}` : ''}${v.request ? ` · ${v.request.slice(0, 100)}` : ''}`, c.dim(`facts: ${facts(v.facts)}${v.strict ? ' · strict' : ''}`), ''];
  for (const s of v.steps) {
    const extra = [s.state === 'skipped' ? s.reason : null, s.state !== 'skipped' && s.reason ? s.reason : null, s.loops ? `loops ${s.loops}/${s.max}` : null, s.gate && s.state === 'pending' ? `gate:${s.gate}` : null, s.needs && s.needs.length && s.state === 'pending' ? `after ${s.needs.join(', ')}` : null, s.added ? `added: ${s.added.reason}` : null, s.catchUp ? 'catch-up' : null, s.staleAfter && s.staleAfter.length ? `ran before ${s.staleAfter.map((x) => (v.steps.find((y) => y.id === x) || { name: x }).name).join(', ')} was switched on` : null].filter(Boolean);
    lines.push(`  ${icon[s.state] || '·'} ${s.id.padEnd(18)} ${s.state.padEnd(18)} ${c.dim(extra.join(' · '))}`);
  }
  emit(v, lines.join('\n'));
  return 0;
}
async function resume(root, a, c, emit, json) {
  const rec = a.one('run') ? { id: a.one('run') } : flow.active(root, 'agent');
  if (!rec) throw new flow.FlowError('no run to resume');
  flow.resume(root, rec.id);
  return next(root, a, c, emit, json);
}
function abort(root, a, c, emit) {
  const state = pick(root, a, { anyDriver: true });
  if (!state) throw new flow.FlowError('no run in progress');
  const r = flow.abort(root, state.runId, a.one('note'));
  emit({ run: state.runId, status: r.state.status }, `${c.g('✓')} run ${state.runId} cancelled.`);
  return 0;
}
async function approve(root, a, c, emit, askUser) {
  const id = a.pos[0];
  if (!id) throw new flow.FlowError('which step? spectoflow flow approve <step> [--deny]');
  const state = pick(root, a);
  if (!state) throw new flow.FlowError('no run in progress');
  const n0 = state.nodes[id];
  // The person already approved it in the dashboard while the agent was asking in the terminal (D93): nothing to do, carry on.
  if (n0 && !a.has('deny') && ['running', 'done'].includes(n0.state) && (n0.approved === true || n0.signedOff === true)) {
    emit({ run: state.runId, step: id, status: state.status, state: n0.state, already: true }, `${c.g('✓')} already approved (in the dashboard) — ${n0.name} ${n0.state === 'done' ? 'is done. Next: spectoflow next' : 'may run. When finished: spectoflow done ' + id + ' --summary "…"'}`);
    return 0;
  }
  // A policy gate or a sign-off is the user's, in every mode (D87): an agent session has no terminal to answer on, so it cannot approve
  // one. (Declining is always allowed — it only stops the run.) A user gate is the agent's to relay: it asked, the user said yes.
  let byPerson = false;
  if (!a.has('deny') && n0 && n0.state === 'awaiting_approval' && (n0.stage === 'signoff' || flow.engine.gateOf(state, id) === 'policy')) {
    const why = n0.policyWhy && (n0.stage === 'signoff' ? n0.policyWhy.signoff : n0.policyWhy.gate).join('; ');
    const ok = await askUser(`${n0.stage === 'signoff' ? 'Sign off' : 'Approve'} "${n0.name}"? Policy asks${why ? ': ' + why : ' for your approval'}`);
    if (!ok) throw new flow.FlowError(`policy-approval: "${n0.name}" needs the user's own approval, and this shell has no terminal to ask on (an agent's shell, or a "!" command inside Claude Code / Codex, has none). The user approves it themselves — the Approve button in the dashboard, or in a terminal window of their own: ${approveCommand(root, id)} — then run spectoflow next.`, 403);
    byPerson = true;
  }
  const r = flow.approve(root, state.runId, id, a.has('deny') ? 'cancel' : 'approve', a.one('note'));
  const after = r.state.nodes[id];
  if (after.state === 'running') guard.takeBase(root, r.state, id);
  // A person at a terminal reads this themselves: say what to do next in their agent's chat. The agent relaying a user gate reads the other one.
  const forAgent = after.state === 'done' ? `${c.g('✓')} signed off — ${after.name} is done. Next: spectoflow next` : `${c.g('✓')} approved — ${after.name} may run. When finished: spectoflow done ${id} --summary "…"`;
  const forPerson = `${c.g('✓')} ${after.state === 'done' ? 'Signed off' : 'Approved'} — ${after.name}. Go back to your agent and tell it to carry on (it will run spectoflow next).`;
  emit({ run: state.runId, step: id, status: r.state.status, state: after.state, ...(byPerson ? { by: 'person' } : {}) }, a.has('deny') ? `${c.y('■')} declined — the run is cancelled.` : byPerson ? forPerson : forAgent);
  return 0;
}
// The user turned one step down for this run (the agent asked them): skipped, the run goes on without it.
function skipStep(root, a, c, emit) {
  const id = a.pos[0];
  if (!id) throw new flow.FlowError('which step? spectoflow flow skip <step> [--note "the user does not want it"]');
  const state = pick(root, a);
  if (!state) throw new flow.FlowError('no run in progress');
  const r = flow.skip(root, state.runId, id, a.one('note'));
  // The step is turned down but its task keeps saying "in progress" on the Board (rc.6 test: T-007, the delivery, stayed so after Deliver was skipped).
  let open = [];
  try { open = require('../tasks').list(root).filter((t) => t.status === 'in_progress').map((t) => t.id); } catch { open = []; }
  const tell = open.length ? `\n  ${c.y('!')} ${open.join(', ')} ${open.length > 1 ? 'are' : 'is'} still marked in progress — put ${open.length > 1 ? 'them' : 'it'} back: ${open.map((t) => `spectoflow task todo ${t}`).join(' ; ')} (or block it with a reason).` : '';
  emit({ run: state.runId, step: id, status: r.state.status, state: r.state.nodes[id].state, ...(open.length ? { tasksInProgress: open } : {}) }, `${c.g('✓')} ${r.state.nodes[id].name} skipped for this run — ${r.state.nodes[id].skip.reason}. ${r.state.status === 'done' ? c.g('The run is complete.') : c.dim('Next: spectoflow next')}${tell}`);
  return 0;
}
// A step the workflow does not have, added to the run in progress (D96b). Not lightly: a reason is required, the owner can switch it off
// (config.json dynamicSteps) and caps it (maxAddedSteps); the user is told by the next `spectoflow next`.
function addStepCmd(root, a, c, emit) {
  const refuse = (code, message) => { emit({ ok: false, refused: code, reason: message }, `${c.y('⛔')} ${c.bold(code)}: ${message}`); return 1; };
  const name = a.pos.join(' ').trim();
  if (!name) return refuse('bad-step', 'which step? spectoflow flow add-step "<Name>" --reason "<why this run needs it>" [--after <step>|--before <step>] [--cap <capability>] [--skill <skill>] [--keep]');
  const state = pick(root, a);
  if (!state) return refuse('no-run', 'no run in progress — a step is added to a run: spectoflow next "<request>" starts one');
  const by = who.fromFlags(a) || state.by || null;
  let r;
  try {
    r = flow.addStep(root, state.runId, { name, reason: a.one('reason') || '', after: a.one('after') || null, before: a.one('before') || null, cap: a.one('cap') || null, skill: a.one('skill') || null, by, keep: a.has('keep') });
  } catch (e) {
    if (e && e.code) return refuse(e.code, e.message);
    throw e;
  }
  const n = r.node, i = r.state.order.indexOf(n.id), follower = r.state.order.slice(i + 1).map((x) => r.state.nodes[x]).find((x) => x.state !== 'skipped') || null;
  const gate = flow.engine.gateOf(r.state, n.id);
  const lines = [`${c.g('✓')} step ${c.bold(n.name)} added to run ${r.state.runId}${follower ? ` — it comes before ${follower.name}` : ' — it comes last'}.`,
    `  ${c.dim(`why: ${n.added.reason}`)}`];
  if (r.installed) lines.push(c.dim(`  installed the ${r.installed} module (markdown files only: an agent persona and a skill)`));
  if (gate) lines.push(`  ${c.y('gate')}: ${gateText(gate)}.`);
  if (a.has('keep')) lines.push(r.kept && r.kept.kept ? c.dim('  also written to .spectoflow/workflow.md: future runs have it too') : `${c.y('!')} not written to workflow.md (${r.kept ? r.kept.why : 'unknown'}) — this run only`);
  lines.push(c.dim('Next: spectoflow next   (it says what to tell the user)'));
  emit({ ok: true, run: r.state.runId, step: n.id, name: n.name, reason: n.added.reason, before: follower ? follower.id : null, needs: n.deps, gate: gate || null, ...(r.installed ? { installed: r.installed } : {}), ...(a.has('keep') ? { kept: !!(r.kept && r.kept.kept), ...(r.kept && r.kept.why ? { keptNot: r.kept.why } : {}) } : {}), say: addedSentence({ name: n.name, reason: n.added.reason }) }, lines.join('\n'));
  return 0;
}
function logCmd(root, a, c, emit) {
  const state = pick(root, a, { anyDriver: true, latest: true });
  if (!state) { emit({ log: [] }, 'No run yet.'); return 0; }
  const limit = Number(a.one('limit')) > 0 ? Number(a.one('limit')) : 40;
  const entries = flow.runs.log(root, state.runId, { limit });
  emit({ run: state.runId, log: entries }, [`run ${state.runId}`, ...entries.map((e) => `  ${String(e.at || '').slice(11, 19)} ${String(e.type).padEnd(18)} ${e.node || ''} ${e.note ? c.dim(String(e.note).slice(0, 120)) : ''}`)].join('\n'));
  return 0;
}

module.exports = { main, parseArgs, renderNext };
