'use strict';
// Per-viewer UI preferences live in the dashboard workspace, not in the committed config.json (D82).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-prefs-home-'));
process.env.SPECTOFLOW_HOME = HOME; // before any lib reads the home dir

const prefs = require('../lib/prefs');
const registry = require('../lib/registry');
const workspace = require('../lib/workspace');
const { runUpdate } = require('../lib/update');
const initLib = require('../lib/init');
const { ops } = require('../lib/dashboard/ops');

const TPL = path.resolve(__dirname, '..', 'templates');
const DEFAULTS = { mode: 'semi', language: 'en', design: 'console', agent: 'claude' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stf-prefs-'));
const cfgPath = (d) => path.join(d, '.spectoflow', 'config.json');
const cfgOf = (d) => JSON.parse(fs.readFileSync(cfgPath(d), 'utf8'));
function project() { const d = tmp(); initLib.runInit({ target: d, templatesDir: TPL, version: '9.9.9', agentsArg: 'claude', defaults: DEFAULTS }); return d; }
const VIEWER = ['design', 'theme', 'boardView', 'sideHidden', 'expandedPhases', 'activeTab', 'chatOpen'];
const ctx = (extra = {}) => ({ emit() {}, remote: false, ...extra });

test('a fresh config.json carries no per-viewer key', () => {
  const d = project();
  for (const k of VIEWER) assert.ok(!(k in cfgOf(d)), `${k} is not in config.json`);
  for (const k of ['mode', 'language', 'agent', 'kanbanColumns', 'workflowAutoEnable', 'memoryAutoAdd']) assert.ok(k in cfgOf(d), `${k} stays project-level`);
  assert.ok(!('navTabs' in cfgOf(d)), 'no saved tab list: a new project gets the tabs its modules suggest (lib/nav.js)');
});

test('settings.save sends viewer keys to the workspace and project keys to config.json', async () => {
  const d = project();
  const before = fs.readFileSync(cfgPath(d), 'utf8');
  const r = await ops['settings.save'](d, { theme: 'light', activeTab: 'backlog', chatOpen: true, boardView: 'kanban', sideHidden: true, expandedPhases: ['P1'], design: 'orbit' }, ctx());
  assert.strictEqual(fs.readFileSync(cfgPath(d), 'utf8'), before, 'config.json is untouched (no git noise)');
  assert.deepStrictEqual(prefs.read(d), { theme: 'light', activeTab: 'backlog', chatOpen: true, boardView: 'kanban', sideHidden: true, expandedPhases: ['P1'], design: 'orbit' });
  assert.strictEqual(r.config.theme, 'light', 'the response carries the merged config');
  assert.ok(prefs.fileFor(d).startsWith(HOME), 'stored under the workspace');

  await ops['settings.save'](d, { mode: 'yolo', language: 'fr' }, ctx());
  assert.deepStrictEqual([cfgOf(d).mode, cfgOf(d).language], ['yolo', 'fr']);
  assert.strictEqual(prefs.read(d).theme, 'light', 'a later patch merges, it does not replace');

  const read = await ops['project.read'](d, {}, ctx());
  assert.strictEqual(read.config.design, 'orbit');
  assert.strictEqual(read.config.mode, 'yolo');
  assert.strictEqual(read.config.kanbanPageSize, 10);
});

test('invalid values are ignored, valid ones kept', async () => {
  const d = project();
  await ops['settings.save'](d, { theme: 'purple', boardView: 'grid', sideHidden: 'yes', design: 'Bad Id!', activeTab: '  ', chatOpen: true }, ctx());
  assert.deepStrictEqual(prefs.read(d), { chatOpen: true });
});

test('online (remote) settings calls land in the same place, so the relay keeps working', async () => {
  const d = project();
  await ops['settings.save'](d, { theme: 'light' }, ctx({ remote: true }));
  assert.strictEqual(prefs.read(d).theme, 'light');
  assert.ok(!('theme' in cfgOf(d)));
});

test('read layers prefs over a legacy value in config.json over the global default design', () => {
  const d = project();
  assert.strictEqual(prefs.effective(d).design, 'console', 'global default');
  const cfg = cfgOf(d); cfg.design = 'mission'; cfg.theme = 'light';
  fs.writeFileSync(cfgPath(d), JSON.stringify(cfg));
  assert.strictEqual(prefs.effective(d).design, 'mission', 'legacy value still honoured before the migration');
  prefs.write(d, { design: 'orbit' });
  assert.deepStrictEqual([prefs.effective(d).design, prefs.effective(d).theme], ['orbit', 'light']);
});

test('update migrates viewer keys out of config.json (an existing pref wins), idempotently, and reports a dry run', () => {
  const d = project();
  const cfg = cfgOf(d);
  Object.assign(cfg, { design: 'neon', theme: 'light', boardView: 'kanban', sideHidden: true, expandedPhases: ['A'], activeTab: 'files', chatOpen: true });
  fs.writeFileSync(cfgPath(d), JSON.stringify(cfg, null, 2));
  prefs.write(d, { theme: 'dark' }); // set later on this machine: must win over the old committed value

  const dry = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9', dryRun: true });
  assert.deepStrictEqual(dry.prefsMoved.sort(), [...VIEWER].sort());
  assert.ok('design' in cfgOf(d), 'dry-run writes nothing');

  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual(r.prefsMoved.sort(), [...VIEWER].sort());
  for (const k of VIEWER) assert.ok(!(k in cfgOf(d)), `${k} stripped from config.json`);
  assert.deepStrictEqual(prefs.read(d), { theme: 'dark', design: 'neon', boardView: 'kanban', sideHidden: true, expandedPhases: ['A'], activeTab: 'files', chatOpen: true });
  assert.strictEqual(cfgOf(d).mode, 'semi', 'project keys stay');
  assert.deepStrictEqual(runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' }).prefsMoved, [], 'idempotent');
});

test('registering a project in the dashboard keeps the prefs it had as a bare path', () => {
  const d = project();
  prefs.write(d, { theme: 'light' });
  const before = prefs.fileFor(d);
  assert.match(before, /u-[0-9a-f]{12}/);
  const entry = workspace.registerProject(d);
  assert.ok(prefs.fileFor(d).includes(path.join('projects', entry.id)));
  assert.strictEqual(prefs.read(d).theme, 'light');
  assert.ok(!fs.existsSync(before));
  registry.removeProject(entry.id);
});

test('the mode selectors offer YOLO in 6 languages and switching to it asks inline, never with a native dialog', () => {
  const pub = path.resolve(__dirname, '..', 'lib', 'dashboard', 'public');
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
  assert.match(html, /<select id="topMode"[\s\S]*?<option value="yolo">yolo<\/option>[\s\S]*?<\/select>/);
  assert.match(html, /<select id="setMode"[\s\S]*?<option value="yolo" data-i18n="mode\.yolo\.desc">YOLO — no questions<\/option>/);
  assert.match(html, /id="yoloConfirm"[^>]*hidden/);
  const i18n = fs.readFileSync(path.join(pub, 'i18n.js'), 'utf8');
  for (const key of ['mode.yolo.desc', 'yolo.confirm.text', 'yolo.confirm.ok', 'yolo.confirm.cancel']) assert.strictEqual((i18n.match(new RegExp(`'${key.replace(/\./g, '\\.')}'`, 'g')) || []).length, 6, `${key} in all 6 languages`);
  const app = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  const fn = app.slice(app.indexOf('function onModeSelectChange'), app.indexOf("const yoloOk="));
  assert.match(fn, /mode==='yolo' && currentMode\(\)!=='yolo'/);
  assert.ok(!/\bconfirm\(/.test(fn), 'no native confirm()');
  // The server accepts yolo.
  const d = project();
  return ops['settings.save'](d, { mode: 'yolo' }, ctx()).then(() => assert.strictEqual(cfgOf(d).mode, 'yolo'));
});
