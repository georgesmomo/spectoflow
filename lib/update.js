'use strict';
/*
 * `spectoflow update` — refresh framework-owned files in an installed project to the current kit,
 * without ever touching the user's work. Ownership is decided per file against the install manifest:
 *
 *   file absent on disk .......................... create (new file shipped by this version)
 *   disk == new template ......................... already current (unchanged, or adopted if legacy)
 *   disk == manifest baseline (untouched) ........ refresh to the new template
 *   otherwise (user-edited, or legacy-divergent) . preserve; write <file>.new for manual merge
 *
 * User-owned files (config.json, workflow.md) are not in the framework set, so they are never read
 * for writing. No 3-way auto-merge for a diverged framework file — refresh the safe, offer the rest
 * as .new. Files the kit no longer ships (retired since D64) get their own rule below: deleted only
 * when untouched by the user, kept and reported otherwise — never via .new, and never via --force.
 */
const fs = require('fs');
const path = require('path');
const ownership = require('./ownership');
const manifest = require('./manifest');
const adapters = require('./adapters');
const modules = require('./modules');

function toDisk(sf, rel) {
  return path.join(sf, rel.split('/').join(path.sep));
}

// Files the kit shipped before 0.24 and no longer does. Used ONLY for the no-manifest hint: with a
// manifest, retired files are computed from it, not from this list.
const LEGACY_LEFTOVERS = ['dashboard', 'lib/store.js', 'lib/agents-registry.js', 'lib/customize-prompts.js', 'lib/custom-dashboard.js'];

// Data migration (0.23 → 0.24): custom views out of the old dashboard folder, the per-project lock
// and its .gitignore line gone. Runs before any removal, is idempotent, and never overwrites.
function migrateProjectData(projectRoot, sf, dryRun) {
  const r = { movedViews: [], conflicts: [], removedLock: false, gitignoreCleaned: false, gitignoreAdded: [], renamedBrain: false, repointedUserFiles: [] };
  const oldDir = path.join(sf, 'dashboard', 'custom'), newDir = path.join(sf, 'dashboards');
  if (fs.existsSync(oldDir)) {
    for (const f of fs.readdirSync(oldDir).filter((x) => x.endsWith('.json')).sort()) {
      if (fs.existsSync(path.join(newDir, f))) { r.conflicts.push(f); continue; }
      r.movedViews.push(f);
      if (!dryRun) { fs.mkdirSync(newDir, { recursive: true }); fs.renameSync(path.join(oldDir, f), path.join(newDir, f)); }
    }
    // Every view that could move did; if nothing was left behind (no conflict), the folder the
    // retired-files loop can't see (it never tracked a data folder as a framework file) won't prune
    // itself — do it here so an all-clear migration doesn't block dashboard/ from fully retiring.
    if (!dryRun) { try { if (fs.readdirSync(oldDir).length === 0) fs.rmdirSync(oldDir); } catch { /* not empty, or already gone */ } }
  }
  const lock = path.join(sf, '.dashboard.lock');
  if (fs.existsSync(lock)) { r.removedLock = true; if (!dryRun) fs.unlinkSync(lock); }
  const gi = path.join(projectRoot, '.gitignore');
  if (fs.existsSync(gi)) {
    const lines = fs.readFileSync(gi, 'utf8').split('\n');
    const kept = lines.filter((l) => l.trim() !== '.spectoflow/.dashboard.lock');
    if (kept.length !== lines.length) { r.gitignoreCleaned = true; if (!dryRun) fs.writeFileSync(gi, kept.join('\n')); }
  }
  // The volatile, machine-local state is git-ignored in every project (`init` writes the lines). A project from before runs existed
  // (0.37) lacks the second one — and then every run's folder shows up in `git status` and counts as a change the policy limits judge.
  const giText = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  r.gitignoreAdded = ['.spectoflow/runtime.json', '.spectoflow/runs/', '.claude/worktrees/'].filter((line) => !giText.includes(line));
  if (r.gitignoreAdded.length && !dryRun) fs.appendFileSync(gi, (giText.length && !giText.endsWith('\n') ? '\n' : '') + r.gitignoreAdded.join('\n') + '\n');
  return r;
}

