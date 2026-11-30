'use strict';
// How a person approves a policy gate for a run their own agent started with `spectoflow next` (D90): the words `next` hands the agent,
// the refusal an agent's shell gets, and the dashboard's Approve button — which has to work on a run no dashboard process drives.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME
const flow = require('../lib/flow');
const cli = require('../lib/flow/cli');
const registry = require('../lib/registry');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const HUB = path.join(KIT, 'lib', 'dashboard', 'hub-server.js');
const WORKFLOW = '- [x] Plan {cap:planning skill:write-plan}\n- [x] Ship {cap:implementation skill:implement policy}\n';

let BASE = null;
function base() {
  if (BASE) return BASE;
  BASE = tmpDir('stf-approve-base-');
  const r = spawnSync('node', [BIN, 'init', BASE, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return BASE;
}
function project(workflow = WORKFLOW) {
  const d = tmpDir('stf-approve-');
  fs.cpSync(base(), d, { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), workflow);
  return d;
}
async function sf(d, args, opts = {}) {
  const lines = [];
  const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l), ...opts });
  const out = lines.join('\n');
  return { code, out, json: () => JSON.parse(out) };
}
const ctx = (extra = {}) => { const events = []; return { emit: (e) => events.push(e), events, remote: false, browser: true, ...extra }; };
const stateOf = (d) => flow.load(d, flow.active(d, 'agent').id);
// The run is at the Ship gate (Plan done first).
async function atGate(d) {
  await sf(d, ['next', '--request', 'ship it']);
  await sf(d, ['done', 'plan', '--summary', 'planned']);
  const r = await sf(d, ['next']);
  assert.strictEqual(stateOf(d).nodes.ship.state, 'awaiting_approval');
  return r;
}

// ---- what `next` tells the agent to say ----------------------------------------------------------------------------

test('next: a policy gate comes with the exact words for the user — the dashboard, or a terminal of their own with the command to type — and a ban on approving it itself', async () => {
  const d = project();
  const r = await atGate(d);
  assert.strictEqual(r.code, 1);
  assert.ok(r.out.includes(`cd ${d} && spectoflow flow approve ship`), 'the command, runnable from any folder');
  assert.match(r.out, /in the dashboard: spectoflow dashboard, then the Approve button/);
  assert.match(r.out, /a second window, not this chat/);
  assert.match(r.out, /a "!" command here has no terminal/);
  assert.match(r.out, /do not run flow approve yourself/);
  assert.match(r.out, /Then tell me, and I'll carry on/);
  assert.match(r.out, /When they say they approved: spectoflow next/);
});

test('next --json: the refusal carries the sentence to relay and the command, not only a question', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'ship it']);
  await sf(d, ['done', 'plan', '--summary', 'planned']);
  const j = (await sf(d, ['next', '--json'])).json();
  const x = j.refused[0];
  assert.strictEqual(x.code, 'policy-gate');
  assert.match(x.question, /needs your approval/);
  assert.strictEqual(x.approve.command, `cd ${d} && spectoflow flow approve ship`);
  assert.strictEqual(x.approve.dashboard, true);
  assert.match(x.say, /Approve it yourself/);
  assert.ok(x.say.includes(x.approve.command));
});

test('a folder name with spaces or quotes is quoted so the command still runs as typed', async () => {
  const parent = tmpDir('stf-approve-sp-');
  const d = path.join(parent, 'my "budget" app');
  fs.cpSync(project(), d, { recursive: true });
  await sf(d, ['next', '--request', 'x']);
  await sf(d, ['done', 'plan', '--summary', 'p']);
  const j = (await sf(d, ['next', '--json'])).json();
  assert.strictEqual(j.refused[0].approve.command, `cd "${d.replace(/"/g, '\\"')}" && spectoflow flow approve ship`);
});

