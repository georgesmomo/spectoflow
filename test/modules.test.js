'use strict';
// Profiles and modules (D82): what init installs, what add/remove change, what update keeps.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const modules = require('../lib/modules');
const manifest = require('../lib/manifest');
const ownership = require('../lib/ownership');
const { runUpdate } = require('../lib/update');
const { resolveStep } = require('../lib/dashboard/orchestrator');
const store = require('../lib/store');
const { tmpDir } = require('./helpers/tmp');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const TPL = path.resolve(__dirname, '..', 'templates');
const HOME = tmpDir('stf-mod-home-');
const ENV = { ...process.env, SPECTOFLOW_HOME: HOME, NO_COLOR: '1' };
const cli = (args, opts = {}) => execFileSync('node', [BIN, ...args], { stdio: 'pipe', encoding: 'utf8', env: ENV, ...opts });
// A failing command prints its reason on stdout and sets the exit code.
function failing(args, re, opts = {}) {
  try { cli(args, opts); } catch (e) { assert.match(String(e.stdout) + String(e.stderr), re); return; }
  assert.fail('expected the command to fail');
}
const tmp = () => tmpDir('stf-mod-');
function init(...args) { const d = tmp(); cli(['init', d, '--agent=claude', ...args]); return d; }
const sf = (d, rel) => path.join(d, '.spectoflow', ...rel.split('/'));
const cfgOf = (d) => JSON.parse(fs.readFileSync(sf(d, 'config.json'), 'utf8'));
const walk = (dir, base = dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const a = path.join(dir, e.name); if (e.isDirectory()) walk(a, base, out); else out.push(path.relative(base, a).split(path.sep).join('/')); } return out.sort(); };

const CORE_FILES = [
  'README.md', 'SPECTOFLOW.md', 'agents/code-reviewer.md', 'agents/developer.md', 'agents/product-manager.md', 'agents/qa-engineer.md',
  'agents/tech-lead.md', 'capabilities.md', 'config.json', 'package.json', 'policy.md',
  'skills/clarify/SKILL.md', 'skills/code-review/SKILL.md', 'skills/implement/SKILL.md', 'skills/write-plan/SKILL.md',
  'skills/write-spec/SKILL.md', 'skills/write-tests/SKILL.md', 'workflow.md',
];

test('every agent, skill and hook the kit ships is claimed by the core or one module', () => {
  const orphans = modules.allTemplateFiles(TPL).filter((rel) => modules.ownerOf(rel) === null);
  assert.deepStrictEqual(orphans, [], 'assign these in lib/modules.js');
  for (const [name, m] of Object.entries(modules.MODULES)) {
    for (const a of m.agents) assert.ok(fs.existsSync(path.join(TPL, 'agents', a + '.md')), `${name}: agent ${a} exists`);
    for (const s of m.skills) assert.ok(fs.existsSync(path.join(TPL, 'skills', s, 'SKILL.md')), `${name}: skill ${s} exists`);
    for (const f of m.files || []) assert.ok(fs.existsSync(path.join(TPL, f)), `${name}: ${f} exists`);
  }
  for (const a of modules.CORE.agents) assert.ok(fs.existsSync(path.join(TPL, 'agents', a + '.md')));
  for (const s of modules.CORE.skills) assert.ok(fs.existsSync(path.join(TPL, 'skills', s, 'SKILL.md')));
});

test('init installs the core by default: exactly the core files, config says so, size is capped', () => {
  const d = init();
  const files = walk(path.join(d, '.spectoflow')).filter((f) => !['.manifest.json', 'memory.md'].includes(f));
  assert.deepStrictEqual(files, CORE_FILES);
  const cfg = cfgOf(d);
  assert.strictEqual(cfg.profile, 'core');
  assert.deepStrictEqual(cfg.modules, []);
  assert.ok(!fs.existsSync(path.join(d, '.mcp.json')), 'Playwright MCP belongs to the e2e module');
  const core = modules.installSize(TPL, []), full = modules.installSize(TPL, modules.PROFILES.full);
  console.log(`# core install: ${core.files} files, ${core.bytes} bytes — full: ${full.files} files, ${full.bytes} bytes`);
  assert.ok(core.bytes <= 80000, `core install is ${core.bytes} bytes (budget 80000)`);
  assert.ok(core.bytes < full.bytes * 0.6, 'the core is well under the full kit');
  assert.strictEqual(core.files, CORE_FILES.length);
});