// 0.28: the brain `AGENTS.md` became `SPECTOFLOW.md`. Treated as a move, not "retire + create": the
// file (edits included) and its manifest baseline follow the new name, so the normal matrix below
// then refreshes it if untouched or offers a .new if edited. In dry-run nothing moves; `readFrom`
// tells the matrix to read the brain from its old place instead.
const BRAIN = 'SPECTOFLOW.md', LEGACY_BRAIN = 'AGENTS.md';
function moveBrain(sf, templatesDir, baseline, dryRun) {
  const kitHasBrain = fs.existsSync(toDisk(templatesDir, BRAIN)) && !fs.existsSync(toDisk(templatesDir, LEGACY_BRAIN));
  const from = toDisk(sf, LEGACY_BRAIN), to = toDisk(sf, BRAIN);
  if (!kitHasBrain || !fs.existsSync(from) || fs.existsSync(to)) return null;
  if (baseline[LEGACY_BRAIN] !== undefined) { baseline[BRAIN] = baseline[LEGACY_BRAIN]; delete baseline[LEGACY_BRAIN]; }
  if (!dryRun) fs.renameSync(from, to);
  return { readFrom: dryRun ? from : to };
}

// Agent-read markdown the user owns (generated agents/skills) may name the old brain path. Kit files
// are skipped: the matrix owns them, and rewriting one would make it look user-edited.
function repointUserFiles(sf, templatesDir, dryRun) {
  const kit = new Set(ownership.listFrameworkFiles(templatesDir));
  const changed = [];
  const walk = (rel) => {
    const abs = toDisk(sf, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel + '/' + e.name;
      if (e.isDirectory()) { walk(child); continue; }
      if (!e.name.endsWith('.md') || kit.has(child)) continue;
      const fp = toDisk(sf, child), text = fs.readFileSync(fp, 'utf8');
      if (!text.includes('.spectoflow/' + LEGACY_BRAIN)) continue;
      changed.push(child);
      if (!dryRun) fs.writeFileSync(fp, text.split('.spectoflow/' + LEGACY_BRAIN).join('.spectoflow/' + BRAIN));
    }
  };
  walk('agents'); walk('skills');
  return changed;
}

// The manifest is a file in the project (a cloned repo can ship one): a key is only trusted when it names a
// file INSIDE .spectoflow/ — no `..`, no absolute path, no drive letter, no NUL. Anything else is ignored, so
// it can never be written, refreshed or deleted (the retired-files rule deletes whatever a key points at).
function safeBaseline(sf, files) {
  const out = {};
  if (!files || typeof files !== 'object' || Array.isArray(files)) return out;
  const root = path.resolve(sf);
  for (const [rel, hash] of Object.entries(files)) {
    if (typeof hash !== 'string' || typeof rel !== 'string' || !rel || rel.includes('\0')) continue;
    const parts = rel.split(/[\\/]/);
    if (path.isAbsolute(rel) || path.win32.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || parts.some((p) => p === '..' || p === '')) continue;
    const abs = path.resolve(root, ...parts);
    if (!abs.startsWith(root + path.sep)) continue;
    out[rel] = hash;
  }
  return out;
}

const { removeAndPrune } = modules;

