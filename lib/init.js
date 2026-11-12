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
const mcp = require('./mcp');
const store = require('./store');
const globalConfig = require('./global-config');
const workflowDetect = require('./workflow-detect');
const projectCard = require('./project-card');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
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

function runInit({ target, templatesDir, version, agentsArg, defaults }) {
  fs.mkdirSync(target, { recursive: true });
  const notes = [];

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
  copyDir(templatesDir, spectoflowDir);

  const frameworkFiles = ownership.listFrameworkFiles(templatesDir);
  manifest.writeManifest(spectoflowDir, {
    version,
    files: manifest.hashFileMap(spectoflowDir, frameworkFiles),
  });

  const cfgPath = path.join(spectoflowDir, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const d = defaults || globalConfig.read().defaults;
  cfg.mode = d.mode; cfg.language = d.language; cfg.design = d.design;
  // The active agent: an explicit --agent wins; else the global default when it's actually detected
  // here (or nothing is); else the first detected one.
  cfg.agent = agentsArg ? agents[0] : ((detected.includes(d.agent) || !detected.length) ? d.agent : detected[0]);
  if (!agents.includes(cfg.agent)) agents.unshift(cfg.agent);
  cfg.runners = { ...cfg.runners, ...adapters.defaultRunners(agents) };
  // Fit the freshly copied workflow to the project (D75). An existing workflow.md is the user's: never touched.
  let workflowFit = null;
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

  const { written, appended, repointed } = adapters.generate(target, agents);
  appended.forEach((f) => notes.push(`Existing ${f} kept — a spectoflow section was appended to it so your agent finds ${adapters.BRAIN}.`));
  repointed.forEach((f) => notes.push(`${f} pointed to ${adapters.LEGACY_BRAIN} — now ${adapters.BRAIN}.`));

  const mcpTargets = [path.join(target, '.mcp.json')];
  if (agents.includes('cursor')) mcpTargets.push(path.join(target, '.cursor', 'mcp.json'));
  for (const fp of mcpTargets) {
    const rel = path.relative(target, fp).split(path.sep).join('/');
    const r = mcp.mergeMcpServer(fp, 'playwright', mcp.PLAYWRIGHT_MCP);
    if (r === 'created' || r === 'added') notes.push(`Wired Playwright MCP into ${rel} (npx @playwright/mcp — for the E2E agent; commit it to share).`);
    else if (r === 'skipped') notes.push(`Left ${rel} as-is (couldn't parse it) — add a 'playwright' MCP server yourself for browser-driven E2E.`);
  }

  // The project card: what the files say about the stack, commands and deploy, in the project memory (D81).
  // Never fatal — a card is a convenience; an existing memory's own lines are kept as they are.
  try {
    const card = projectCard.ensure(target);
    if (card.changed) notes.push(card.empty ? 'Project card started in .spectoflow/memory.md (new project, no code yet — it fills in as code appears: spectoflow context --refresh).' : 'Project card written to .spectoflow/memory.md (stack, commands, modules, deploy) — your agent reads it; refresh: spectoflow context --refresh.');
  } catch (_) {}

  const gi = path.join(target, '.gitignore');
  const giText = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  for (const line of ['.spectoflow/runtime.json']) {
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
    const phase = workflowFit.phase === 'design' ? 'design phase' : `${workflowFit.projectType} project with code`;
    notes.push(`Workflow fitted to the project (${phase})${clauses.length ? ' — ' + clauses.join('; ') : ' — the default steps fit'}. Your agent will review it with you; change it anytime in the dashboard's Workflow tab.`);
  }

  const unwired = require('./brain-setup').status().filter((a) => !a.wired);
  if (unwired.length) notes.push(`Your second brain isn't connected to ${unwired.map((a) => a.label).join(', ')} yet — run: spectoflow brain setup (once per machine).`);

  return { target, agents, detected, written, notes };
}

module.exports = { runInit };
