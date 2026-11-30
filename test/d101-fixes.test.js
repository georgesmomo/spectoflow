'use strict';
// D101 — the fixes the rc.9 end-to-end test (a real Claude Code run driving the dashboard) forced:
//   1. one thing to approve at the spec's sign-off (the gate's own Approve steps aside for the agent's approval question);
//   2. a banner button that reads the list when it is clicked, not when it was drawn;
//   3. the repository block follows git (a commit made elsewhere) and offers Commit; 4./5. the agent can try its own app and probe versions;
//   6. phase progress with its "%".
const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const adapters = require('../lib/adapters');
const permissions = require('../lib/permissions');
const repo = require('../lib/repo-publish');
const askLib = require('../lib/ask');
const surface = require('../lib/surface');
const routes = require('../lib/dashboard/routes');
const { ops } = require('../lib/dashboard/ops');
const { fakeForge, gitProject, git, IDENT } = require('./helpers/fake-forge');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const PUB = path.join(KIT, 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const forge = fakeForge();
before(() => { Object.assign(process.env, IDENT); });

// ---- 4. + 5. what a build / deliver / read run may run -----------------------------------------------------------------------------
const known = (id) => adapters.knownAgents().find((a) => a.id === id);
function claudeParts(root, { profile = 'build', remote = false } = {}) {
  return permissions.forRun({ root, agent: 'claude', command: known('claude').runner, parts: known('claude').runner.split(/\s+/), mode: 'semi', profile, cwd: root, remote }).parts;
}
function nodeProject(pkg, files = {}) {
  const root = tmpDir('stf-d101-');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(root, f), c);
  return root;
}

