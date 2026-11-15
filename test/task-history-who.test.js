'use strict';
// D94: a task keeps its history in the plan; the run says which agent and model work; capabilities have plain names in six languages.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const store = require('../lib/store');
const who = require('../lib/flow/who');
const flow = require('../lib/flow');
const flowCli = require('../lib/flow/cli');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];
const dict = (() => { const ctx = {}; vm.createContext(ctx); vm.runInContext(read('i18n.js').replace(/^'use strict';/, '') + '\n;this.I18N = I18N;', ctx); return ctx.I18N; })();
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

// ---- the history lines ----
const PLAN = '# Plan\n\n## Build\n\n- [ ] T-001 First @dev\n  - note: a comment\n- [ ] T-002 Second @dev\n';
function plan() { const d = tmpDir('stf-hist-'); fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true }); fs.mkdirSync(path.join(d, 'plans')); fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), '{}'); fs.writeFileSync(path.join(d, 'plans', 'p.md'), PLAN); return d; }
const text = (d) => fs.readFileSync(path.join(d, 'plans', 'p.md'), 'utf8');

test('a history line parses (time, from → to, who, note) and is not a comment', () => {
  const l = store.parseLogLine('  - log: 2026-11-15 13:31 in_progress → to_validate @claude-code · implemented X; check Y');
  assert.deepStrictEqual(l, { at: '2026-11-15 13:31', from: 'in_progress', to: 'to_validate', by: 'claude-code', note: 'implemented X; check Y' });
  assert.deepStrictEqual(store.parseLogLine('  - log: 2026-11-15 todo -> done'), { at: '2026-11-15', from: 'todo', to: 'done', by: null, note: '' });
  assert.strictEqual(store.parseLogLine('  - note: log: not one'), null);
  const t = store.parsePlan('## P\n- [ ] T-1 x\n  - note: hello\n  - log: 2026-11-15 13:31 todo → in_progress @me\n  - log: nonsense\n')[0].tasks[0];
  assert.strictEqual(t.history.length, 1);
  assert.deepStrictEqual(t.comments, ['hello', 'log: nonsense'], 'a line that is not a history entry stays a comment');
});

test('setTaskStatus: the task line and its history line in ONE write; nothing when the status is the same; text kept to one clean line', () => {
  const d = plan();
  const r1 = store.setTaskStatus(d, 'p.md', 'T-001', 'in_progress', { by: 'Claude Code!', note: 'line one\nline two  \t with   spaces' });
  assert.deepStrictEqual(r1, { changed: true, from: 'todo' });
  assert.match(text(d), /- \[ \] T-001 First @dev %in_progress\n  - note: a comment\n  - log: \d{4}-\d{2}-\d{2} \d{2}:\d{2} todo → in_progress @Claude-Code- · line one line two with spaces\n- \[ \] T-002/);
  const before = text(d);
  assert.deepStrictEqual(store.setTaskStatus(d, 'p.md', 'T-001', 'in_progress', { by: 'x' }), { changed: false, from: 'in_progress' });
  assert.strictEqual(text(d), before, 'no change, no write');
  assert.deepStrictEqual(store.setTaskStatus(d, 'p.md', 'T-404', 'done'), { changed: false, from: null });
  store.setTaskStatus(d, 'p.md', 'T-001', 'to_validate', { by: 'me', note: 'x'.repeat(500) });
  const t = store.readPlans(d)[0].phases[0].tasks[0];
  assert.deepStrictEqual(t.history.map((h) => h.to), ['in_progress', 'to_validate']);
  assert.strictEqual(t.history[1].note.length, 300);
  assert.deepStrictEqual(t.comments, ['a comment']);
  store.setTaskStatus(d, 'p.md', 'T-001', 'done', { by: 'me' });
  assert.match(text(d), /- \[x\] T-001 First @dev\n/);
});