test('a policy sign-off after `done` says the same: the person signs it off, in the dashboard or at their own terminal', async () => {
  const d = project('- [x] Develop {cap:implementation skill:implement}\n');
  fs.writeFileSync(path.join(d, '.spectoflow', 'policy.md'), '# Policy\n\n```policy\n- signoff on:cap=implementation reason:"a human signs it off"\n```\n');
  await sf(d, ['next', '--request', 'x']);
  const done = await sf(d, ['done', 'develop', '--summary', 'built']);
  assert.match(done.out, /waits for the user's sign-off/);
  assert.ok(done.out.includes(`cd ${d} && spectoflow flow approve develop`));
  assert.match(done.out, /Sign it off yourself, either way/);
  assert.match(done.out, /do not run flow approve yourself/);
});

test('done on a step still behind its gate points at the person, not at `flow approve` for the agent to run', async () => {
  const d = project();
  await atGate(d);
  const r = await sf(d, ['done', 'ship', '--summary', 'x']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /only they can give it, in the dashboard or in a terminal of their own/);
  assert.ok(r.out.includes(`cd ${d} && spectoflow flow approve ship`));
});

// ---- an agent's shell is refused -----------------------------------------------------------------------------------

test('a real shell with no terminal (what an agent, or a "!" command in Claude Code / Codex, gets) is refused and told what the user must do', async () => {
  const d = project();
  await atGate(d);
  // stdin closed, stdout and stderr piped: exactly the shape measured in an agent's shell and under `!` in both TUIs (D90)
  const r = spawnSync('node', [BIN, 'flow', 'approve', 'ship'], { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /policy-approval/);
  assert.match(r.stdout, /no terminal to ask on/);
  assert.ok(r.stdout.includes(`cd ${d} && spectoflow flow approve ship`));
  assert.match(r.stdout, /Approve button in the dashboard/);
  assert.strictEqual(stateOf(d).nodes.ship.state, 'awaiting_approval', 'nothing was approved');
  // also with an empty stdin that is a pipe (an agent harness that feeds "y\n"): still no terminal, still refused
  const piped = spawnSync('node', [BIN, 'flow', 'approve', 'ship'], { cwd: d, encoding: 'utf8', input: 'y\n' });
  assert.strictEqual(piped.status, 1);
  assert.strictEqual(stateOf(d).nodes.ship.state, 'awaiting_approval');
});

test('a person at a terminal approves, and is told what to do next in THEIR chat; declining needs no terminal', async () => {
  const d = project();
  await atGate(d);
  let asked = '';
  const yes = await sf(d, ['flow', 'approve', 'ship'], { approve: async (q) => { asked = q; return true; } });
  assert.strictEqual(yes.code, 0);
  assert.match(asked, /Approve "Ship"/);
  assert.match(yes.out, /Go back to your agent and tell it to carry on/);
  assert.doesNotMatch(yes.out, /spectoflow done ship/, 'the person is not told to run the agent\'s command');
  // …and the agent picks the approved step up with `next`
  const n = await sf(d, ['next']);
  assert.strictEqual(n.code, 0);
  assert.match(n.out, /Step to do now/);
  assert.match(n.out, /\[ship\]/);
  const e = project();
  await atGate(e);
  assert.strictEqual((await sf(e, ['flow', 'approve', 'ship', '--deny'])).code, 0);
  assert.strictEqual(flow.load(e, flow.runs.latest(e).id).status, 'cancelled');
});

// ---- the dashboard's Approve button, for a run no dashboard drives -----------------------------------------------------

test('the dashboard sees the agent run waiting at its gate (driver agent, step awaiting approval, why)', async () => {
  const d = project();
  await atGate(d);
  const p = await ops['project.read'](d, {}, ctx());
  assert.strictEqual(p.flow.run.driver, 'agent');
  assert.strictEqual(p.flow.run.nodes.ship.state, 'awaiting_approval');
  assert.strictEqual(p.flow.run.nodes.ship.gate, 'policy');
  assert.match(p.flow.run.nodes.ship.reason, /policy/i);
});

test('flow.approve: the button approves the gate of an agent run — the step runs, the folder snapshot is taken, `next` hands it out', async () => {
  const d = project();
  await atGate(d);
  const c = ctx();
  const r = await ops['flow.approve'](d, { step: 'ship', decision: 'approve' }, c);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.state, 'running');
  assert.deepStrictEqual(c.events, [{ type: 'change' }]);
  assert.ok(fs.existsSync(require('../lib/flow/agent-guard').fileOf(d, stateOf(d).runId, 'ship')), '`done` will compare with the folder as it is now');
  assert.ok(flow.runs.log(d, stateOf(d).runId, { limit: 20 }).some((e) => e.type === 'approved' && /dashboard/.test(e.note || '')), 'the log says where the approval came from');
  const n = await sf(d, ['next']);
  assert.match(n.out, /Step to do now/);
  assert.match(n.out, /\[ship\]/);
  const done = await sf(d, ['done', 'ship', '--summary', 'shipped']);
  assert.strictEqual(done.code, 0);
});

test('flow.approve: Cancel stops the run; a sign-off is signed off by the same button', async () => {
  const d = project();
  await atGate(d);
  const r = await ops['flow.approve'](d, { run: stateOf(d).runId, step: 'ship', decision: 'cancel' }, ctx());
  assert.strictEqual(r.status, 'cancelled');
  const e = project('- [x] Develop {cap:implementation skill:implement}\n');
  fs.writeFileSync(path.join(e, '.spectoflow', 'policy.md'), '# Policy\n\n```policy\n- signoff on:cap=implementation\n```\n');
  await sf(e, ['next', '--request', 'x']);
  await sf(e, ['done', 'develop', '--summary', 'built']);
  const s = await ops['flow.approve'](e, { step: 'develop', decision: 'approve' }, ctx());
  assert.strictEqual(s.state, 'done');
  assert.strictEqual(s.status, 'done');
});

test('flow.approve refuses what is not a person at this machine\'s dashboard: remote callers, scripts, nothing waiting, a dashboard-driven run, bad input', async () => {
  const d = project();
  await atGate(d);
  const code = async (args, c) => { try { await ops['flow.approve'](d, args, c); return 200; } catch (e) { return e.status; } };
  assert.strictEqual(await code({ step: 'ship', decision: 'approve' }, ctx({ remote: true })), 403, 'online callers: the owner\'s machine decides');
  assert.strictEqual(await code({ step: 'ship', decision: 'approve' }, ctx({ browser: false })), 403, 'a script on the machine');
  assert.strictEqual(await code({ step: 'ship', decision: 'approve' }, { emit() {}, remote: false }), 403, 'no browser flag at all');
  assert.strictEqual(await code({ step: '../x', decision: 'approve' }, ctx()), 400);
  assert.strictEqual(await code({ step: 'ship', decision: 'yes' }, ctx()), 400);
  assert.strictEqual(await code({ run: '../../etc', step: 'ship', decision: 'approve' }, ctx()), 400);
  assert.strictEqual(await code({ step: 'plan', decision: 'approve' }, ctx()), 409, 'a step that is not waiting');
  assert.strictEqual(await code({ step: 'nope', decision: 'approve' }, ctx()), 404);
  assert.strictEqual(stateOf(d).nodes.ship.state, 'awaiting_approval', 'none of that approved anything');
  // a run the dashboard drives has its own button (orchestrate.approve, in memory): this op does not touch it
  const e = project();
  const st = flow.startRun(e, { request: 'x', driver: 'dashboard' }).state;
  const r = await (async () => { try { await ops['flow.approve'](e, { run: st.runId, step: 'plan', decision: 'approve' }, ctx()); return 200; } catch (x) { return x.status; } })();
  assert.strictEqual(r, 409);
  // nothing started by an agent
  const f = project();
  assert.strictEqual(await (async () => { try { await ops['flow.approve'](f, { step: 'ship', decision: 'approve' }, ctx()); return 200; } catch (x) { return x.status; } })(), 409);
});

function req(port, method, p, bodyObj, headers = {}) {
  return new Promise((resolve) => {
    const data = bodyObj ? JSON.stringify(bodyObj) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } },
      (res) => { let b = ''; res.on('data', (x) => b += x); res.on('end', () => { let j = {}; try { j = b ? JSON.parse(b) : {}; } catch { j = { raw: b }; } resolve({ status: res.statusCode, body: j }); }); });
    if (data) r.write(data); r.end();
  });
}
function startHub(home, port) {
  return new Promise((resolve) => {
    const srv = spawn('node', [HUB], { env: { ...process.env, SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(port) } });
    srv.stdout.on('data', (x) => { if (/hub →/.test(x.toString())) resolve(srv); });
  });
}