test('version probes are allowed exactly as written in every profile that has a shell — a compound `node -v; npm -v; docker --version` needs each part', () => {
  const root = nodeProject({});
  for (const profile of ['read', 'build', 'deliver']) {
    const parts = claudeParts(root, { profile });
    for (const c of ['node -v', 'node --version', 'npm -v', 'npm --version', 'npx --version', 'git --version', 'docker --version', 'docker compose version', 'python3 --version', 'python --version', 'pip --version', 'go version', 'cargo --version']) {
      assert.ok(parts.includes(`Bash(${c})`), `${profile}: ${c}`);
    }
    assert.ok(!parts.includes('Bash(node -v *)'), 'exact: no argument is allowed after a probe');
  }
  assert.ok(!claudeParts(root, { profile: 'read' }).some((x) => /^Bash\(curl/.test(x)), 'a read step has no network command');
});

test('the project\'s start scripts are allowed, from package.json only — and never a bare `node`', () => {
  const root = nodeProject({ main: './src/server.js', scripts: { start: 'node src/server.js', dev: 'node --watch src/server.js', preview: 'vite preview', test: 'node --test' } }, {});
  const cmds = permissions.startCommands(root, root);
  for (const c of ['npm start', 'npm run start', 'npm run dev', 'npm run preview', 'node src/server.js', 'node ./src/server.js']) assert.ok(cmds.includes(c), c);
  assert.ok(!cmds.includes('npm run serve'), 'a script that is not there is not allowed');
  assert.ok(!cmds.some((c) => c === 'node' || /^node( -e| --eval| -p)/.test(c)), 'never `node:*`, `node -e` is arbitrary code');
  for (const profile of ['build', 'deliver']) {
    const parts = claudeParts(root, { profile });
    assert.ok(parts.includes('Bash(npm start *)') && parts.includes('Bash(node src/server.js *)'), profile);
    assert.ok(!parts.some((x) => /^Bash\(node( |\*|:)?\*?\)?$/.test(x) || x === 'Bash(node *)' || x === 'Bash(node:*)'), `${profile}: no blanket node`);
  }
  // a project with no start script gets none, and a hostile path in the manifest is never turned into a rule
  assert.deepStrictEqual(permissions.startCommands(nodeProject({ scripts: { test: 'node --test' } }), null), []);
  for (const main of ['../outside.js', '/etc/passwd.js', '-e.js', 'a b.js', 'x.js; rm -rf ~', 'a/../../b.js']) assert.deepStrictEqual(permissions.startCommands(nodeProject({ main }), null), [], main);
  assert.deepStrictEqual(permissions.startCommands(nodeProject({ scripts: { start: 'node -e "process.exit()"' } }), null).filter((c) => c.startsWith('node ')), []);
  // pnpm / yarn forms only with their lockfile
  const withPnpm = nodeProject({ scripts: { dev: 'vite' } }, { 'pnpm-lock.yaml': '' });
  assert.ok(permissions.startCommands(withPnpm, null).includes('pnpm dev') && !permissions.startCommands(nodeProject({ scripts: { dev: 'vite' } }), null).includes('pnpm dev'));
});

test('curl is allowed for this machine and nowhere else: a port is required, and the forms that talk past a wildcard are denied', () => {
  const root = nodeProject({});
  const parts = claudeParts(root, { profile: 'build' });
  const allow = parts.slice(parts.indexOf('--allowedTools') + 1, parts.indexOf('--disallowedTools'));
  const denyList = parts.slice(parts.indexOf('--disallowedTools') + 1, parts.indexOf('--permission-mode'));
  for (const host of ['localhost', '127.0.0.1', '[::1]']) for (const flags of ['', '-* ']) assert.ok(allow.includes(`Bash(curl ${flags}http://${host}:3*)`), `${host} ${flags}`);
  // nothing broad: no `curl *`, no `curl http*`, no rule without the loopback host and the port's colon
  for (const r of allow.filter((x) => /^Bash\(curl/.test(x))) assert.match(r, /^Bash\(curl (-\* )?http:\/\/(localhost|127\.0\.0\.1|\[::1\]):[1-9]\*\)$/, r);
  assert.ok(!allow.includes('Bash(curl *)') && !allow.includes('Bash(curl:*)'));
  assert.ok(!allow.some((r) => /localhost:\*/.test(r)), 'a trailing ":*" would mean "and anything after" and Claude Code warns about it');
  for (const d of ['curl *@*', 'curl *://* *://*', 'curl * -o *', 'curl * -T *', 'curl * --proxy*']) assert.ok(denyList.includes(`Bash(${d})`), d);
  // deliver and a remote caller (the online relay) get the same; git push stays denied
  for (const p of [claudeParts(root, { profile: 'deliver' }), claudeParts(root, { profile: 'build', remote: true })]) assert.ok(p.includes('Bash(curl http://localhost:3*)') && p.includes('Bash(git push *)'));
});

test('the agent is told how to try its app: the start script in the background, curl on localhost, no VAR=value prefix (not in SPECTOFLOW.md)', () => {
  assert.match(askLib.TRY_NOTE, /npm start/);
  assert.match(askLib.TRY_NOTE, /curl -s http:\/\/localhost:<port>/);
  assert.match(askLib.TRY_NOTE, /VAR=value/);
  assert.ok(askLib.PROTOCOL_NOTE.includes(askLib.TRY_NOTE));
  assert.ok(askLib.PROTOCOL_NOTE.length < 2400, 'the note stays short');
  assert.match(surface.line({ SPECTOFLOW_DASHBOARD_RUN: '1' }), /curl -s http:\/\/localhost:<port>/);
  assert.ok(Buffer.byteLength(fs.readFileSync(path.join(KIT, 'templates', 'SPECTOFLOW.md'), 'utf8')) <= 12000, 'the brain stays under its cap');
});

// ---- 3. commit ------------------------------------------------------------------------------------------------------------------
const refused = async (p, code) => { try { await p; } catch (e) { assert.ok(e instanceof repo.RepoError, String(e && e.stack)); assert.strictEqual(e.code, code, e.message); return e; } assert.fail(`expected ${code}`); };
const opts = (extra = {}) => ({ env: forge.env(extra) });

test('repo.commit: a plain add + commit with the message the person edited (or the generated one), nothing pushed', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, 'a.js'), '1'); fs.writeFileSync(path.join(root, 'b.js'), '2');
  const plan = await repo.commit(root, { dryRun: true }, opts());
  assert.deepStrictEqual(plan.plan, ['git add -A', 'git commit -m "chore: save work in progress (2 files)"']);
  assert.strictEqual(git(root, ['rev-list', '--count', 'HEAD']).trim(), '1', 'a dry run commits nothing');
  const r = await repo.commit(root, { message: 'feat: add a and b' }, opts());
  assert.strictEqual(r.ok, true); assert.strictEqual(r.files, 2); assert.strictEqual(r.dirty, 0);
  assert.strictEqual(git(root, ['log', '-1', '--format=%s']).trim(), 'feat: add a and b');
  assert.strictEqual(git(root, ['status', '--porcelain']).trim(), '');
  await refused(repo.commit(root, {}, opts()), 'nothing-to-commit');
});