test('every enabled workflow step of a core install resolves to an installed agent and skill', () => {
  // A project with code (so Develop, Unit tests, Review are on) and a design-phase one.
  for (const withCode of [false, true]) {
    const d = tmp();
    if (withCode) { fs.mkdirSync(path.join(d, 'src')); fs.writeFileSync(path.join(d, 'src', 'a.js'), 'x'); fs.writeFileSync(path.join(d, 'package.json'), '{"scripts":{"test":"node --test"}}'); }
    cli(['init', d, '--agent=claude']);
    const enabled = store.readWorkflow(d).filter((s) => s.enabled);
    assert.ok(enabled.length >= (withCode ? 5 : 2), `steps on (${withCode ? 'build' : 'design'})`);
    for (const step of enabled) {
      const r = resolveStep(d, step);
      assert.ok(!r.error, `${step.name}: ${r.error}`);
    }
    // And the ones that can't run are off, not broken.
    for (const step of store.readWorkflow(d).filter((s) => !s.enabled && ['analyze-requirements', 'brainstorm', 'write-e2e-tests'].includes(s.skill))) {
      assert.ok(resolveStep(d, step).error, `${step.name} is off because it cannot run`);
    }
  }
});

test('a core step missing its module is reported as module-missing (and the agent is told how to enable it)', () => {
  const d = init();
  const wd = require('../lib/workflow-detect');
  const fit = wd.detect(d);
  assert.strictEqual(fit.steps.Brainstorm.enabled, true, 'Brainstorm runs the core clarify skill (D91): no module needed');
  assert.strictEqual(fit.steps.Analysis.reason, 'module-missing');
  assert.match(wd.REASONS['module-missing'], /spectoflow add/);
  assert.match(fs.readFileSync(sf(d, 'SPECTOFLOW.md'), 'utf8'), /module-missing[\s\S]*spectoflow add <module>/);
});

test('profiles: standard adds analysis/architecture/e2e/security, full is the whole kit, --modules adds to a profile', () => {
  const std = init('--profile=standard');
  assert.deepStrictEqual(cfgOf(std).modules, modules.MODULE_NAMES.filter((n) => modules.PROFILES.standard.includes(n)));
  assert.ok(fs.existsSync(sf(std, 'agents/architect.md')) && fs.existsSync(sf(std, 'skills/write-e2e-tests/SKILL.md')));
  assert.ok(!fs.existsSync(sf(std, 'agents/devops.md')));
  assert.ok(fs.existsSync(path.join(std, '.mcp.json')), 'e2e is installed, Playwright MCP wired');

  const full = init('--profile=full');
  assert.strictEqual(cfgOf(full).profile, 'full');
  const kit = ownership.listFrameworkFiles(TPL).concat(['config.json', 'workflow.md']).sort();
  assert.deepStrictEqual(walk(path.join(full, '.spectoflow')).filter((f) => !['.manifest.json', 'memory.md'].includes(f)), kit);

  const core = init('--modules=security');
  assert.strictEqual(cfgOf(core).profile, 'custom');
  assert.ok(fs.existsSync(sf(core, 'agents/security-engineer.md')) && !fs.existsSync(sf(core, 'agents/architect.md')));

  failing(['init', tmp(), '--profile=huge'], /unknown profile/);
  failing(['init', tmp(), '--modules=nope'], /unknown module/);
});

test('the manifest of a core install tracks exactly the installed framework files', () => {
  const d = init();
  const m = manifest.readManifest(sf(d, '')).files;
  assert.deepStrictEqual(Object.keys(m).sort(), CORE_FILES.filter((f) => !['config.json', 'workflow.md'].includes(f)));
});

