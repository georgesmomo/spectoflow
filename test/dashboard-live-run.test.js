'use strict';
// D91 — the dashboard shows a run an agent drives from its own terminal (`spectoflow next` / `done`), live and in plain words:
//   · the hub watches .spectoflow/runs/ (inside each run's folder too) and ignores scratch / lock files;
//   · project.read carries the run with its plan, the reasons, the hand-off notes;
//   · stats.js counts every status an agent really writes, and says what the run is doing;
//   · flow-view.js (the work-in-progress bar, the run's plan, the step drawer) speaks every language.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');
const registry = require('../lib/registry');
const store = require('../lib/store');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const HUB = path.join(KIT, 'lib', 'dashboard', 'hub-server.js');
const PUB = path.join(KIT, 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dict = (() => { const ctx = {}; vm.createContext(ctx); vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx); return ctx.I18N; })();
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

// ---- the hub: what wakes the dashboard up ----
function startHub(home, port) {
  return new Promise((resolve) => {
    const srv = spawn('node', [HUB], { env: { ...process.env, SPECTOFLOW_HOME: home, SPECTOFLOW_PORT: String(port) } });
    srv.stdout.on('data', (d) => { if (/hub →/.test(d.toString())) resolve(srv); });
  });
}
function events(port, id, sink) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/api/events?p=${id}` }, (res) => {
      res.on('data', (c) => { for (const m of String(c).matchAll(/data: (.*)\n/g)) { try { sink.push(JSON.parse(m[1])); } catch { /* partial */ } } });
      resolve(req);
    });
  });
}
const changes = (sink) => sink.filter((e) => e.type === 'change').length;
const getJSON = (port, p) => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: p }, (res) => { let b = ''; res.on('data', (c) => b += c); res.on('end', () => resolve(JSON.parse(b))); }));

test('the hub reloads the dashboard for a run an agent drives (inside runs/<id>/) — and not for scratch or lock files', async () => {
  const home = tmpDir('stf-live-home-');
  const root = tmpDir('stf-live-proj-');
  execFileSync('node', [BIN, 'init', root], { stdio: 'pipe' });
  const entry = registry.addProject(root, path.join(home, 'dashboard'));
  const port = 5500 + Math.floor(Math.random() * 90);
  const srv = await startHub(home, port);
  const sink = [];
  const req = await events(port, entry.id, sink);
  const env = { ...process.env, SPECTOFLOW_HOME: home };
  try {
    await sleep(300);
    // 1. noise: a write-then-rename scratch file, a lock, an editor swap file — nothing to refresh
    fs.writeFileSync(path.join(root, '.spectoflow', 'runtime.json.123.ab12cd.tmp'), '{}');
    fs.writeFileSync(path.join(root, '.spectoflow', 'something.lock'), '1');
    fs.writeFileSync(path.join(root, '.spectoflow', '.workflow.md.swp'), 'x');
    await sleep(600);
    assert.strictEqual(changes(sink), 0, 'scratch / lock / swap files are not a change');
    // 2. an agent starts a run: runs/ did not exist — the hub starts watching it
    execFileSync('node', [BIN, 'next', '--request', 'add a thing', '--facts', 'size=quick,type=feature'], { cwd: root, env, stdio: 'pipe' });
    await sleep(700);
    assert.ok(changes(sink) >= 1, 'a new run is seen');
    // 3. a step finishes: state.json changes INSIDE runs/<id>/ — a non-recursive watch of .spectoflow would never see it
    const before = changes(sink);
    execFileSync('node', [BIN, 'done', 'develop', '--summary', 'Wrote the thing; all green.', '--artifact', 'src/thing.js'], { cwd: root, env, stdio: 'pipe' });
    await sleep(700);
    assert.ok(changes(sink) > before, 'a step reported done inside a run folder reaches the dashboard');
    // 4. project.read carries the run: plan, reasons, hand-off note, artifacts, log
    const p = await getJSON(port, `/api/project?p=${entry.id}`);
    const run = p.flow.run;
    assert.ok(run && run.driver === 'agent' && run.order.length >= 3);
    assert.ok(run.createdAt && run.updatedAt);
    assert.strictEqual(run.nodes.develop.state, 'done');
    assert.strictEqual(run.nodes.develop.summary, 'Wrote the thing; all green.');
    assert.deepStrictEqual(run.nodes.develop.artifacts, ['src/thing.js']);
    assert.ok(run.nodes.develop.startedAt && run.nodes.develop.endedAt);
    const spec = run.nodes.spec;
    assert.strictEqual(spec.state, 'skipped');
    assert.strictEqual(spec.whyCode, 'when', 'a step that was not needed says so, with the code the page translates');
    assert.ok(spec.when && spec.why, 'the condition and the plain reason travel with it');
    assert.ok(run.log.some((e) => e.type === 'done' && e.node === 'develop'), 'the tail of the log');
  } finally { req.destroy(); srv.kill(); }
});

// ---- what the page counts and says ----
const stats = require('../lib/dashboard/public/stats');

test('a plan line is counted whatever word the agent writes after %: in-progress, review, doing…', () => {
  const plan = [
    '## Phase', '',
    '- [ ] T-001 a @dev %in-progress', '- [ ] T-002 b %doing', '- [ ] T-003 c %review', '- [ ] T-004 d %to-validate',
    '- [ ] T-005 e %To_Analyze', '- [ ] T-006 f %blocked', '- [ ] T-007 g', '- [x] T-008 h', '- [ ] T-009 i %done', '- [ ] T-010 j %something-odd',
  ].join('\n');
  const phases = store.parsePlan(plan);
  const s = stats.stats({ plans: [{ file: 'p.md', phases }] });
  assert.strictEqual(s.byStatus.in_progress, 2, 'in-progress and doing');
  assert.strictEqual(s.byStatus.to_validate, 2, 'review and to-validate');
  assert.strictEqual(s.byStatus.to_analyze, 1);
  assert.strictEqual(s.byStatus.blocked, 1);
  assert.strictEqual(s.byStatus.todo, 1);
  assert.strictEqual(s.byStatus.done, 2, '[x] and %done');
  assert.strictEqual(s.byStatus.something_odd, 1, 'an unknown word is kept, not lost');
  assert.deepStrictEqual(s.toAsk.map((t) => t.id).sort(), ['T-003', 'T-004', 'T-005']);
  // a line that was written with a synonym is rewritten with the canonical word, nothing else on it changes
  assert.match(store.buildTaskLine(phases[0].tasks[0]), /%in_progress/);
  assert.strictEqual(stats.normalizeStatus(' In-Progress '), 'in_progress');
  assert.strictEqual(stats.normalizeStatus(''), 'todo');
});

function runOf(states, extra = {}) {
  const ids = Object.keys(states);
  return { id: 'r1', status: 'running', driver: 'agent', request: 'build it', createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:05:00.000Z', order: ids, nodes: Object.fromEntries(ids.map((id) => [id, { name: id[0].toUpperCase() + id.slice(1), state: states[id] }])), ...extra };
}
const at = (iso) => Date.parse(iso);

test('flowActivity: which step is on, how far along, who waits for whom, when a run looks abandoned', () => {
  const a = stats.flowActivity(runOf({ spec: 'done', plan: 'skipped', develop: 'running', review: 'pending' }), at('2026-01-01T10:06:00.000Z'));
  assert.strictEqual(a.active, true);
  assert.strictEqual(a.current.id, 'develop');
  assert.strictEqual(a.total, 3, 'a skipped step is not planned work');
  assert.strictEqual(a.done, 1);
  assert.strictEqual(a.stale, false);
  assert.strictEqual(a.waiting, null);
  // between two steps: the agent has not asked for the next one yet
  const between = stats.flowActivity(runOf({ spec: 'done', develop: 'pending' }), at('2026-01-01T10:06:00.000Z'));
  assert.strictEqual(between.current, null);
  assert.strictEqual(between.next.id, 'develop');
  // waiting for the person
  const gate = stats.flowActivity(runOf({ spec: 'done', plan: 'awaiting_approval' }, { status: 'awaiting_approval' }), at('2026-01-01T10:06:00.000Z'));
  assert.strictEqual(gate.waitingFor, 'approval');
  assert.strictEqual(gate.current.id, 'plan');
  const ask = stats.flowActivity(runOf({ spec: 'awaiting_answer' }, { status: 'awaiting_answer' }), at('2026-01-01T10:06:00.000Z'));
  assert.strictEqual(ask.waitingFor, 'answer');
  // untouched for 40 minutes: still shown, flagged
  assert.strictEqual(stats.flowActivity(runOf({ develop: 'running' }), at('2026-01-01T10:45:00.000Z')).stale, true);
  // finished: not active
  const done = stats.flowActivity(runOf({ spec: 'done' }, { status: 'done' }), at('2026-01-01T10:06:00.000Z'));
  assert.strictEqual(done.active, false); assert.strictEqual(done.finished, true);
  assert.strictEqual(stats.flowActivity(null, 0), null);
});

test('stats: "In progress" has the running step to show, only while the run is on', () => {
  const live = stats.stats({ plans: [], flow: { run: runOf({ develop: 'running' }) } });
  assert.strictEqual(live.running.flow.current.name, 'Develop');
  assert.strictEqual(stats.stats({ plans: [], flow: { run: runOf({ develop: 'done' }, { status: 'done' }) } }).running.flow, null, 'a finished run is not "running"');
});

// ---- the page speaks every language ----
const NEW_KEYS = Object.keys(dict.en).filter((k) => /^(live|rv|sd|wf\.view|wf\.plain|wf\.cond|wf\.val|notify\.flow|kpi\.stepNow)/.test(k));

test('the work-in-progress, run-plan and step-drawer strings exist in six languages with the same {placeholders}', () => {
  assert.ok(NEW_KEYS.length >= 100, `found ${NEW_KEYS.length}`);
  const src = read('i18n.js');
  for (const k of NEW_KEYS) {
    assert.strictEqual((src.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} defined once per language`);
    for (const l of LANGS) {
      assert.ok(typeof dict[l][k] === 'string' && dict[l][k].length, `${l}.${k} is empty`);
      assert.strictEqual(placeholders(dict[l][k]), placeholders(dict.en[k]), `${l}.${k} has other {placeholders} than English`);
    }
  }
});