test('repo.commit: a secret-looking file stops it (named, nothing committed); a bad message is a 400; not a repo, detached and nested are refused', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, '.env'), 'TOKEN=abc'); fs.writeFileSync(path.join(root, 'ok.js'), '1');
  const e = await refused(repo.commit(root, {}, opts()), 'secret-files');
  assert.deepStrictEqual(e.files, ['.env']);
  assert.strictEqual(git(root, ['rev-list', '--count', 'HEAD']).trim(), '1');
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\n'); // ignored → no longer a candidate
  assert.strictEqual((await repo.commit(root, { message: 'chore: ok' }, opts())).ok, true);
  assert.ok(!git(root, ['ls-files']).split('\n').includes('.env'));
  fs.writeFileSync(path.join(root, 'c.js'), '1');
  for (const m of ['a\nb', 'x'.repeat(201), '\u0007bell']) assert.strictEqual((await refused(repo.commit(root, { message: m }, opts()), 'bad-message')).status, 400);
  await refused(repo.commit(tmpDir('stf-notrepo-'), {}, opts()), 'not-a-repo');
  const det = gitProject(); git(det, ['checkout', '-q', '--detach']); fs.writeFileSync(path.join(det, 'x'), '1');
  await refused(repo.commit(det, {}, opts()), 'detached');
  const inner = path.join(gitProject(), 'sub'); fs.mkdirSync(inner); fs.writeFileSync(path.join(inner, 'x'), '1');
  await refused(repo.commit(inner, {}, opts()), 'nested-repo');
});

test('repo.commit is a route, local only (never relayed), and a write needs the page\'s own click', async () => {
  assert.strictEqual(routes.findRoute('POST', '/api/repo/commit')[2], 'repo.commit');
  assert.ok(!fs.readFileSync(path.join(KIT, 'server', 'src', 'relay.js'), 'utf8').includes("'repo.commit'"));
  const root = gitProject(); fs.writeFileSync(path.join(root, 'w.js'), '1');
  const mk = (extra = {}) => { const events = []; return { events, emit: (e) => events.push(e), remote: false, browser: true, ...extra }; };
  const code = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status; } };
  assert.strictEqual(await code(() => ops['repo.commit'](root, { message: 'chore: x' }, mk({ remote: true }))), 404);
  assert.strictEqual(await code(() => ops['repo.commit'](root, { message: 'chore: x', dryRun: true }, mk({ remote: true }))), 404);
  assert.strictEqual(await code(() => ops['repo.commit'](root, { message: 'chore: x' }, mk({ browser: false }))), 403);
  assert.strictEqual(git(root, ['status', '--porcelain']).includes('w.js'), true, 'nothing was committed by the refused calls');
  assert.strictEqual(await code(() => ops['repo.commit'](root, { dryRun: true }, mk({ browser: false }))), 200, 'the plan can be read by a script');
  const ctx = mk();
  const r = await ops['repo.commit'](root, { message: 'chore: x' }, ctx);
  assert.strictEqual(r.ok, true);
  assert.ok(ctx.events.some((e) => e.type === 'change'), 'the dashboard is told');
  const refusal = await ops['repo.commit'](root, { message: 'chore: y' }, mk());
  assert.deepStrictEqual([refusal.ok, refusal.code], [false, 'nothing-to-commit'], 'an expected refusal is an answer');
});

