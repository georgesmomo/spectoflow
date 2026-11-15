'use strict';
/*
 * Scaffolds .spectoflow/ into a target folder — the logic behind `spectoflow init`, extracted from
 * bin/spectoflow.js so server code (the hub's Add Project auto-init step, sub-project 4) can call it
 * too, without any CLI argv/console.log coupling. bin/spectoflow.js's init() is now a thin wrapper:
 * parse argv, call runInit(), print the result.
 */
const fs = require('fs');
const path = require('path');
const detect = require('./detect');
const adapters = require('./adapters');
const ownership = require('./ownership');
const manifest = require('./manifest');
const store = require('./store');
const globalConfig = require('./global-config');
const workflowDetect = require('./workflow-detect');
const projectCard = require('./project-card');
const modulesLib = require('./modules');
const initGit = require('./init-git');

// Copy the given template files (POSIX-relative) into `dst`, never overwriting an existing file.
function copyFiles(src, dst, rels) {
  fs.mkdirSync(dst, { recursive: true });
  for (const rel of rels) {
    const s = path.join(src, ...rel.split('/')), d = path.join(dst, ...rel.split('/'));
    if (fs.existsSync(d)) continue;
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
  }
}

// Which slice of the kit to install: an explicit --profile / --modules wins; else what the project's own
// config.json already says; else a project that predates profiles keeps everything (full); else core.
function chooseInstall(spectoflowDir, profile, extra) {
  const { PROFILES, MODULE_NAMES } = modulesLib;
  if (profile && !PROFILES[profile]) throw new Error(`unknown profile "${profile}" — one of: ${Object.keys(PROFILES).join(', ')}`);
  const bad = (extra || []).filter((m) => !MODULE_NAMES.includes(m));
  if (bad.length) throw new Error(`unknown module(s): ${bad.join(', ')} — one of: ${MODULE_NAMES.join(', ')}`);
  let base;
  if (profile) base = PROFILES[profile];
  else {
    let existing = null;
    try { existing = JSON.parse(fs.readFileSync(path.join(spectoflowDir, 'config.json'), 'utf8')); } catch { /* new project */ }
    base = existing ? modulesLib.selection(existing).modules : PROFILES[modulesLib.DEFAULT_PROFILE];
  }
  const modules = MODULE_NAMES.filter((m) => base.includes(m) || (extra || []).includes(m));
  return { modules, profile: modulesLib.profileNameOf(modules) };
}

// Existing project: give id-less checkbox tasks a stable id, in place.
const ID_RE = /^[A-Za-z]{1,5}-?\d+[A-Za-z]?$/;
function normalizePlans(root, config) {
  const dirName = store.resolvePlansDir(root, config || store.readConfig(root));
  const dir = path.join(root, dirName);
  if (!fs.existsSync(dir)) return 0;
  let added = 0, seq = 1;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const fp = path.join(dir, f);
    const lines = fs.readFileSync(fp, 'utf8').split('\n');
    let touched = false;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s*- \[[ xX]\]\s+)(\S+)(\s.*)?$/);
      if (m && !ID_RE.test(m[2])) {
        const id = 'T-' + String(seq++).padStart(3, '0');
        lines[i] = `${m[1]}${id} ${m[2]}${m[3] || ''}`;
        touched = true; added++;
      } else if (m) { seq++; }
    }
    if (touched) fs.writeFileSync(fp, lines.join('\n'));
  }
  return added;
}

