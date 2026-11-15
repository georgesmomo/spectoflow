'use strict';
// "Add a dashboard / a view / a skill / an agent" works out of the box for someone who is not technical (D91): the brief an agent receives
// carries the exact format from the package, the result is checked by code, a clear request is carried out (no proposals, no module), and a
// view that already exists as a tab is switched on instead of rebuilt.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');
const { allowRunners } = require('./helpers/allow-runners');
const prompts = require('../lib/customize-prompts');
const custom = require('../lib/custom-dashboard');
const nav = require('../lib/nav');
const tabCli = require('../lib/tab-cli');
const store = require('../lib/store');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const ENV = { ...process.env }; // allow-runners.js points SPECTOFLOW_HOME at a throwaway home for this process and everything it spawns

function project() {
  const d = tmpDir('stf-cz-');
  const r = spawnSync(process.execPath, [BIN, 'init', d, '--agent=claude', '--no-commit'], { encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stderr);
  return d;
}
const cfgOf = (d) => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
const tab = (d, args) => { const lines = []; const code = tabCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };

// ---- the brief ---------------------------------------------------------------------------------------------------------------------

test('the dashboard brief carries the exact format, taken from the package: block types and shapes, bind roots, icons, the id rule', () => {
  const b = prompts.expand('Add a custom dashboard: just the list of tasks with statuses');
  assert.match(b, /^Add a custom dashboard to this spectoflow project: just the list of tasks with statuses/);
  for (const t of custom.BLOCK_TYPES) assert.ok(b.includes(custom.BLOCK_SHAPES[t]), `shape of ${t}`);
  for (const r of custom.BIND_ROOTS) assert.ok(b.includes(r), `bind root ${r}`);
  for (const i of custom.ICON_KEYS) assert.ok(b.includes(i), `icon ${i}`);
  assert.deepStrictEqual(Object.keys(custom.BLOCK_SHAPES).sort(), [...custom.BLOCK_TYPES].sort(), 'every block type has a documented shape');
  assert.match(b, /\.spectoflow\/dashboards\/<id>\.json/);
  assert.match(b, /NEVER HTML, CSS or JavaScript/);
  assert.match(b, /spectoflow dashboard validate \.spectoflow\/dashboards\/<id>\.json[\s\S]*must print "valid"[\s\S]*Never report the dashboard as done before/);
});

test('the brief\'s own example is a valid dashboard (the format it teaches is the format the validator accepts)', () => {
  const b = prompts.expand('Add a custom dashboard: x');
  const line = b.split('\n').find((l) => /Example: \{/.test(l));
  assert.ok(line);
  const spec = JSON.parse(line.slice(line.indexOf('{')));
  assert.deepStrictEqual(custom.validateSpec(spec), { valid: true, errors: [] });
});

test('a clear request is carried out: no proposals, nothing to install; and when a tab already gives it, it is switched on instead', () => {
  const b = prompts.expand('Add a custom dashboard: x');
  assert.match(b, /Do not offer a list of proposals or alternatives/);
  assert.match(b, /do not ask the user to install anything \(no module is needed/);
  assert.match(b, /ONE question, with your recommendation/);
  assert.match(b, /Does a built-in tab already give this\?/);
  assert.match(b, /a list of tasks with their status is the Backlog tab/);
  assert.match(b, /spectoflow tab enable <id>/);
  for (const id of nav.NATIVE_TABS) assert.ok(b.includes(`  - ${id}: `), `the brief lists the ${id} tab`);
  // nothing in the brief depends on the customization module
  assert.doesNotMatch(b, /propose-customizations|spectoflow add customization/);
});

test('skill and agent briefs carry the exact file shape and the check; only the Auto sentence asks for proposals', () => {
  const s = prompts.expand('Create a new skill: reviews accessibility');
  assert.match(s, /\.spectoflow\/skills\/<slug>\/SKILL\.md/);
  for (const h of ['name:', 'description:', 'capability:', 'inputs:', 'outputs:', 'standard:', 'origin: user-generated', '## When to use', '## Method', '## Output contract', '## Quality bar', '## References']) assert.ok(s.includes(h), h);
  assert.match(s, /`spectoflow skills` must list it/);
  assert.match(s, /never invent one/);
  const a = prompts.expand('Create a new agent: owns accessibility review');
  assert.match(a, /\.spectoflow\/agents\/<slug>\.md/);
  for (const h of ['uses:', 'origin: user-generated', '## Mandate', '## Operating standards', '## Definition of done', '## Handoff', '## Guardrails']) assert.ok(a.includes(h), h);
  assert.match(a, /`spectoflow agents` must list it/);
  for (const kind of ['dashboard', 'skill', 'agent']) {
    const auto = prompts.expand(prompts.buildCustomizePrompt(kind, { auto: true }));
    assert.match(auto, /propose at most 4/);
    assert.match(auto, /write nothing until they do/);
    assert.doesNotMatch(prompts.expand(prompts.buildCustomizePrompt(kind, { description: 'x' })), /propose at most 4/);
  }
});

test('anything that is not a customize sentence is returned untouched, and the short sentences (the UI\'s) are unchanged', () => {
  assert.strictEqual(prompts.expand('Fix the login'), 'Fix the login');
  assert.strictEqual(prompts.expand('Add a custom dashboard: '), 'Add a custom dashboard: ', 'no description: nothing to expand');
  assert.strictEqual(prompts.buildCustomizePrompt('dashboard', { description: 'a' }), 'Add a custom dashboard: a');
});

// ---- the agent really receives it ------------------------------------------------------------------------------------------------

function stubProject() {
  const d = project();
  const argvFile = path.join(d, 'argv.txt').split(path.sep).join('/');
  const stub = path.join(d, 'stub-agent.js');
  // records what it was given, and writes the dashboard the brief asks for (the second one invalid when the prompt says so)
  fs.writeFileSync(stub, `const fs=require('fs');const p=process.argv.slice(2).join(' ');fs.writeFileSync('${argvFile}',p);
fs.mkdirSync('.spectoflow/dashboards',{recursive:true});
if(/INVALID/.test(p)) fs.writeFileSync('.spectoflow/dashboards/broken.json',JSON.stringify({id:'broken',title:'B',blocks:[{type:'nope'}]}));
else if(/GOOD/.test(p)) fs.writeFileSync('.spectoflow/dashboards/good.json',JSON.stringify({id:'good',title:'Good one',icon:'board',blocks:[{type:'markdown',content:'hi'}]}));
console.log('done');`);
  const cp = path.join(d, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8'));
  cfg.agent = 'claude'; cfg.runners = { claude: `node ${stub.split(path.sep).join('/')}` };
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2));
  allowRunners(d);
  return { d, argvFile };
}

test('spectoflow dashboard create: the chat shows the short sentence, the agent receives the full brief — from the package, no module installed', () => {
  const { d, argvFile } = stubProject();
  assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'skills', 'generate-dashboard')), 'a light install: no customization module');
  const r = spawnSync(process.execPath, [BIN, 'dashboard', 'create', 'GOOD', 'tasks', 'with', 'statuses'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const got = fs.readFileSync(argvFile, 'utf8');
  assert.match(got, /^Add a custom dashboard to this spectoflow project: GOOD tasks with statuses/);
  assert.match(got, /spectoflow dashboard validate/);
  const user = (store.readRuntime(d).messages || []).find((m) => m.role === 'user');
  assert.strictEqual(user.text, 'Add a custom dashboard: GOOD tasks with statuses', 'the user sees the short sentence');
  // the CLI checks what the run wrote, whatever the agent said
  assert.match(r.stdout, /good\.json is valid — it shows in the dashboard menu as "Good one"/);
});

test('spectoflow dashboard create: a spec the validator rejects is reported, and the exit code says so', () => {
  const { d } = stubProject();
  const r = spawnSync(process.execPath, [BIN, 'dashboard', 'create', 'INVALID'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 1, r.stdout);
  assert.match(r.stdout, /broken\.json is NOT valid and will not show/);
  assert.match(r.stdout, /not a known block type/);
});

test('spectoflow dashboard create: nothing written is said (a tab may already give it)', () => {
  const { d } = stubProject();
  const r = spawnSync(process.execPath, [BIN, 'dashboard', 'create', 'nothing at all'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.match(r.stdout, /No dashboard file was written[\s\S]*spectoflow tab list/);
});

test('--print shows the instructions an agent would get and starts nothing', () => {
  const d = project();
  const r = spawnSync(process.execPath, [BIN, 'dashboard', 'create', 'my overview', '--print'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Add a custom dashboard to this spectoflow project: my overview/);
  assert.deepStrictEqual((store.readRuntime(d).messages || []), [], 'no run was started');
});

test('the dashboard\'s own run path expands too: runner.startRun hands the agent the full brief for the Customize page\'s sentence', () => {
  const { startRun } = require('../lib/dashboard/runner');
  const { d, argvFile } = stubProject();
  return new Promise((resolve, reject) => {
    const r = startRun(d, { prompt: 'Create a new skill: reviews accessibility' }, () => {});
    if (r.error) return reject(new Error(r.error));
    r.child.on('close', () => {
      try {
        assert.match(fs.readFileSync(argvFile, 'utf8'), /^Create a new skill for this spectoflow project: reviews accessibility[\s\S]*\.spectoflow\/skills\/<slug>\/SKILL\.md/);
        const run = (store.readRuntime(d).agents || []).find((x) => x.prompt);
        assert.strictEqual(run.prompt, 'Create a new skill: reviews accessibility', 'the run record keeps the short sentence');
        resolve();
      } catch (e) { reject(e); }
    });
  });
});

// ---- the tabs ---------------------------------------------------------------------------------------------------------------------

test('a new project shows the Backlog (D95a); once switched off, `spectoflow tab enable backlog` (or "task list") turns it on — the whole list is saved, like the dashboard does', () => {
  const d = project();
  const before = nav.current(d, store.readConfig(d));
  assert.strictEqual(before.find((t) => t.id === 'backlog').enabled, true);
  assert.strictEqual(before.filter((t) => t.enabled).length, 13, 'every tab but Notes and Daily meeting');
  assert.strictEqual(tab(d, ['disable', 'backlog']).code, 0);
  assert.strictEqual(nav.current(d, store.readConfig(d)).find((t) => t.id === 'backlog').enabled, false);
  const r = tab(d, ['enable', 'task list']);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Backlog tab is on/);
  const saved = cfgOf(d).navTabs;
  assert.deepStrictEqual(saved.map((t) => t.id), nav.NATIVE_TABS.slice().sort((a, b) => saved.findIndex((t) => t.id === a) - saved.findIndex((t) => t.id === b)));
  assert.strictEqual(saved.length, nav.NATIVE_TABS.length, 'every tab once, as the dashboard\'s own save');
  assert.strictEqual(saved.find((t) => t.id === 'backlog').enabled, true);
  assert.deepStrictEqual(saved.filter((t) => t.enabled).map((t) => t.id).sort(), nav.NATIVE_TABS.filter((id) => id !== 'notes' && id !== 'meeting').sort());
  assert.match(tab(d, ['backlog']).out, /already was/, 'a bare name enables; again is a no-op');
});

test('tab disable, the names people use, personalize stays, unknown tabs, list --json', () => {
  const d = project();
  assert.strictEqual(tab(d, ['enable', 'tasks']).code, 0);
  assert.strictEqual(tab(d, ['disable', 'Backlog']).code, 0);
  assert.strictEqual(nav.current(d, store.readConfig(d)).find((t) => t.id === 'backlog').enabled, false);
  assert.strictEqual(tab(d, ['enable', 'kanban']).code, 0);
  assert.strictEqual(nav.resolveTab('kanban'), 'board');
  assert.strictEqual(nav.resolveTab('Agents & Skills'), 'team');
  const p = tab(d, ['disable', 'personalize']);
  assert.strictEqual(p.code, 1);
  assert.match(p.out, /Personalize stays on/);
  assert.strictEqual(tab(d, ['enable', 'warp drive']).code, 1);
  const j = JSON.parse(tab(d, ['list', '--json']).out);
  assert.strictEqual(j.tabs.length, 15);
  assert.ok(j.tabs.every((t) => t.label && t.shows));
  assert.strictEqual(tab(d, ['enable']).code, 1, 'which tab?');
});

test('a project with a saved tab list keeps it: only the asked tab changes', () => {
  const d = project();
  const list = nav.current(d, store.readConfig(d)).map(({ id, enabled }) => ({ id, enabled })).reverse();
  const cp = path.join(d, '.spectoflow', 'config.json');
  fs.writeFileSync(cp, JSON.stringify({ ...cfgOf(d), navTabs: list }, null, 2));
  tab(d, ['enable', 'backlog']);
  const after = cfgOf(d).navTabs;
  assert.deepStrictEqual(after.map((t) => t.id), list.map((t) => t.id), 'the user\'s order is kept');
  assert.deepStrictEqual(after.filter((t) => t.id !== 'backlog'), list.filter((t) => t.id !== 'backlog'));
});

test('the real binary: spectoflow tab, and the brain sends the agent there before building anything', () => {
  const d = project();
  const r = spawnSync(process.execPath, [BIN, 'tab', 'enable', 'backlog'], { cwd: d, encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Backlog tab is on/);
  const brain = fs.readFileSync(path.join(KIT, 'templates', 'SPECTOFLOW.md'), 'utf8');
  assert.ok(Buffer.byteLength(brain) <= 12000);
  assert.match(brain, /do not write the file yourself, do not look for a skill or a\s+module/);
  assert.match(brain, /spectoflow tab list[\s\S]*Backlog[\s\S]*spectoflow tab enable/);
  assert.match(brain, /spectoflow dashboard create "<their words>"/);
  assert.match(brain, /proposals only when they ask for\s+ideas/);
  const h = spawnSync(process.execPath, [BIN, 'help'], { encoding: 'utf8' });
  assert.match(h.stdout, /tab[\s\S]*switch a dashboard tab on or off/);
});