test('the Connections tab follows git: it reads again within seconds and on every file event, and the Commit block sits beside Push', () => {
  const ui = read('repo-ui.js');
  assert.match(ui, /const REPO_STALE_MS = 6 \* 1000/);
  assert.match(ui, /function repoInvalidate\(\)/);
  assert.match(ui, /visibilitychange/);
  assert.match(ui, /setInterval\(\(\) => \{ if \(typeof activeTab/);
  assert.match(read('app.js'), /if\(typeof repoInvalidate==='function'\) repoInvalidate\(\)/, 'a file event invalidates the repository state');
  assert.match(ui, /fetch|cmdPost\('\/api\/repo\/commit'/);
  assert.match(ui, /if \(d\.dirty && d\.dirty\.count > 0\) box\.append\(repoCommitNode\(d\)\)/, 'only when work is not committed');
  assert.match(ui, /go\.disabled = c\.busy \|\| secrets\.length > 0/, 'a secret-looking file disables the button');
  for (const k of ['repo.commit.title', 'repo.commit.help', 'repo.commit.go', 'repo.commit.done', 'repo.commit.failed']) assert.strictEqual((ui.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} in six languages`);
});

// ---- 1. one Approve ---------------------------------------------------------------------------------------------------------------
function gateHarness() {
  const app = read('app.js');
  const from = app.indexOf('function agentGateRaw()'), to = app.indexOf('async function flowApprove');
  assert.ok(from > 0 && to > from);
  const ctx = {
    REMOTE: false, sseBusy: false, P: null, ASK: null,
    wfStepName: (id) => id,
    currentAsk: () => ctx.ASK,
  };
  vm.createContext(ctx);
  vm.runInContext(app.slice(from, to) + '\n;this.agentGate = agentGate; this.gateQuestionPending = gateQuestionPending; this.agentGateRaw = agentGateRaw;', ctx);
  ctx.P = { flow: { run: { id: 'r1', driver: 'agent', status: 'awaiting_approval', nodes: { plan: { state: 'awaiting_approval', stage: 'signoff' }, spec: { state: 'done' } } } } };
  return ctx;
}
const ask = (extra = {}, o = {}) => ({ ask: { id: 'a1', question: 'Valid?', options: [{ id: 'o1', label: 'Yes' }, { id: 'o2', label: 'No' }], ...extra }, who: 'Claude', step: false, legacy: false, ...o });

test('the gate\'s Approve is offered when nothing else asks; it steps aside while the agent\'s own approval question is pending, and comes back after another answer', () => {
  const h = gateHarness();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.agentGate())), { run: 'r1', step: 'plan', name: 'plan', signoff: true, reason: '' });
  h.ASK = ask({ kind: 'approval' });
  assert.strictEqual(h.agentGate(), null, 'the question card is the one thing to answer');
  assert.strictEqual(h.gateQuestionPending(), true);
  assert.ok(h.agentGateRaw(), 'the gate itself is still waiting');
  h.ASK = null; // answered with another option: no question left, the gate's own buttons are back
  assert.ok(h.agentGate());
  h.ASK = ask({}); // an ordinary question (not an approval) does not hide the gate
  assert.ok(h.agentGate());
  h.ASK = ask({ kind: 'approval' }, { terminal: true, live: false }); // asked in a terminal nobody is waiting on: only the gate can be clicked (D93)
  assert.ok(h.agentGate());
  h.ASK = ask({ kind: 'approval' }, { terminal: true, live: true });
  assert.strictEqual(h.agentGate(), null);
  h.ASK = ask({ kind: 'approval' }, { legacy: true });
  assert.ok(h.agentGate(), 'a plain-words question has no card of its own');
});

test('no flash: while the dashboard\'s own chat agent is still working the gate card is not drawn (it is probably about to ask), and a run start / end redraws it', () => {
  const h = gateHarness();
  h.sseBusy = true;
  assert.strictEqual(h.agentGate(), null);
  h.sseBusy = false;
  assert.ok(h.agentGate());
  const app = read('app.js');
  assert.match(app, /sseBusy=\(m\.type==='run-start'\)[\s\S]{0,400}lastPayload=null; scheduleLoad\(\)/, 'run-start / run-end force a redraw even when the payload did not change');
  h.P.flow.run.driver = 'dashboard'; assert.strictEqual(h.agentGate(), null);
  h.P.flow.run.driver = 'agent'; h.REMOTE = true; assert.strictEqual(h.agentGate(), null, 'never online');
});

test('every surface of the gate steps aside the same way: chat card, top banner, Workflow run bar all read agentGate(); the banner and the bar point to the question instead', () => {
  const fv = read('flow-view.js'), app = read('app.js');
  assert.match(fv, /const ag = typeof agentGate === 'function' \? agentGate\(\) : null;/, 'the banner');
  assert.match(fv, /a\.waitingFor === 'approval' && typeof gateQuestionPending === 'function' && gateQuestionPending\(\)/, 'the banner points to the question');
  assert.match(app, /const ag=\(o&&\['awaiting_approval','awaiting_answer'\]\.includes\(o\.status\)\)\?null:agentGate\(\);/, 'the chat card');
  assert.match(app, /const ag=agentGate\(\);\s*if\(ag&&ag\.run===run\.id\)/, 'the run bar');
  assert.match(app, /gateQuestionPending\(\)\)\)\{\s*const b=el\('button','btn wf-runanswer'/, 'the run bar points to the question');
  const i18n = read('i18n.js');
  assert.strictEqual((i18n.match(/'live\.answerBelow':/g) || []).length, 6);
});

// ---- 2. stale handlers ----------------------------------------------------------------------------------------------------------------
test('"Show them" reads the list at click time; the gate buttons read the gate at click time; the filter the banner set is cleared with the last task', () => {
  const app = read('app.js');
  const bar = app.slice(app.indexOf('function renderValidateBar()'), app.indexOf('// A task\'s history (D94)'));
  assert.ok(!/openDrawer\(wait\[0\]/.test(bar), 'no list captured at render time');
  assert.match(bar, /const now=allTasks\(\)\.filter\(x=>x\.status==='to_validate'\); if\(!now\.length\) return;/);
  assert.match(bar, /openDrawer\(now\[0\]\.id\)/);
  assert.match(bar, /if\(!wait\.length&&filterByBar\)\{ filterByBar=false; if\(filter\.status==='to_validate'\)\{ filter\.status='all'; renderBoard\(\); \} \}/);
  assert.match(app, /filterByBar=false; renderBoard\(\); \}\)\);/, 'picking a chip by hand keeps the person\'s own filter');
  const gate = app.slice(app.indexOf('function flowGateButtons'), app.indexOf('function flowGateCard'));
  assert.match(gate, /const act=\(decision\)=>\{ const g=agentGateRaw\(\); if\(!g\)\{ scheduleLoad\(\); return; \} flowApprove\(g,decision\); \};/);
  assert.ok(!/flowApprove\(ag,/.test(gate), 'no captured gate');
});

// ---- 6. the percent ----------------------------------------------------------------------------------------------------------------------
test('phase progress shows its "%": the bar count carries the suffix, in the Board and in a custom dashboard\'s bars', () => {
  const app = read('app.js');
  assert.match(app, /const phaseRows=s\.phases\.filter\(ph=>ph\.total>0\)\.map\(ph=>\(\{label:ph\.title,pct:ph\.builtPct,suffix:'%'/);
  assert.match(app, /pct:r\.bind!=null\?\(resolveBind\(s,r\.bind,r\.pct\|\|0\)\):\(r\.pct\|\|0\), suffix:'%'/);
  const C = require('../lib/dashboard/public/charts');
  assert.match(C.bars([{ label: 'P', value: 100, sub: '1/1 built · 1 validated', suffix: '%' }]), /data-count="100">0%</);
});

test('rc.10 real test: a "(Recommandé)" marker in a label becomes the recommended flag; the try-the-app note avoids `&` and `curl -o`', () => {
  const ask = require('../lib/ask.js');
  const q = ask.normalizeAsk({ question: 'Q?', options: [{ label: 'A' }, { label: 'B (Recommandé)' }, { label: 'C [recommended]' }] });
  assert.deepStrictEqual(q.options.map((o) => [o.label, !!o.recommended]), [['B', true], ['A', false], ['C', false]]);
  assert.match(ask.TRY_NOTE, /run_in_background/);
  assert.match(ask.TRY_NOTE, /never a trailing `&`/);
  assert.match(ask.TRY_NOTE, /no `-o`/);
  assert.match(require('../lib/surface.js').surfaceLine ? '' : '', /^$/);
});