// `commit`: leave a git repository with one commit of what init wrote (lib/init-git.js, D91). Off by default for a library call (tests, the hub's
// Add project, the team runner); `spectoflow init` turns it on unless --no-commit.
function runInit({ target, templatesDir, version, agentsArg, defaults, profile, modules: extraModules, commit = false }) {
  fs.mkdirSync(target, { recursive: true });
  const notes = [];
  const gitBefore = commit ? initGit.before(target) : null;

  let agents, detected = [];
  if (agentsArg) {
    agents = agentsArg.split(',');
  } else {
    detected = detect.detectAgents(target);
    agents = detected.length ? detected : ['claude', 'codex'];
    notes.push(detected.length
      ? `Detected agent(s): ${detected.join(', ')} — active: ${agents[0]}.`
      : 'No agent CLI detected — defaulted to claude + codex.');
  }

  const claude = path.join(target, 'CLAUDE.md');
  if (fs.existsSync(claude) && !fs.existsSync(claude + '.tomerge')) {
    fs.renameSync(claude, claude + '.tomerge');
    notes.push('Existing CLAUDE.md preserved as CLAUDE.md.tomerge — your agent merges it on first run.');
  }

  const spectoflowDir = path.join(target, '.spectoflow');
  const workflowExisted = fs.existsSync(path.join(spectoflowDir, 'workflow.md'));
  const install = chooseInstall(spectoflowDir, profile, extraModules);
  copyFiles(templatesDir, spectoflowDir, modulesLib.filesFor(templatesDir, install.modules));

  const frameworkFiles = ownership.listFrameworkFiles(templatesDir, modulesLib.installedFilter({ modules: install.modules }));
  manifest.writeManifest(spectoflowDir, {
    version,
    files: manifest.hashFileMap(spectoflowDir, frameworkFiles),
  });

  const cfgPath = path.join(spectoflowDir, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const d = defaults || globalConfig.read().defaults;
  cfg.mode = d.mode; cfg.language = d.language; // `design` is a viewer preference now (lib/prefs.js): defaults.design is its fallback
  cfg.profile = install.profile; cfg.modules = install.modules;
  cfg.agents = agents; // the coding agents this project was set up for (update keeps their commands in step)
  // The active agent: an explicit --agent wins; else the global default when it's actually detected
  // here (or nothing is); else the first detected one.
  cfg.agent = agentsArg ? agents[0] : ((detected.includes(d.agent) || !detected.length) ? d.agent : detected[0]);
  if (!agents.includes(cfg.agent)) agents.unshift(cfg.agent);
  cfg.runners = { ...cfg.runners, ...adapters.defaultRunners(agents) };
  // Fit the freshly copied workflow to the project (D75). An existing workflow.md is the user's: never touched.
  let workflowFit = null;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); // the detection below reads the installed modules from it
  if (!workflowExisted) {
    const fit = workflowDetect.detect(target);
    const changed = workflowDetect.applySteps(target, Object.fromEntries(Object.entries(fit.steps).map(([k, v]) => [k, v.enabled])));
    cfg.projectType = fit.projectType;
    cfg.workflowReview = 'pending';
    workflowFit = { ...fit, changed };
  }
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');

  const plansDirName = store.resolvePlansDir(target, cfg);
  const specsDirName = store.resolveSpecsDir(target, cfg);
  fs.mkdirSync(path.join(target, specsDirName), { recursive: true });
  fs.mkdirSync(path.join(target, plansDirName), { recursive: true });
  if (plansDirName !== 'plans') notes.push(`Using existing '${plansDirName}/' as the plans folder (set plansDir in config.json to override).`);
  if (specsDirName !== 'specs') notes.push(`Using existing '${specsDirName}/' as the specs folder (set specsDir in config.json to override).`);

  const added = normalizePlans(target, cfg);
  if (added) notes.push(`Normalized ${added} existing task(s) with stable ids.`);

  const { written: entryFiles, appended, repointed, commands } = adapters.generate(target, agents);
  const written = [...entryFiles, ...commands.created];
  appended.forEach((f) => notes.push(`Existing ${f} kept — a spectoflow section was appended to it so your agent finds ${adapters.BRAIN}.`));
  repointed.forEach((f) => notes.push(`${f} pointed to ${adapters.LEGACY_BRAIN} — now ${adapters.BRAIN}.`));

  // Playwright MCP belongs to the e2e module: wired only when it is installed (`spectoflow add e2e` does it later).
  if (install.modules.includes('e2e')) modulesLib.wirePlaywright(target, agents, notes);
  else notes.push('Core install — optional modules (security, e2e, architecture, analysis…) are one command away: spectoflow modules.');

  // The project card: what the files say about the stack, commands and deploy, in the project memory (D81).
  // Never fatal — a card is a convenience; an existing memory's own lines are kept as they are.
  try {
    const card = projectCard.ensure(target);
    if (card.changed) notes.push(card.empty ? 'Project card started in .spectoflow/memory.md (new project, no code yet — it fills in as code appears: spectoflow context --refresh).' : 'Project card written to .spectoflow/memory.md (stack, commands, modules, deploy) — your agent reads it; refresh: spectoflow context --refresh.');
  } catch (_) {}

  const gi = path.join(target, '.gitignore');
  const giText = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  for (const line of ['.spectoflow/runtime.json', '.spectoflow/runs/', '.claude/worktrees/']) { // volatile, machine-local: the run state and its log (lib/flow/runs.js)
    if (!giText.includes(line)) fs.appendFileSync(gi, ((fs.existsSync(gi) && fs.readFileSync(gi, 'utf8').length) ? '\n' : '') + line + '\n');
  }

  if (workflowFit) {
    // One clause per (on/off, reason): "off: Develop, Unit tests, Review (no code yet)".
    const groups = new Map();
    for (const n of workflowFit.changed) {
      const s = workflowFit.steps[n], key = `${s.enabled ? 'on' : 'off'}|${s.reason}`;
      groups.set(key, [...(groups.get(key) || []), n]);
    }
    const clauses = [...groups].map(([key, names]) => { const [state, reason] = key.split('|'); return `${state}: ${names.join(', ')} (${workflowDetect.REASONS[reason]})`; });
    const phase = workflowFit.phase === 'design' ? 'design phase' : workflowFit.phase === 'new' ? 'new project' : `${workflowFit.projectType} project with code`;
    notes.push(`Workflow fitted to the project (${phase})${clauses.length ? ' — ' + clauses.join('; ') : ' — the default steps fit'}. Your agent will review it with you; change it anytime in the dashboard's Workflow tab.`);
  }

  const unwired = require('./brain-setup').status().filter((a) => !a.wired);
  if (unwired.length) notes.push(`Your second brain isn't connected to ${unwired.map((a) => a.label).join(', ')} yet — run: spectoflow brain setup (once per machine).`);

  let gitResult = null;
  if (gitBefore) { gitResult = initGit.commit(target, gitBefore, written); gitResult.notes.forEach((n) => notes.push(n)); }

  const used = modulesLib.filesFor(templatesDir, install.modules);
  const installed = { profile: install.profile, modules: install.modules, files: used.length, bytes: modulesLib.installSize(templatesDir, install.modules).bytes };
  return { target, agents, detected, written, notes, install: installed, git: gitResult };
}

module.exports = { runInit };
