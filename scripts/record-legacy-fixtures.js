#!/usr/bin/env node
'use strict';
/*
 * Records the fixtures test/upgrade-compat.test.js upgrades: what the REAL `spectoflow init` of an older release wrote, trimmed to
 * the files an upgrade decides about (the manifest, the user-owned files, the brain, the shims, a few kit files, the vendored dashboard
 * of the pre-0.24 layout). Run by a maintainer, from a checkout that has the release tags / commits:
 *
 *   node scripts/record-legacy-fixtures.js            all generations
 *   node scripts/record-legacy-fixtures.js 0.23.5     one of them
 *
 * The output (test/fixtures/legacy/<id>/) is committed: the tests never need git history (a CI clone is often shallow). The manifest of
 * each fixture is rewritten to list only the files that were kept (hashes of the real files), so it stays consistent.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const OUT = path.join(REPO, 'test', 'fixtures', 'legacy');

// id → the release it is, how its init is run, and the extra files (beyond the always-kept ones) that make the generation what it is.
const GENERATIONS = [
  { id: '0.23.5', rev: 'v0.23.5', initArgs: ['--agent=claude'], why: 'before 0.24: the dashboard code vendored into .spectoflow/dashboard/ and lib/, brain named AGENTS.md, no profile',
    extra: ['dashboard/files.js', 'dashboard/runner.js', 'dashboard/orchestrator.js', 'dashboard/public/icons.js', 'dashboard/public/hub.js', 'lib/agents-registry.js', 'lib/custom-dashboard.js', 'package.json'] },
  { id: '0.27.2', rev: 'v0.27.2', initArgs: ['--agent=claude'], why: 'just before the brain rename (0.28): dashboard in the npm package, brain still AGENTS.md, dashboards/ folder', extra: [] },
  { id: '0.31.1', rev: 'v0.31.1', initArgs: ['--agent=claude'], why: 'after the workflow fit (0.31): workflowReview, projectType, SPECTOFLOW.md, per-viewer keys still in config.json', extra: [] },
  { id: '0.36.0', rev: '76e1b4e', initArgs: ['--agent=claude'], why: 'the light install (0.36): profile core, five /sf commands, prefs out of config.json', extra: [] },
  { id: '0.43.0', rev: '5dd4521', initArgs: ['--agent=claude'], why: 'the release before this one: graph workflow, policy block, budgets', extra: [] },
];
const ALWAYS = ['.manifest.json', 'config.json', 'workflow.md', 'policy.md', 'capabilities.md', 'memory.md', 'agents/tech-lead.md', 'skills/write-spec/SKILL.md'];
const BRAINS = ['AGENTS.md', 'SPECTOFLOW.md'];
const BRAIN_MAX = 12000;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const walk = (dir, base = dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.name === '.git') continue;
    if (e.isDirectory()) walk(abs, base, out); else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
};

function record(g) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-rec-'));
  const src = path.join(tmp, 'kit'), proj = path.join(tmp, 'proj');
  fs.mkdirSync(src);
  const tar = execFileSync('git', ['archive', g.rev], { cwd: REPO, maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', src], { input: tar });
  execFileSync(process.execPath, [path.join(src, 'bin', 'spectoflow.js'), 'init', proj, ...g.initArgs], { stdio: 'pipe', env: { ...process.env, SPECTOFLOW_HOME: path.join(tmp, 'home') } });
  const files = walk(proj);
  const keep = new Set();
  for (const rel of files) {
    if (!rel.startsWith('.spectoflow/')) { if (!/^\.mcp\.json$/.test(rel)) keep.add(rel); continue; }   // root shims, commands, .gitignore
    const inner = rel.slice('.spectoflow/'.length);
    if (ALWAYS.includes(inner) || g.extra.includes(inner)) keep.add(rel);
    if (BRAINS.includes(inner) && fs.statSync(path.join(proj, rel)).size <= BRAIN_MAX) keep.add(rel);
  }
  const dest = path.join(OUT, g.id);
  fs.rmSync(dest, { recursive: true, force: true });
  for (const rel of [...keep].sort()) {
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.copyFileSync(path.join(proj, rel), path.join(dest, rel));
  }
  // the manifest lists only what was kept (the hashes are the real ones)
  const mp = path.join(dest, '.spectoflow', '.manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const files2 = {};
  for (const [rel, h] of Object.entries(m.files || {})) if (fs.existsSync(path.join(dest, '.spectoflow', ...rel.split('/')))) files2[rel] = h;
  fs.writeFileSync(mp, JSON.stringify({ ...m, files: files2 }, null, 2) + '\n');
  fs.rmSync(tmp, { recursive: true, force: true });
  const bytes = walk(dest).reduce((n, f) => n + fs.statSync(path.join(dest, f)).size, 0);
  console.log(`${g.id.padEnd(8)} ${String(keep.size).padStart(3)} files, ${String(bytes).padStart(6)} bytes  (manifest ${m.version}, ${Object.keys(files2).length}/${Object.keys(m.files || {}).length} entries kept)  — ${g.why}`);
}

const only = process.argv[2];
for (const g of GENERATIONS) if (!only || only === g.id) record(g);
fs.writeFileSync(path.join(OUT, 'README.md'), `# Legacy install fixtures

What the real \`spectoflow init\` of older releases wrote, trimmed (see \`scripts/record-legacy-fixtures.js\`, which regenerates them
from the release tags). \`test/upgrade-compat.test.js\` copies each one, adds a user's own work and edits, and checks that
\`spectoflow update\` brings it to the current release without losing any of it.

${GENERATIONS.map((g) => `- \`${g.id}\` — ${g.why}`).join('\n')}
`);