test('add installs a module (idempotent), wires Playwright MCP for e2e and switches the steps it unlocks on', () => {
  const d = init();
  const r1 = modules.add(d, TPL, 'e2e');
  assert.deepStrictEqual(r1.created, ['skills/write-e2e-tests/SKILL.md']);
  assert.ok(fs.existsSync(path.join(d, '.mcp.json')));
  assert.deepStrictEqual(cfgOf(d).modules, ['e2e']);
  assert.strictEqual(cfgOf(d).profile, 'custom');
  const r2 = modules.add(d, TPL, 'e2e');
  assert.strictEqual(r2.already, true);
  assert.deepStrictEqual(r2.created, []);
  assert.deepStrictEqual(cfgOf(d).modules, ['e2e']);
  assert.strictEqual(manifest.readManifest(sf(d, '')).files['skills/write-e2e-tests/SKILL.md'], manifest.sha256(fs.readFileSync(path.join(TPL, 'skills/write-e2e-tests/SKILL.md'))));

  // Analysis comes back when the analysis module is added (Brainstorm never left: it is the core clarify step).
  const r3 = modules.add(d, TPL, 'analysis');
  assert.deepStrictEqual(r3.enabledSteps.sort(), ['Analysis']);
  const on = store.readWorkflow(d).filter((s) => s.enabled).map((s) => s.name);
  assert.ok(on.includes('Brainstorm') && on.includes('Analysis'));
  for (const step of store.readWorkflow(d).filter((s) => s.enabled)) assert.ok(!resolveStep(d, step).error, step.name);

  assert.throws(() => modules.add(d, TPL, 'nope'), /unknown module/);
});

test('remove deletes untouched files, keeps a file you modified, switches dead steps off, and is idempotent', () => {
  const d = init('--profile=full');
  const edited = sf(d, 'skills/security-review/SKILL.md');
  fs.writeFileSync(edited, fs.readFileSync(edited, 'utf8') + '\nMY RULE\n');
  const r = modules.remove(d, TPL, 'security');
  assert.deepStrictEqual(r.kept, ['skills/security-review/SKILL.md']);
  assert.deepStrictEqual(r.removed, ['agents/security-engineer.md']);
  assert.ok(fs.existsSync(edited) && fs.readFileSync(edited, 'utf8').includes('MY RULE'));
  assert.ok(!fs.existsSync(sf(d, 'agents/security-engineer.md')));
  assert.ok(!cfgOf(d).modules.includes('security'));
  assert.ok(!('skills/security-review/SKILL.md' in manifest.readManifest(sf(d, '')).files), 'a kept file is no longer tracked: it is yours');
  const again = modules.remove(d, TPL, 'security');
  assert.strictEqual(again.already, true);

  // Removing analysis switches Analysis off (it would fail the orchestrator otherwise); Brainstorm stays: it is the core clarify step.
  const r2 = modules.remove(d, TPL, 'analysis');
  assert.deepStrictEqual(r2.disabledSteps.sort(), ['Analysis']);
  assert.ok(!fs.existsSync(sf(d, 'skills/brainstorm')), 'empty skill folder pruned');
  for (const step of store.readWorkflow(d).filter((s) => s.enabled)) assert.ok(!resolveStep(d, step).error, step.name);
});

test('remove e2e takes the Playwright MCP entry out only when it is the one spectoflow wrote', () => {
  const d = init('--profile=standard');
  assert.ok(JSON.parse(fs.readFileSync(path.join(d, '.mcp.json'), 'utf8')).mcpServers.playwright);
  modules.remove(d, TPL, 'e2e');
  assert.ok(!fs.existsSync(path.join(d, '.mcp.json')), 'a file left empty is deleted');

  const d2 = init('--profile=standard');
  fs.writeFileSync(path.join(d2, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'mine' }, other: { command: 'x' } } }));
  modules.remove(d2, TPL, 'e2e');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(d2, '.mcp.json'), 'utf8')).mcpServers.playwright.command, 'mine', 'a customised entry stays');
});

