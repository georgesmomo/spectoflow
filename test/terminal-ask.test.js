'use strict';
// A question asked in a TERMINAL is also shown in the dashboard (D93): `spectoflow ask` records it before the agent asks natively and
// records the answer after (also in the spec's decision ledger); `--wait` is the one path a dashboard click can answer; a run the
// dashboard started is refused (it prints an `::spectoflow ask` line); `next` says which surface the agent is on.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const store = require('../lib/store');
const askCli = require('../lib/ask-cli');
const terminal = require('../lib/terminal-ask');
const surface = require('../lib/surface');
const flowCli = require('../lib/flow/cli');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const HOME = tmpDir('stf-task-home-');
const ENV = { ...process.env, SPECTOFLOW_HOME: HOME, NO_COLOR: '1' };
delete ENV.SPECTOFLOW_DASHBOARD_RUN;

let BASE = null;
function project() {
  if (!BASE) { BASE = tmpDir('stf-task-base-'); const r = spawnSync('node', [BIN, 'init', BASE, '--agent=claude'], { encoding: 'utf8', env: ENV }); assert.strictEqual(r.status, 0, r.stderr); }
  const d = tmpDir('stf-task-');
  fs.cpSync(BASE, d, { recursive: true });
  return d;
}
async function ask(d, args, env = {}) {
  const lines = [];
  const code = await askCli.main(args, { cwd: d, out: (l) => lines.push(l), env: { ...env }, sleepFn: () => Promise.resolve() });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const pending = (d) => store.readRuntime(d).terminalAsk;

test('spectoflow ask records the pending question with its options, the first one recommended', async () => {
  const d = project();
  const r = await ask(d, ['One currency or several?', '--option', 'EUR only|simplest to build', '--option', 'EUR and USD|conversion at entry', '--json']);
  assert.strictEqual(r.code, 0);
  const p = pending(d);
  assert.strictEqual(p.question, 'One currency or several?');
  assert.deepStrictEqual(p.options.map((o) => [o.label, !!o.recommended]), [['EUR only', true], ['EUR and USD', false]]);
  assert.strictEqual(p.options[0].description, 'simplest to build');
  assert.strictEqual(p.kind, 'question');
  assert.strictEqual(r.json().ok, true);
  // the question is in the chat log as well
  const m = store.readRuntime(d).messages.find((x) => x.kind === 'question');
  assert.strictEqual(m.text, 'One currency or several?');
  assert.strictEqual(m.via, 'terminal');
});

test('--recommend N moves the recommendation, --no-recommend drops it, --multi and --no-other are kept', async () => {
  const d = project();
  await ask(d, ['Which?', '--option', 'A', '--option', 'B', '--recommend', '2', '--multi', '--no-other']);
  let p = pending(d);
  assert.deepStrictEqual(p.options.map((o) => o.label), ['B', 'A'], 'the recommended option comes first');
  assert.strictEqual(p.multi, true); assert.strictEqual(p.allowOther, false);
  await ask(d, ['Which?', '--option', 'A', '--option', 'B', '--no-recommend']);
  p = pending(d);
  assert.ok(!p.options.some((o) => o.recommended));
});

test('--answer closes it: the choice, matched to an option label, lands in the spec ledger when --ledger was given', async () => {
  const d = project();
  fs.mkdirSync(path.join(d, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(d, 'specs', 'budget.md'), '# Budget\n');
  await ask(d, ['One currency or several?', '--option', 'EUR only', '--option', 'EUR and USD', '--ledger', 'Currency handling', '--spec', 'specs/budget.md']);
  const r = await ask(d, ['--answer', 'eur only', '--json']);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(r.json().answer, 'EUR only');
  assert.strictEqual(pending(d), undefined, 'the card goes away');
  assert.match(fs.readFileSync(path.join(d, 'specs', 'budget.md'), 'utf8'), /D-001 Currency handling: EUR only \(source: user/);
  const msgs = store.readRuntime(d).messages;
  assert.ok(msgs.some((x) => x.role === 'user' && x.text === 'EUR only'), 'the answer is in the chat log');
  assert.ok(msgs.some((x) => /recorded D-001/.test(x.text || '')));
});

test('an answer that matches no option is the user\'s own words; --decided records that the agent decides', async () => {
  const d = project();
  await ask(d, ['Which?', '--option', 'A', '--option', 'B']);
  const r = await ask(d, ['--answer', 'neither, use C', '--json']);
  assert.strictEqual(r.json().answer, 'neither, use C');
  await ask(d, ['Which?', '--option', 'A', '--ledger', 'topic']);
  const dec = await ask(d, ['--decided', '--json']);
  assert.strictEqual(dec.json().decided, true);
  assert.strictEqual(pending(d), undefined);
});

test('an answer with nothing waiting, or with no words, is refused', async () => {
  const d = project();
  assert.strictEqual((await ask(d, ['--answer', 'x'])).code, 1);
  await ask(d, ['Which?', '--option', 'A']);
  assert.strictEqual((await ask(d, ['--answer'])).code, 1);
});

test('an approval gets yes / no options of its own when none are given, and is flagged as one', async () => {
  const d = project();
  await ask(d, ['I validate the spec and start building?', '--kind', 'approval']);
  const p = pending(d);
  assert.strictEqual(p.kind, 'approval');
  assert.strictEqual(p.options.length, 2);
  assert.strictEqual(p.options[0].recommended, true);
});

test('a run the dashboard started is refused: it prints the ::spectoflow ask line instead', async () => {
  const d = project();
  const r = await ask(d, ['Which?', '--option', 'A'], { SPECTOFLOW_DASHBOARD_RUN: '1' });
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /::spectoflow ask \{/);
  assert.strictEqual(pending(d), undefined);
});

test('--wait: the dashboard answers (a browser page, local) and the waiting command prints it, records it and clears the card', async () => {
  const d = project();
  fs.mkdirSync(path.join(d, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(d, 'specs', 'a.md'), '# A\n');
  let ticks = 0;
  const lines = [];
  const waiting = askCli.main(['Pick one', '--option', 'Red', '--option', 'Blue', '--wait', '--timeout', '30', '--ledger', 'Colour', '--json'], {
    cwd: d, out: (l) => lines.push(l), env: {},
    sleepFn: async () => {
      ticks++;
      if (ticks === 2) {
        const p = pending(d);
        assert.strictEqual(p.waitable, true);
        assert.ok(terminal.waiting(p), 'a waiter is polling');
        // an agent's curl is refused, a browser page is not
        await assert.rejects(ops['ask.answer'](d, { id: p.id, selected: ['o2'] }, { remote: false, browser: false, emit() {} }), /403|terminal it was asked/);
        const done = await ops['ask.answer'](d, { id: p.id, selected: ['o2'] }, { remote: false, browser: true, emit() {} });
        assert.strictEqual(done.answer, 'Blue');
      }
    },
  });
  const code = await waiting;
  assert.strictEqual(code, 0);
  const out = JSON.parse(lines.join('\n'));
  assert.strictEqual(out.answer, 'Blue'); assert.strictEqual(out.via, 'dashboard');
  assert.strictEqual(pending(d), undefined);
  assert.match(fs.readFileSync(path.join(d, 'specs', 'a.md'), 'utf8'), /Colour: Blue/);
});

test('--wait times out with exit 3 and says to ask in the terminal; the card says "answer in the terminal" when nobody waits', async () => {
  const d = project();
  const r = await askCli.main(['Pick', '--option', 'A', '--wait', '--timeout', '1'], { cwd: d, out() {}, env: {}, sleepFn: () => new Promise((res) => setTimeout(res, 600)) });
  assert.strictEqual(r, 3);
  const p = pending(d);
  // the waiter is gone: the dashboard must not offer buttons that nobody listens to
  store.updateRuntime(d, (rt) => { rt.terminalAsk.waitAt = new Date(Date.now() - 60000).toISOString(); });
  await assert.rejects(ops['ask.answer'](d, { id: p.id, selected: ['o1'] }, { remote: false, browser: true, emit() {} }), /terminal: answer there|asks this in its terminal/);
});

test('a terminal question that is not --wait cannot be answered from the dashboard', async () => {
  const d = project();
  await ask(d, ['Pick', '--option', 'A']);
  await assert.rejects(ops['ask.answer'](d, { id: pending(d).id, selected: ['o1'] }, { remote: false, browser: true, emit() {} }), /terminal/);
  await assert.rejects(ops['ask.answer'](d, { id: pending(d).id, selected: ['o1'] }, { remote: true, browser: true, emit() {} }), /terminal|machine/);
});

test('a question nobody closed stops showing after two hours, and the next `next` / `done` clears it', async () => {
  const d = project();
  await ask(d, ['Pick', '--option', 'A']);
  store.updateRuntime(d, (rt) => { rt.terminalAsk.at = new Date(Date.now() - 3 * 3600 * 1000).toISOString(); });
  assert.strictEqual(terminal.current(d), null);
  await ask(d, ['Pick again', '--option', 'A']);
  assert.ok(pending(d));
  const lines = [];
  await flowCli.main(['next', '--request', 'x', '--facts', 'size=quick,type=bugfix'], { cwd: d, out: (l) => lines.push(l) });
  assert.strictEqual(pending(d), undefined, 'the agent moved on');
});

test('`next` tells the agent which surface it is on: a terminal never prints ::spectoflow lines; a dashboard run does', async () => {
  const d = project();
  const lines = [];
  const prev = process.env.SPECTOFLOW_DASHBOARD_RUN;
  delete process.env.SPECTOFLOW_DASHBOARD_RUN;
  await flowCli.main(['next', '--request', 'x', '--facts', 'size=quick,type=bugfix'], { cwd: d, out: (l) => lines.push(l) });
  const text = lines.join('\n');
  assert.match(text, /Surface: terminal\. Do NOT print `::spectoflow/);
  assert.match(text, /spectoflow ask/);
  assert.strictEqual(surface.of({}), 'terminal');
  assert.strictEqual(surface.of({ SPECTOFLOW_DASHBOARD_RUN: '1' }), 'dashboard');
  assert.match(surface.line({ SPECTOFLOW_DASHBOARD_RUN: '1' }), /Surface: dashboard run/);
  const j = [];
  await flowCli.main(['next', '--json'], { cwd: d, out: (l) => j.push(l) });
  assert.strictEqual(JSON.parse(j.join('\n')).surface, 'terminal');
  if (prev !== undefined) process.env.SPECTOFLOW_DASHBOARD_RUN = prev;
});

test('every agent the dashboard spawns gets SPECTOFLOW_DASHBOARD_RUN=1; a user\'s own environment is not touched', () => {
  const runner = require('../lib/dashboard/runner');
  assert.strictEqual(runner.childEnv(false).SPECTOFLOW_DASHBOARD_RUN, '1');
  assert.strictEqual(runner.childEnv(true).SPECTOFLOW_DASHBOARD_RUN, '1');
  assert.strictEqual(runner.DASHBOARD_RUN_ENV, surface.ENV);
});

test('flow approve after the person approved in the dashboard says so instead of failing', async () => {
  const d = project();
  const flow = require('../lib/flow');
  const o = [];
  await flowCli.main(['next', '--request', 'a new app', '--facts', 'size=standard,type=new'], { cwd: d, out: (l) => o.push(l) });
  // walk to the Plan gate (user) by reporting steps
  let state = flow.load(d, flow.active(d, 'agent').id);
  for (let i = 0; i < 6 && !Object.values(state.nodes).some((n) => n.state === 'awaiting_approval'); i++) {
    const running = Object.keys(state.nodes).find((k) => state.nodes[k].state === 'running');
    if (!running) break;
    await flowCli.main(['done', running, '--summary', 'ok'], { cwd: d, out() {} });
    await flowCli.main(['next'], { cwd: d, out() {} });
    state = flow.load(d, state.runId);
  }
  const waiting = Object.keys(state.nodes).find((k) => state.nodes[k].state === 'awaiting_approval');
  assert.ok(waiting, 'a gate is waiting');
  await ops['flow.approve'](d, { step: waiting, decision: 'approve' }, { remote: false, browser: true, emit() {} });
  const lines = [];
  const code = await flowCli.main(['flow', 'approve', waiting], { cwd: d, out: (l) => lines.push(l) });
  assert.strictEqual(code, 0);
  assert.match(lines.join('\n'), /already approved/);
});