// ---- who is working ----
test('who: the agent says --by / --model; the environment fills what is left out; nothing is guessed', () => {
  assert.deepStrictEqual(who.normalize({ by: 'claude-code', model: 'claude-sonnet-5-5' }, {}), { agent: 'claude-code', label: 'Claude Code', model: 'claude-sonnet-5-5' });
  assert.deepStrictEqual(who.normalize({ by: 'Codex' }, {}), { agent: 'codex', label: 'Codex', model: null });
  assert.deepStrictEqual(who.normalize({}, { CLAUDECODE: '1' }), { agent: 'claude-code', label: 'Claude Code', model: null }, 'Claude Code sets CLAUDECODE');
  assert.deepStrictEqual(who.normalize({}, { CLAUDECODE: '1', ANTHROPIC_MODEL: 'sonnet' }).model, 'sonnet');
  assert.strictEqual(who.normalize({}, {}), null, 'nothing known: nothing shown');
  assert.strictEqual(who.normalize({ by: 'codex' }, { CLAUDECODE: '1', ANTHROPIC_MODEL: 'sonnet' }).model, null, 'another agent never borrows the environment\'s model');
  // data from an agent is bounded and stripped of markup characters
  const odd = who.normalize({ by: 'my own agent', model: '<b>x</b> gpt-5' }, {});
  assert.deepStrictEqual([odd.agent, odd.label], ['my-own-agent', 'my own agent']);
  assert.ok(!/[<>]/.test(odd.model) && odd.model.endsWith('gpt-5'), odd.model);
});

const KIT = path.resolve(__dirname, '..');
function project() {
  const d = tmpDir('stf-who-');
  fs.writeFileSync(path.join(d, 'package.json'), '{"scripts":{"test":"node --test"}}');
  const r = spawnSync(process.execPath, [path.join(KIT, 'bin', 'spectoflow.js'), 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: tmpDir('stf-who-home-') } });
  assert.strictEqual(r.status, 0, r.stderr);
  const cp = path.join(d, '.spectoflow', 'config.json'); const cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); cfg.workflowReview = 'done'; fs.writeFileSync(cp, JSON.stringify(cfg));
  return d;
}
async function sf(d, args) { const lines = []; const code = await flowCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; }

test('next --by --model is kept on the run and on the step that starts; the dashboard\'s read of the run carries it', async () => {
  const d = project();
  await sf(d, ['next', '--request', 'Fix the typo', '--facts', 'size=quick,type=bugfix', '--by', 'claude-code', '--model', 'claude-sonnet-5-5']);
  const run = flow.overview(d).run;
  assert.deepStrictEqual([run.by.agent, run.by.label, run.by.model], ['claude-code', 'Claude Code', 'claude-sonnet-5-5']);
  const running = Object.values(run.nodes).filter((n) => n.state === 'running');
  assert.ok(running.length);
  for (const n of running) assert.strictEqual(n.by.model, 'claude-sonnet-5-5', 'the step carries who started it');
  // another `next` with no flags keeps what the run was told; a later --model changes it
  await sf(d, ['next']);
  assert.strictEqual(flow.overview(d).run.by.model, 'claude-sonnet-5-5');
  await sf(d, ['next', '--model', 'claude-opus-4-7']);
  assert.strictEqual(flow.overview(d).run.by.model, 'claude-opus-4-7');
  const j = JSON.parse((await sf(d, ['flow', 'status', '--json'])).out);
  assert.strictEqual(j.by.model, 'claude-opus-4-7');
});

// ---- plain-language capabilities ----
function capsModule(lang) {
  const ctx = { module: { exports: {} }, el: () => ({}) };
  ctx.t = (key, vars) => (dict[lang] && dict[lang][key]) || dict.en[key] || key;
  vm.createContext(ctx);
  vm.runInContext(read('caps.js'), ctx);
  return ctx.module.exports;
}