function runUpdate({ projectRoot, templatesDir, version, dryRun = false, force = false }) {
  const sf = path.join(projectRoot, '.spectoflow');
  const prev = manifest.readManifest(sf);
  const report = {
    fromVersion: prev ? prev.version : null,
    toVersion: version,
    dryRun,
    force,
    created: [],
    refreshed: [],
    newSidecar: [],
    adopted: [],
    unchanged: [],
    forced: [],
    removed: [],
    kept: [],
    migration: null,
    legacyLeftovers: [],
    pointers: [],
    commands: { created: [], refreshed: [], alias: false },
    prefsMoved: [],
  };
  // Only the slice of the kit this project installed (a project with no `profile` has everything — D82).
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(sf, 'config.json'), 'utf8')); } catch { /* no config yet */ }
  const only = modules.installedFilter(cfg);
  const baseline = safeBaseline(sf, prev && prev.files);
  const nextFiles = {}; // manifest to write after this run
  report.migration = migrateProjectData(projectRoot, sf, dryRun);
  // Viewer preferences that older installs kept in the committed config.json move to the dashboard workspace.
  report.prefsMoved = require('./prefs').migrate(projectRoot, { dryRun });
  const brainMove = moveBrain(sf, templatesDir, baseline, dryRun);
  report.migration.renamedBrain = !!brainMove;

  const write = (fp, buf) => {
    if (dryRun) return;
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, buf);
  };

  for (const rel of ownership.listFrameworkFiles(templatesDir, only)) {
    const newBuf = fs.readFileSync(toDisk(templatesDir, rel));
    const newHash = manifest.sha256(newBuf);
    const diskPath = rel === BRAIN && brainMove ? brainMove.readFrom : toDisk(sf, rel);
    const base = baseline[rel]; // undefined for legacy / brand-new files

    if (!fs.existsSync(diskPath)) {
      write(diskPath, newBuf);
      report.created.push(rel);
      nextFiles[rel] = newHash;
      continue;
    }

    const diskHash = manifest.sha256(fs.readFileSync(diskPath));

    if (diskHash === newHash) {
      (base === undefined ? report.adopted : report.unchanged).push(rel);
      nextFiles[rel] = newHash; // bring legacy files under tracking; keep tracked ones current
    } else if (base !== undefined && diskHash === base) {
      write(diskPath, newBuf); // untouched framework file → safe to refresh
      report.refreshed.push(rel);
      nextFiles[rel] = newHash;
    } else if (force) {
      write(diskPath, newBuf); // --force: overwrite the diverged file too, no .new sidecar
      report.forced.push(rel);
      nextFiles[rel] = newHash;
    } else {
      write(diskPath + '.new', newBuf); // user-edited or legacy-divergent → offer, never overwrite
      report.newSidecar.push(rel);
      if (base !== undefined) nextFiles[rel] = base; // keep flagged as diverged next time
    }
  }

  // Retired files: in the previous manifest, no longer in the kit. Intact (hash == baseline) → gone;
  // modified → kept and reported, and it stays in the manifest so the next run warns again. --force
  // never applies here: there is no kit version to restore, so nothing legitimate to force.
  const kit = new Set(ownership.listFrameworkFiles(templatesDir, only));
  for (const rel of Object.keys(baseline)) {
    if (kit.has(rel)) continue;
    const diskPath = toDisk(sf, rel);
    if (!fs.existsSync(diskPath)) continue; // already gone — just drop it from the manifest
    if (manifest.sha256(fs.readFileSync(diskPath)) === baseline[rel]) {
      if (!dryRun) removeAndPrune(diskPath, sf);
      report.removed.push(rel);
    } else {
      report.kept.push(rel);
      nextFiles[rel] = baseline[rel];
    }
  }
  if (!prev) {
    for (const rel of LEGACY_LEFTOVERS) if (fs.existsSync(toDisk(sf, rel))) report.legacyLeftovers.push(rel);
  }

  report.pointers = adapters.ensurePointers(projectRoot, dryRun);
  report.commands = adapters.syncCommands(projectRoot, modules.projectAgents(projectRoot), dryRun); // the five /sf* commands (+ the old /spectoflow alias)
  report.migration.repointedUserFiles = repointUserFiles(sf, templatesDir, dryRun);

  if (!dryRun) manifest.writeManifest(sf, { version, files: nextFiles });
  return report;
}

module.exports = { runUpdate };