test('add after remove restores the module, and adopts a kept file that still matches', () => {
  const d = init('--profile=full');
  modules.remove(d, TPL, 'architecture');
  const r = modules.add(d, TPL, 'architecture');
  assert.deepStrictEqual(r.created.sort(), ['agents/architect.md', 'skills/write-adr/SKILL.md']);
  const edited = sf(d, 'agents/architect.md'); fs.writeFileSync(edited, 'MINE');
  modules.remove(d, TPL, 'architecture');
  assert.strictEqual(fs.readFileSync(edited, 'utf8'), 'MINE');
  const r2 = modules.add(d, TPL, 'architecture');
  assert.deepStrictEqual(r2.kept, ['agents/architect.md']);
  assert.strictEqual(fs.readFileSync(edited, 'utf8'), 'MINE', 'add never overwrites a differing file');
});

test('update keeps a project with no profile intact (treated as full) and never removes files', () => {
  const d = init('--profile=full');
  const cfg = cfgOf(d); delete cfg.profile; delete cfg.modules;
  fs.writeFileSync(sf(d, 'config.json'), JSON.stringify(cfg, null, 2));
  const before = walk(path.join(d, '.spectoflow'));
  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual(r.removed, []);
  assert.deepStrictEqual(r.created, []);
  assert.deepStrictEqual(walk(path.join(d, '.spectoflow')).filter((f) => !f.endsWith('.new')), before);
  assert.deepStrictEqual(modules.selection(cfgOf(d)), { profile: 'full', modules: modules.MODULE_NAMES, legacy: true });
  // Removing a module from such a project materialises the list.
  modules.remove(d, TPL, 'ux');
  assert.deepStrictEqual(cfgOf(d).modules, modules.MODULE_NAMES.filter((n) => n !== 'ux'));
});

test('update on a core project refreshes only what is installed (no module file appears)', () => {
  const d = init();
  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual(r.created, []);
  assert.ok(!fs.existsSync(sf(d, 'agents/architect.md')));
  // A new kit file of an installed module is created, one of a module that is not installed is not.
  modules.add(d, TPL, 'security');
  fs.unlinkSync(sf(d, 'agents/security-engineer.md'));
  const r2 = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual(r2.created, ['agents/security-engineer.md']);
});

test('devops: the deploy skill and the devops persona come together; core has neither, so Deliver cannot resolve until the module is added', () => {
  assert.deepStrictEqual(modules.MODULES.devops.skills, ['deploy']);
  assert.strictEqual(modules.ownerOf('skills/deploy/SKILL.md'), 'devops');
  assert.strictEqual(modules.ownerOf('agents/devops.md'), 'devops');
  assert.ok(!modules.PROFILES.standard.includes('devops'), 'delivery is opt-in: not in the standard profile');
  const d = init();
  assert.ok(!fs.existsSync(sf(d, 'skills/deploy/SKILL.md')) && !fs.existsSync(sf(d, 'agents/devops.md')));
  const step = store.readWorkflow(d).find((s) => s.name === 'Deliver');
  assert.ok(resolveStep(d, step).error, 'no agent for the operations capability yet');
  const r = modules.add(d, TPL, 'devops');
  assert.deepStrictEqual(r.created.sort(), ['agents/devops.md', 'skills/deploy/SKILL.md']);
  assert.deepStrictEqual(resolveStep(d, store.readWorkflow(d).find((s) => s.name === 'Deliver')), { agent: 'devops', skill: 'deploy' });
});

test('spectoflow modules lists every module with its state; add/remove CLI round trip', () => {
  const d = init();
  const out = cli(['modules'], { cwd: d });
  for (const n of modules.MODULE_NAMES) assert.ok(out.includes(n), n);
  assert.match(out, /○ security/);
  assert.match(cli(['add', 'security'], { cwd: d }), /added security/);
  assert.match(cli(['modules'], { cwd: d }), /● security/);
  assert.match(cli(['add', 'security'], { cwd: d }), /already installed/);
  assert.match(cli(['remove', 'security'], { cwd: d }), /removed security/);
  assert.match(cli(['remove', 'security'], { cwd: d }), /was not installed/);
  failing(['add', 'nope'], /unknown module/, { cwd: d });
});