test('over HTTP, against a real hub: a script (curl, an agent\'s shell) is refused; a browser page\'s own fetch is accepted', async () => {
  const home = tmpDir('stf-approve-home-');
  const d = project();
  const entry = registry.addProject(d, path.join(home, 'dashboard'));
  await atGate(d);
  const port = 5600 + Math.floor(Math.random() * 200);
  const srv = await startHub(home, port);
  try {
    const url = `/api/flow/approve?p=${entry.id}`;
    const body = { step: 'ship', decision: 'approve' };
    const script = await req(port, 'POST', url, body);
    assert.strictEqual(script.status, 403);
    assert.match(script.body.error, /dashboard page/);
    const crossSite = await req(port, 'POST', url, body, { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' });
    assert.ok([403, 404].includes(crossSite.status), `cross-site: ${crossSite.status}`);
    assert.strictEqual(stateOf(d).nodes.ship.state, 'awaiting_approval');
    const page = await req(port, 'POST', url, body, { 'Sec-Fetch-Site': 'same-origin', Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` });
    assert.strictEqual(page.status, 200, JSON.stringify(page.body));
    assert.strictEqual(stateOf(d).nodes.ship.state, 'running');
  } finally { srv.kill(); }
});

// ---- the page itself ---------------------------------------------------------------------------------------------------

test('the dashboard page offers Approve / Cancel for an agent run at a gate (chat card + Workflow run bar), local only, in all 6 languages', () => {
  const pub = path.join(KIT, 'lib', 'dashboard', 'public');
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  assert.match(app, /function agentGateRaw\(\)\{\s*if\(REMOTE\) return null;/, 'never offered online: the relay does not carry this op');
  assert.match(app, /r\.driver!=='agent'/);
  assert.match(app, /'\/api\/flow\/approve'/);
  assert.match(app, /else if\(ag\)\{ row=flowGateCard\(ag,cur0&&cur0\.terminal\?cur0:null\); \}/, 'the chat card');
  assert.match(app, /flowGateButtons\(ag\)/, 'the Workflow run bar');
  assert.match(app, /notifiedAgentGate/, 'a notification when the tab is in the background');
  const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
  for (const k of ['approval.flow', 'approval.flowSign', 'approval.flowNote']) assert.strictEqual((i18n.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} once per language`);
});