test('every capability has a plain name and a one-sentence explanation in six languages; unknown ids are shown as they are', () => {
  const { CAP_IDS, capLabel, capWhat } = capsModule('en');
  assert.strictEqual(capLabel('intake'), 'Understanding the request');
  assert.ok(CAP_IDS.length >= 13);
  for (const l of LANGS) {
    const c = capsModule(l);
    for (const id of CAP_IDS) {
      assert.ok(dict[l][`cap.${id}`] && dict[l][`cap.${id}.what`], `${l}: ${id} is missing`);
      assert.notStrictEqual(c.capLabel(id), id, `${l}: ${id} must not be shown as the raw id`);
      assert.ok(c.capWhat(id).length > 25, `${l}: ${id} has a real sentence`);
    }
  }
  assert.strictEqual(capLabel('my-own-capability'), 'my-own-capability');
  assert.strictEqual(capWhat('my-own-capability'), '');
  const sameInFrench = capsModule('fr').capLabel('intake');
  assert.notStrictEqual(sameInFrench, capLabel('intake'));
});

test('the ids of the capability palette in capabilities.md are exactly the ones the dashboard names', () => {
  const md = fs.readFileSync(path.join(KIT, 'templates', 'capabilities.md'), 'utf8');
  const palette = md.match(/^Palette:\s*(.+)$/m)[1].replace(/\.$/, '').split('·').map((s) => s.trim());
  assert.deepStrictEqual([...palette].sort(), [...capsModule('en').CAP_IDS].sort());
});

test('the dashboard shows the plain name wherever a capability appears', () => {
  const app = read('app.js'), fv = read('flow-view.js');
  assert.match(app, /capChip\(a\.capability,'cc'\)/, 'agent cards');
  assert.match(app, /capChip\(s\.capability,'cc'\)/, 'skill cards');
  assert.match(app, /capLabel\(st\.cap\)/, 'the Info tab\'s workflow list');
  assert.match(fv, /capLabel\(s\.cap\)/, 'the step drawer');
  assert.match(read('index.html'), /<script src="\/caps\.js"><\/script>/);
});

// ---- the new strings: six languages, same placeholders, and every literal t('…') the new code uses exists ----
const NEW = Object.keys(dict.en).filter((k) => /^(follow\.|who\.|cap\.|sd\.work|wf\.inProgress|wf\.waitingYou|wf\.stopped|wf\.glance|task\.history|task\.working)/.test(k));
test('the D94 strings exist once per language with the same {placeholders}', () => {
  assert.ok(NEW.length >= 50, `found ${NEW.length}`);
  const src = read('i18n.js');
  for (const k of NEW) {
    assert.strictEqual((src.match(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g')) || []).length, 6, `${k} defined once per language`);
    for (const l of LANGS) {
      assert.ok(typeof dict[l][k] === 'string' && dict[l][k].length, `${l}.${k} is empty`);
      assert.strictEqual(placeholders(dict[l][k]), placeholders(dict.en[k]), `${l}.${k} has other {placeholders}`);
    }
  }
  for (const f of ['flow-view.js', 'app.js', 'caps.js']) for (const m of read(f).matchAll(/\bt\('((?:follow|who|sd\.work|wf\.inProgress|wf\.waitingYou|wf\.stopped|wf\.glance|task\.history|task\.working)[\w.]*)'/g)) assert.ok(m[1] in dict.en, `${f} uses t('${m[1]}') — missing`);
  for (const k of ['follow.lead.working', 'follow.lead.idle', 'follow.bringing', 'follow.error', 'follow.agent']) assert.ok(k in dict.en, k);
});

test('the new styles keep to the rules: no gradients, motion off under prefers-reduced-motion', () => {
  const css = read('styles.css');
  const d94 = css.slice(css.indexOf('D94: the agent'));
  assert.ok(d94.length > 1000);
  assert.ok(!/gradient\(/.test(d94), 'flat fills only');
  assert.match(d94, /prefers-reduced-motion: reduce\) \{ \.wf-mini\.run-running, \.follow-live::before \{ animation:none; \}/);
});
