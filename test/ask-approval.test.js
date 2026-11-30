'use strict';
// D100c — the owner's real test: the agent asked the spec's sign-off as a question, the person answered it, and the Plan gate then asked
// Approve AGAIN. An approval question (`"kind":"approval"`, the approving option first) answered "yes" while a plain gate of the agent's
// own run waits now opens that gate too: one question, one click.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { allowRunners } = require('./helpers/allow-runners');
const askLib = require('../lib/ask');
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const store = require('../lib/store');
const { isRunning } = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const WORKFLOW = '- [x] Plan {cap:planning skill:write-plan}\n- [x] Ship {cap:implementation skill:implement gate:user}\n';

let BASE = null;
function project() {
  if (!BASE) {
    BASE = tmpDir('stf-askappr-base-');
    const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  const d = tmpDir('stf-askappr-');
  fs.cpSync(BASE, d, { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), WORKFLOW);
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode: 'semi', agent: 'claude' }, null, 2));
  allowRunners(d);
  return d;
}
async function sf(d, args) { await cli.main(args, { cwd: d, out: () => {} }); }
async function atGate(d) {
  await sf(d, ['next', '--request', 'ship it']);
  await sf(d, ['done', 'plan', '--summary', 'planned']);
  await sf(d, ['next']);
  return flow.active(d, 'agent').id;
}
async function withFakeClaude(fn) {
  const bin = tmpDir('stf-askappr-bin-');
  const shim = path.join(bin, 'claude');
  fs.writeFileSync(shim, `#!/usr/bin/env node\nrequire(${JSON.stringify(FAKE)});\n`);
  fs.chmodSync(shim, 0o755);
  const prev = { PATH: process.env.PATH, STF_FAKE: process.env.STF_FAKE, STF_ARGV_LOG: process.env.STF_ARGV_LOG };
  const log = path.join(bin, 'argv.jsonl');
  process.env.PATH = bin + path.delimiter + prev.PATH; process.env.STF_FAKE = 'plain'; process.env.STF_ARGV_LOG = log;
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).argv) : []);
  try { return await fn(calls); }
  finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const waitFor = async (fn, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const ctx = (extra) => ({ emit() {}, remote: false, browser: true, ...extra });
const gateState = (d, run, step) => flow.load(d, run).nodes[step].state;
function askSignoff(d, kind = 'approval') {
  const ask = askLib.normalizeAsk({ id: 'signoff', question: 'Sign off the plan and start building?', kind, options: [{ label: 'Yes, build it', recommended: true }, { label: 'Change something first' }] });
  store.updateRuntime(d, (rt) => { rt.ask = { ...ask, source: 'chat', agent: 'claude' }; });
  return ask;
}

test('ask: "kind":"approval" is kept for a single choice with options only, and only the first option alone says yes', () => {
  const a = askLib.normalizeAsk({ question: 'Sign off?', kind: 'approval', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] });
  assert.strictEqual(a.kind, 'approval');
  assert.deepStrictEqual(askLib.normalizeAsk(a), a, 'idempotent');
  assert.strictEqual(askLib.normalizeAsk({ question: 'Sign off?', kind: 'approval' }).kind, undefined, 'no options: a plain question');
  assert.strictEqual(askLib.normalizeAsk({ question: 'Which?', kind: 'approval', multi: true, options: ['a', 'b'] }).kind, undefined, 'several choices: not a yes/no');
  assert.strictEqual(askLib.normalizeAsk({ question: 'Which?', kind: 'whatever', options: ['a', 'b'] }).kind, undefined);
  const ans = (input) => askLib.approves(a, askLib.answerFrom(a, input), input);
  assert.strictEqual(ans({ selected: ['o1'] }), true);
  assert.strictEqual(ans({ selected: ['o2'] }), false, 'another option');
  assert.strictEqual(ans({ other: 'yes', selected: [] }), false, 'free words do not open a gate');
  assert.strictEqual(askLib.approves(a, askLib.answerFrom(a, { decide: true }), { decide: true }), false, '"you decide" opens nothing');
  const plain = askLib.normalizeAsk({ question: 'Sign off?', options: ['Yes', 'No'] });
  assert.strictEqual(askLib.approves(plain, askLib.answerFrom(plain, { selected: ['o1'] }), { selected: ['o1'] }), false, 'an ordinary question never approves');
});

test('answering the sign-off question "yes" opens the waiting gate: one question, no second Approve card; the agent is told', () => withFakeClaude(async (calls) => {
  const d = project();
  const run = await atGate(d);
  assert.strictEqual(gateState(d, run, 'ship'), 'awaiting_approval');
  const ask = askSignoff(d);
  const r = await ops['ask.answer'](d, { id: 'signoff', selected: [ask.options[0].id] }, ctx());
  assert.deepStrictEqual(r.approved, { step: 'ship', name: 'Ship' });
  assert.strictEqual(gateState(d, run, 'ship'), 'running', 'the gate is open');
  await waitFor(() => !isRunning(d, 'chat') && store.readRuntime(d).agents.length === 1, 'the resumed run');
  const prompt = calls()[0].at(-1);
  assert.match(prompt, /also approved "Ship"/);
  assert.match(prompt, /do not ask again and do not run flow approve/);
  // The page has nothing left to show: the run has no step waiting for approval.
  assert.ok(!Object.values(flow.load(d, run).nodes).some((n) => n.state === 'awaiting_approval'));
}));

test('other answers, plain questions, scripts and remote callers leave the gate for its own Approve card', () => withFakeClaude(async () => {
  for (const [label, kind, input, c] of [
    ['another option', 'approval', { selected: ['o2'] }, ctx()],
    ['free words', 'approval', { other: 'yes but later', selected: [] }, ctx()],
    ['an ordinary question', 'question', { selected: ['o1'] }, ctx()],
    ['a script (no page)', 'approval', { selected: ['o1'] }, ctx({ browser: false })],
  ]) {
    const d = project();
    const run = await atGate(d);
    askSignoff(d, kind);
    const r = await ops['ask.answer'](d, { id: 'signoff', ...input }, c);
    assert.strictEqual(r.approved, undefined, label);
    assert.strictEqual(gateState(d, run, 'ship'), 'awaiting_approval', `${label}: the gate still waits`);
    await waitFor(() => !isRunning(d, 'chat'), 'the run to end');
  }
}));

test('a policy gate keeps its own Approve card: the answer to a question never opens it', () => withFakeClaude(async () => {
  const d = project();
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), '- [x] Plan {cap:planning skill:write-plan}\n- [x] Ship {cap:implementation skill:implement gate:policy}\n');
  const run = await atGate(d);
  const ask = askSignoff(d);
  const r = await ops['ask.answer'](d, { id: 'signoff', selected: [ask.options[0].id] }, ctx());
  assert.strictEqual(r.approved, undefined);
  assert.strictEqual(gateState(d, run, 'ship'), 'awaiting_approval');
  await waitFor(() => !isRunning(d, 'chat'), 'the run to end');
}));

test('the words the agent reads say how: kind approval, first option, no second flow approve (dashboard surface and the ask protocol note)', () => {
  const surface = require('../lib/surface');
  assert.match(surface.line({ SPECTOFLOW_DASHBOARD_RUN: '1' }), /"kind":"approval"/);
  assert.match(askLib.PROTOCOL_NOTE, /"kind":"approval"/);
});
