'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const NODE = process.execPath;

function tmp(p) { return tmpDir(p); }
function bindir(...bins) {
  const d = tmp('stf-bin-');
  for (const b of bins) fs.writeFileSync(path.join(d, b), '');
  return d;
}
function runInit(args, env) {
  const dir = tmp('stf-initd-');
  execFileSync(NODE, [BIN, 'init', dir, ...args], { stdio: 'pipe', env });
  return dir;
}
const cfg = (proj) => JSON.parse(fs.readFileSync(path.join(proj, '.spectoflow', 'config.json'), 'utf8'));

test('explicit --agent= sets the active agent and writes its shim + runner', () => {
  const proj = runInit(['--agent=gemini'], { ...process.env, PATH: bindir(), SPECTOFLOW_HOME: tmpDir('stf-init-home-') });
  assert.strictEqual(cfg(proj).agent, 'gemini');
  assert.ok(fs.existsSync(path.join(proj, 'GEMINI.md')), 'GEMINI.md shim');
  assert.ok(cfg(proj).runners.gemini, 'gemini runner seeded');
});

test('auto-detection picks the detected agent as active (no --agent given)', () => {
  const proj = runInit([], { ...process.env, PATH: bindir('gemini'), SPECTOFLOW_HOME: tmpDir('stf-init-home-') }); // only gemini on PATH
  assert.strictEqual(cfg(proj).agent, 'gemini');
  assert.ok(fs.existsSync(path.join(proj, 'GEMINI.md')));
});

test('nothing detected falls back to claude + codex', () => {
  const proj = runInit([], { ...process.env, PATH: bindir(), SPECTOFLOW_HOME: tmpDir('stf-init-home-') }); // empty PATH, no agent dirs
  assert.strictEqual(cfg(proj).agent, 'claude');
  assert.ok(fs.existsSync(path.join(proj, 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(proj, 'AGENTS.md')));
});

test('init fits a fresh workflow to the project, sets projectType and asks the agent to review it; an existing workflow.md is untouched', () => {
  const { execFileSync } = require('node:child_process');
  const BIN = require('node:path').join(__dirname, '..', 'bin', 'spectoflow.js');
  const read = (p) => require('node:fs').readFileSync(p, 'utf8');
  const fsx = require('node:fs'), px = require('node:path'), osx = require('node:os');

  // Design material but no code: the build steps start off (the user may only be specifying)...
  const empty = tmpDir('stf-init-wf-');
  fsx.mkdirSync(px.join(empty, 'docs'));
  fsx.writeFileSync(px.join(empty, 'docs', 'brief.md'), '# brief');
  const out = execFileSync('node', [BIN, 'init', empty, '--agent=claude', '--profile=full'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.match(out, /Workflow fitted to the project \(design phase\) — off: Develop, Unit tests, Review \(no code yet\)/);
  assert.match(read(px.join(empty, '.spectoflow', 'workflow.md')), /- \[ \] Develop[\s\S]*- \[ \] Unit tests[\s\S]*- \[ \] Review/);
  const cfg = JSON.parse(read(px.join(empty, '.spectoflow', 'config.json')));
  assert.deepStrictEqual([cfg.projectType, cfg.workflowReview, cfg.workflowAutoEnable], ['app', 'pending', false]);

  // ...an EMPTY folder is a new project: someone starting from nothing wants it built, nothing is switched off (D89).
  const fresh = tmpDir('stf-init-wf-');
  const outFresh = execFileSync('node', [BIN, 'init', fresh, '--agent=claude', '--profile=full'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.match(outFresh, /Workflow fitted to the project \(new project\)/);
  assert.ok(!/off: Develop/.test(outFresh), "nothing the build needs is switched off");
  assert.match(read(px.join(fresh, '.spectoflow', 'workflow.md')), /- \[x\] Develop[\s\S]*- \[x\] Unit tests[\s\S]*- \[x\] Review/);
  assert.strictEqual(JSON.parse(read(px.join(fresh, '.spectoflow', 'config.json'))).workflowReview, 'pending');

  const tf = tmpDir('stf-init-wf-');
  fsx.writeFileSync(px.join(tf, 'main.tf'), 'x');
  execFileSync('node', [BIN, 'init', tf, '--agent=claude'], { stdio: 'pipe' });
  assert.strictEqual(JSON.parse(read(px.join(tf, '.spectoflow', 'config.json'))).projectType, 'infra');

  const existing = tmpDir('stf-init-wf-');
  fsx.mkdirSync(px.join(existing, '.spectoflow'));
  fsx.writeFileSync(px.join(existing, '.spectoflow', 'workflow.md'), '- [x] Develop {cap:implementation skill:implement}\n');
  const out2 = execFileSync('node', [BIN, 'init', existing, '--agent=claude'], { encoding: 'utf8' });
  assert.ok(!/Workflow fitted/.test(out2));
  assert.strictEqual(read(px.join(existing, '.spectoflow', 'workflow.md')), '- [x] Develop {cap:implementation skill:implement}\n');
  assert.strictEqual(JSON.parse(read(px.join(existing, '.spectoflow', 'config.json'))).workflowReview, undefined);
});