test('every t(\'…\') literal the new client files use exists', () => {
  for (const f of ['flow-view.js']) for (const m of read(f).matchAll(/\bt\('([\w.]+)'/g)) if (!m[1].endsWith('.')) assert.ok(m[1] in dict.en, `${f} uses t('${m[1]}') — missing`);
  // keys built from a prefix
  for (const k of ['rv.check.test', 'rv.check.health', 'rv.check.artifact', 'wf.plain.gate.user', 'wf.plain.gate.policy', 'wf.plain.check.test', 'wf.plain.check.health', 'wf.plain.check.artifact', 'wf.plain.profile.read', 'wf.plain.profile.build', 'wf.plain.profile.deliver',
    'rv.why.disabled', 'rv.why.moduleMissing', 'rv.why.when', 'rv.why.declined']) assert.ok(k in dict.en, k);
  for (const s of ['pending', 'running', 'done', 'skipped', 'failed', 'blocked', 'awaiting_approval', 'awaiting_answer', 'interrupted', 'paused', 'cancelled']) assert.ok(`wf.state.${s}` in dict.en);
});

function viewModule(lang) {
  const ctx = { module: { exports: {} }, setInterval() {}, document: { documentElement: {} }, P: {}, window: {}, Notification: undefined, SpectoStats: stats };
  ctx.currentLang = lang;
  ctx.t = (key, vars) => { let s = (dict[lang] && dict[lang][key]) || dict.en[key] || key; if (vars) for (const k in vars) s = s.split('{' + k + '}').join(String(vars[k])); return s; };
  vm.createContext(ctx);
  vm.runInContext(read('flow-view.js'), ctx);
  return ctx.module.exports;
}

test('a `when:` condition is explained in plain words, in the viewer\'s language', () => {
  const en = viewModule('en');
  assert.strictEqual(en.fvPlainWhen('size>=standard&&type!=bugfix'), 'It runs only when the change is standard or bigger and the request is not a bug fix.');
  assert.strictEqual(en.fvPlainWhen('type=new|feature&&size>=standard'), 'It runs only when the request is a new app or a feature and the change is standard or bigger.');
  assert.strictEqual(en.fvPlainWhen('touches=auth|payment|secrets'), 'It runs only when it involves sign-in and accounts or payments or secrets.');
  assert.strictEqual(en.fvPlainWhen('target!=none'), 'It runs only when something is to be delivered.');
  assert.strictEqual(en.fvPlainWhen('size>=standard||type=new'), 'It runs only when the change is standard or bigger or the request is a new app.');
  assert.match(en.fvPlainWhen('weird>=1'), /weird >= 1/, 'an unknown fact is shown, not hidden');
  const fr = viewModule('fr');
  assert.strictEqual(fr.fvPlainWhen('size>=standard&&type!=bugfix'), 'Elle ne tourne que lorsque le changement est standard ou plus grand et la demande n’est pas un correctif de bug.');
  // a skipped step is explained from its CODE, in the viewer's language — not from the server's English text
  assert.match(fr.fvWhy({ state: 'skipped', whyCode: 'disabled', why: 'switched off in your workflow' }), /Désactivée/);
  assert.match(fr.fvWhy({ state: 'skipped', whyCode: 'when', when: 'size>=standard', why: 'small change' }), /Inutile pour cette demande.*le changement est standard ou plus grand/);
  assert.strictEqual(en.fvWhy({ state: 'skipped', whyCode: 'other', why: 'skipped at the user\'s request' }), 'skipped at the user\'s request');
});

test('every language gives a sentence for every condition the engine knows', () => {
  for (const l of LANGS) {
    const m = viewModule(l);
    for (const when of ['size=quick', 'size>=major', 'size<=standard', 'size>quick', 'size<major', 'size!=quick', 'type=bugfix', 'type!=docs', 'touches=db|api|ui', 'touches!=auth', 'target=local', 'target!=platform', 'target=vps', 'rigor=critical', 'rigor>=product', 'rigor!=prototype', 'mode=yolo', 'mode!=manual']) {
      const s = m.fvPlainWhen(when);
      assert.ok(!/wf\.(cond|val)\./.test(s) && !/\{\w+\}/.test(s), `${l}: ${when} → ${s}`);
    }
  }
});

// ---- wiring ----
test('the page is wired: the live bar, the run view, the drawer — and the old popover is gone', () => {
  const html = read('index.html'), app = read('app.js'), css = read('styles.css');
  assert.ok(html.includes('id="liveBar"'));
  assert.ok(html.indexOf('/dom-patch.js') > -1 && html.indexOf('/dom-patch.js') < html.indexOf('/app.js'));
  assert.ok(html.indexOf('/flow-view.js') > -1 && html.indexOf('/flow-view.js') < html.indexOf('/app.js'));
  assert.ok(!html.includes('id="wfPop"') && !/wf-pop\b/.test(css) && !/wfPopFill|positionWfPop|renderWfPop/.test(app), 'the popover is replaced by the drawer');
  assert.match(app, /openStepDrawer\(s\.id\)/, 'a step of the file view opens the drawer');
  assert.match(app, /fvRunPlan\(run\)/, 'the Workflow tab draws the run\'s plan when a run exists');
  assert.match(app, /renderLive\(\)/);
  assert.match(app, /fvNotifyEnd\(\)/, 'a notification when the run ends');
  assert.match(read('flow-view.js'), /function fvBanner\(\)/);
});

test('refreshing no longer blinks: nothing is rebuilt that did not change', () => {
  const app = read('app.js');
  assert.match(app, /text===lastPayload/, 'an identical payload re-renders nothing');
  assert.match(app, /smartRender\(\['#overview'\],renderOverview\)/, 'the big sections are merged into the page, not replaced');
  assert.match(app, /function countUp\(node\)[\s\S]*?if\(renderedOnce\)\{ node\.textContent=target\+suffix; return; \}/, 'the percentage bars count up on the first paint only');
  assert.ok(!/kanbanExpanded\.clear\(\);\s*\/\/ a full SSE-driven reload/.test(app), 'a refresh does not collapse what the viewer opened');
  assert.match(app, /const inOrder = wanted\.length/, 'the nav tabs are not taken out and put back at every refresh');
  assert.match(read('i18n.js'), /if\(el\.textContent!==v\) el\.textContent=v/, 'static texts are written only when they differ');
});
