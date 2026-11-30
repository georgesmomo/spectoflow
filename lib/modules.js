'use strict';
/*
 * Profiles and modules — what `init` installs and what `add` / `remove` change afterwards (D82).
 *
 * The kit in templates/ is the FULL set (12 agents, 16 skills…). A project gets only a slice of it:
 *   core      — what the core workflow needs, nothing else (installed by default);
 *   standard  — core + the modules most projects want;
 *   full      — everything (what spectoflow installed before 0.36, and what a project with no `profile` in its
 *               config.json is treated as — an existing install keeps everything it has).
 * A module is a named group of agents / skills / files (+ an optional side effect: the Playwright MCP wiring).
 * This file is the ONE place that says which template file belongs to what; a test pins that every agent and
 * skill the kit ships is assigned, so a new one cannot be orphaned.
 *
 * The installed set lives in `config.json` (`profile`, `modules`). `update` only ever touches the files of what
 * is installed; `remove` never deletes a file the user modified (manifest hash, like `update`).
 */
const fs = require('fs');
const path = require('path');
const manifest = require('./manifest');
const mcp = require('./mcp');

// What the core workflow resolves to: Spec/Plan/Develop/Unit tests/Review (+ the clarify reflex).
const CORE = {
  agents: ['product-manager', 'tech-lead', 'developer', 'qa-engineer', 'code-reviewer'],
  skills: ['clarify', 'write-spec', 'write-plan', 'implement', 'write-tests', 'code-review'],
};

const MODULES = {
  analysis: { label: 'Analysis', description: 'Brainstorm and requirements analysis before the spec', agents: ['business-analyst'], skills: ['analyze-requirements', 'brainstorm'] },
  architecture: { label: 'Architecture', description: 'Architecture decisions (ADR, C4)', agents: ['architect'], skills: ['write-adr'] },
  security: { label: 'Security', description: 'Security review (OWASP)', agents: ['security-engineer'], skills: ['security-review'] },
  e2e: { label: 'Playwright browser tests', description: 'Browser-driven tests with Playwright, for the Integration and End-to-end steps (+ Playwright MCP wired into .mcp.json)', agents: [], skills: ['write-e2e-tests'], mcp: true },
  governance: { label: 'Governance', description: 'Spec/code drift guardian and its optional Stop hook', agents: ['spec-source-guardian'], skills: ['audit-source'], files: ['hooks/spec-drift.js', 'lib/spec-drift.js'] },
  customization: { label: 'Customization', description: 'Generate your own dashboards, skills and agents', agents: ['framework-curator'], skills: ['generate-agent', 'generate-dashboard', 'generate-skill', 'propose-customizations'], files: ['dashboards/.gitkeep'] },
  devops: { label: 'DevOps', description: 'Deliver the app: Dockerfile + compose, then `spectoflow deliver` (the Deliver step)', agents: ['devops'], skills: ['deploy'] },
  coolify: { label: 'Coolify', description: 'Deliver to a Coolify instance through its API (needs DevOps)', agents: [], skills: ['deploy-coolify'], requires: ['devops'] },
  dokploy: { label: 'Dokploy', description: 'Deliver to a Dokploy instance through its API (needs DevOps)', agents: [], skills: ['deploy-dokploy'], requires: ['devops'] },
  vercel: { label: 'Vercel', description: 'Deliver to Vercel with its CLI (needs DevOps)', agents: [], skills: ['deploy-vercel'], requires: ['devops'] },
  netlify: { label: 'Netlify', description: 'Deliver a static site to Netlify with its CLI (needs DevOps)', agents: [], skills: ['deploy-netlify'], requires: ['devops'] },
  'cloudflare-pages': { label: 'Cloudflare Pages', description: 'Deliver a static site to Cloudflare Pages with wrangler (needs DevOps)', agents: [], skills: ['deploy-cloudflare-pages'], requires: ['devops'] },
  render: { label: 'Render', description: 'Deliver to a Render service through its API (needs DevOps)', agents: [], skills: ['deploy-render'], requires: ['devops'] },
  ux: { label: 'UX', description: 'The UX designer persona', agents: ['ux-designer'], skills: [] },
};
const MODULE_NAMES = Object.keys(MODULES);

const PROFILES = {
  core: [],
  standard: ['analysis', 'architecture', 'e2e', 'security'],
  full: MODULE_NAMES.slice(),
};
const DEFAULT_PROFILE = 'core';

const posix = (p) => p.split(path.sep).join('/');
const toDisk = (base, rel) => path.join(base, rel.split('/').join(path.sep));

function walk(dir, base, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else out.push(posix(path.relative(base, abs)));
  }
}
function allTemplateFiles(templatesDir) { const out = []; walk(templatesDir, templatesDir, out); return out.sort(); }

// Files a module owns, as a predicate over a template-relative path.
function moduleFiles(name) {
  const m = MODULES[name];
  const exact = new Set([...(m.files || []), ...m.agents.map((a) => `agents/${a}.md`)]);
  const skillDirs = m.skills.map((s) => `skills/${s}/`);
  return (rel) => exact.has(rel) || skillDirs.some((d) => rel.startsWith(d));
}
const MODULE_MATCHERS = Object.fromEntries(MODULE_NAMES.map((n) => [n, moduleFiles(n)]));
const coreAgentFiles = new Set(CORE.agents.map((a) => `agents/${a}.md`));
const coreSkillDirs = CORE.skills.map((s) => `skills/${s}/`);

// 'core' | <module name> | null (an agent/skill the kit ships that nothing claims — a test fails on it).
function ownerOf(rel) {
  for (const n of MODULE_NAMES) if (MODULE_MATCHERS[n](rel)) return n;
  if (rel.startsWith('agents/') || rel.startsWith('skills/') || rel.startsWith('hooks/')) {
    return coreAgentFiles.has(rel) || coreSkillDirs.some((d) => rel.startsWith(d)) ? 'core' : null;
  }
  return 'core'; // SPECTOFLOW.md, workflow.md, config.json, policy.md, capabilities.md, README.md, package.json, lib/…
}

// What a project's config.json says is installed. No `profile` and no `modules` = a project from before
// profiles existed → everything.
function selection(config) {
  const c = config || {};
  if (Array.isArray(c.modules)) {
    const modules = MODULE_NAMES.filter((n) => c.modules.includes(n));
    return { profile: c.profile || profileNameOf(modules), modules, legacy: false };
  }
  if (typeof c.profile === 'string' && PROFILES[c.profile]) return { profile: c.profile, modules: PROFILES[c.profile].slice(), legacy: false };
  return { profile: 'full', modules: MODULE_NAMES.slice(), legacy: true };
}
function profileNameOf(modules) {
  const set = [...modules].sort().join(',');
  for (const [name, list] of Object.entries(PROFILES)) if ([...list].sort().join(',') === set) return name;
  return 'custom';
}

// Full = every module on: it also takes whatever the kit ships that no module claims (a test pins there is none).
const hasAll = (modules) => MODULE_NAMES.every((n) => modules.includes(n));
const wanted = (rel, modules) => { const o = ownerOf(rel); return o === 'core' || modules.includes(o) || (o === null && hasAll(modules)); };

// Template-relative files for core + the given modules. `userOwned` keeps config.json / workflow.md in.
function filesFor(templatesDir, modules, { userOwned = true } = {}) {
  const ownership = require('./ownership');
  return allTemplateFiles(templatesDir).filter((rel) => {
    if (!userOwned && ownership.USER_OWNED.has(rel)) return false;
    return wanted(rel, modules);
  });
}
// A predicate for ownership.listFrameworkFiles: is this file part of what the project has installed?
function installedFilter(config) {
  const { modules } = selection(config);
  return (rel) => wanted(rel, modules);
}

function bytesOf(templatesDir, rels) {
  return rels.reduce((n, rel) => n + fs.statSync(toDisk(templatesDir, rel)).size, 0);
}
// { files, bytes } of a profile's / module list's install (config.json + workflow.md included).
function installSize(templatesDir, modules) {
  const rels = filesFor(templatesDir, modules);
  return { files: rels.length, bytes: bytesOf(templatesDir, rels) };
}

// Which module (if any) provides this skill / capability — used to say what to `add`.
function moduleOfSkill(skill) { return MODULE_NAMES.find((n) => MODULES[n].skills.includes(skill)) || null; }

// ---- config.json read/write (formatting as init writes it) --------------------------------------------------
function cfgPath(root) { return path.join(root, '.spectoflow', 'config.json'); }
function readCfg(root) { try { return JSON.parse(fs.readFileSync(cfgPath(root), 'utf8')); } catch { return {}; } }
function writeCfg(root, cfg) { fs.writeFileSync(cfgPath(root), JSON.stringify(cfg, null, 2) + '\n'); }

// ---- list -------------------------------------------------------------------------------------------------------
function list(root, templatesDir) {
  const cfg = readCfg(root);
  const sel = selection(cfg);
  return {
    profile: sel.profile, legacy: sel.legacy,
    modules: MODULE_NAMES.map((name) => {
      const rels = allTemplateFiles(templatesDir).filter((r) => MODULE_MATCHERS[name](r));
      return { name, label: MODULES[name].label, description: MODULES[name].description, installed: sel.modules.includes(name), files: rels.length, bytes: bytesOf(templatesDir, rels) };
    }),
  };
}

// ---- workflow side: which step belongs to a module ----------------------------------------------------------
function stepsOf(root, name) {
  const store = require('./store');
  const m = MODULES[name];
  return store.readWorkflow(root).filter((s) => s.skill && m.skills.includes(s.skill));
}
// A step resolves when an agent with its capability and its skill file are both on disk.
function stepResolves(root, step) {
  const store = require('./store');
  if (!step.cap) return true;
  if (!store.readAgents(root).some((a) => a.capability === step.cap)) return false;
  const skill = step.skill && require('./flow/resolve').effectiveSkill(root, step.skill);
  return !skill || fs.existsSync(path.join(root, '.spectoflow', 'skills', skill, 'SKILL.md'));
}
// The module a step is waiting for: its agent / skill are not on disk and the module that ships its skill is not installed (D95a). null when it runs as is.
function missingModule(root, step) {
  if (!step || !step.skill || stepResolves(root, step)) return null;
  const mod = moduleOfSkill(step.skill);
  return mod && !selection(readCfg(root)).modules.includes(mod) ? mod : null;
}
// The project's coding agents: what init recorded in config.json (`agents`); for an older project, the active
// agent plus the configured runners that are actually installed here.
function projectAgents(root) {
  const cfg = readCfg(root);
  if (Array.isArray(cfg.agents)) return cfg.agents.filter((a) => typeof a === 'string');
  const detect = require('./detect');
  return [...new Set([cfg.agent, ...Object.keys(cfg.runners || {})].filter(Boolean))].filter((id) => id === cfg.agent || detect.isAgentInstalled(id, root));
}

function mcpTargets(root) {
  const out = [path.join(root, '.mcp.json')];
  if (projectAgents(root).includes('cursor') || fs.existsSync(path.join(root, '.cursor'))) out.push(path.join(root, '.cursor', 'mcp.json'));
  return out;
}
// Wire (or unwire) Playwright MCP — never touches an entry the user wrote.
function wirePlaywright(root, agents, notes) {
  const targets = [path.join(root, '.mcp.json')];
  if ((agents || []).includes('cursor')) targets.push(path.join(root, '.cursor', 'mcp.json'));
  for (const fp of targets) {
    const rel = posix(path.relative(root, fp));
    const r = mcp.mergeMcpServer(fp, 'playwright', mcp.PLAYWRIGHT_MCP);
    if (r === 'created' || r === 'added') notes.push(`Wired Playwright MCP into ${rel} (npx @playwright/mcp — for the E2E agent; commit it to share).`);
    else if (r === 'skipped') notes.push(`Left ${rel} as-is (couldn't parse it) — add a 'playwright' MCP server yourself for browser-driven E2E.`);
  }
}

function removeAndPrune(fp, stop) {
  fs.unlinkSync(fp);
  let dir = path.dirname(fp);
  while (dir.startsWith(stop + path.sep)) {
    try { if (fs.readdirSync(dir).length) break; fs.rmdirSync(dir); } catch { break; }
    dir = path.dirname(dir);
  }
}

function setSteps(root, names, enabled) {
  return require('./workflow-detect').applySteps(root, Object.fromEntries(names.map((n) => [n, enabled])));
}

// ---- add ----------------------------------------------------------------------------------------------------------
function add(root, templatesDir, name) {
  if (!MODULES[name]) throw new Error(`unknown module "${name}" — one of: ${MODULE_NAMES.join(', ')}`);
  const sf = path.join(root, '.spectoflow');
  if (!fs.existsSync(sf)) throw new Error('no spectoflow project here — run: spectoflow init');
  // A module that builds on another (the platform deploy skills use the devops agent) brings it along first.
  const brought = [];
  for (const dep of MODULES[name].requires || []) if (!selection(readCfg(root)).modules.includes(dep)) brought.push([dep, add(root, templatesDir, dep)]);
  const cfg = readCfg(root), sel = selection(cfg);
  const report = { module: name, already: sel.modules.includes(name), created: [], adopted: [], kept: [], enabledSteps: [], notes: [] };
  for (const [dep, sub] of brought) {
    report.created.push(...sub.created); report.adopted.push(...sub.adopted); report.kept.push(...sub.kept); report.enabledSteps.push(...sub.enabledSteps);
    report.notes.push(`Also added the ${dep} module (${MODULES[name].label} needs it).`);
  }
  const mf = manifest.readManifest(sf) || { version: null, files: {} };
  const files = allTemplateFiles(templatesDir).filter((r) => MODULE_MATCHERS[name](r));
  for (const rel of files) {
    const src = fs.readFileSync(toDisk(templatesDir, rel)), dst = toDisk(sf, rel);
    if (!fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, src);
      mf.files[rel] = manifest.sha256(src); report.created.push(rel);
    } else if (manifest.sha256(fs.readFileSync(dst)) === manifest.sha256(src)) {
      mf.files[rel] = manifest.sha256(src); report.adopted.push(rel);
    } else report.kept.push(rel); // yours, different from the kit: left exactly as it is
  }
  manifest.writeManifest(sf, mf);
  const modules = MODULE_NAMES.filter((n) => n === name || sel.modules.includes(n));
  cfg.modules = modules; cfg.profile = profileNameOf(modules);
  writeCfg(root, cfg);
  if (MODULES[name].mcp) wirePlaywright(root, projectAgents(root), report.notes);
  // Steps that were off only because this module was missing come back on — when the file analysis agrees.
  const fit = require('./workflow-detect').detect(root);
  const want = stepsOf(root, name).filter((s) => !s.enabled && fit.steps[s.name] && fit.steps[s.name].enabled).map((s) => s.name);
  report.enabledSteps = setSteps(root, want, true);
  return report;
}

// ---- enable steps (D89) ------------------------------------------------------------------------------------------
// Switch workflow steps ON by name (case and spelling free: "unit tests", "Unit-tests"); a step whose skill belongs to a module that is
// not installed brings the module first (it only adds markdown files). Never switches anything off.
// → { enabled: [names switched on now], already: [names], unknown: [as given], installed: [modules added] }
function enableSteps(root, templatesDir, names) {
  const store = require('./store'), detect = require('./workflow-detect'), slug = require('./flow/parse').slug;
  const out = { enabled: [], already: [], unknown: [], installed: [] };
  const on = () => new Set(detect.currentSteps(root).filter((s) => s.enabled).map((s) => s.name));
  const before = on();
  const todo = [];
  for (const raw of names || []) {
    const st = store.readWorkflow(root).find((s) => slug(s.name) === slug(raw) || s.id === slug(raw));
    if (!st) { out.unknown.push(String(raw)); continue; }
    if (before.has(st.name) && stepResolves(root, st)) { out.already.push(st.name); continue; }
    todo.push(st);
  }
  for (const st of todo) {
    const mod = st.skill ? moduleOfSkill(st.skill) : null;
    if (mod && !stepResolves(root, st) && !selection(readCfg(root)).modules.includes(mod)) { add(root, templatesDir, mod); out.installed.push(mod); }
  }
  detect.applySteps(root, Object.fromEntries(todo.map((s) => [s.name, true])));
  const after = on();
  out.enabled = todo.map((s) => s.name).filter((n) => after.has(n) && !before.has(n));
  return out;
}

// ---- remove -------------------------------------------------------------------------------------------------------
function remove(root, templatesDir, name) {
  if (!MODULES[name]) throw new Error(`unknown module "${name}" — one of: ${MODULE_NAMES.join(', ')}`);
  const sf = path.join(root, '.spectoflow');
  if (!fs.existsSync(sf)) throw new Error('no spectoflow project here — run: spectoflow init');
  const cfg = readCfg(root), sel = selection(cfg);
  const report = { module: name, already: !sel.modules.includes(name), removed: [], kept: [], disabledSteps: [], notes: [] };
  const mf = manifest.readManifest(sf) || { version: null, files: {} };
  const stepsBefore = stepsOf(root, name);
  const files = allTemplateFiles(templatesDir).filter((r) => MODULE_MATCHERS[name](r));
  for (const rel of files) {
    const dst = toDisk(sf, rel);
    if (!fs.existsSync(dst)) { delete mf.files[rel]; continue; }
    const disk = manifest.sha256(fs.readFileSync(dst));
    const base = mf.files[rel] !== undefined ? mf.files[rel] : manifest.sha256(fs.readFileSync(toDisk(templatesDir, rel)));
    if (disk === base) { removeAndPrune(dst, sf); report.removed.push(rel); }
    else report.kept.push(rel); // modified by the user: stays, and is theirs from now on
    delete mf.files[rel];
  }
  manifest.writeManifest(sf, mf);
  const modules = sel.modules.filter((n) => n !== name);
  cfg.modules = modules; cfg.profile = profileNameOf(modules);
  writeCfg(root, cfg);
  if (MODULES[name].mcp) {
    for (const fp of mcpTargets(root)) {
      if (mcp.removeMcpServer(fp, 'playwright', mcp.PLAYWRIGHT_MCP) === 'removed') report.notes.push(`Removed the Playwright MCP entry from ${posix(path.relative(root, fp))}.`);
    }
  }
  // A step that can no longer resolve would fail the orchestrator: switch it off (visible in workflow.md).
  const dead = stepsBefore.filter((s) => s.enabled && !stepResolves(root, s)).map((s) => s.name);
  report.disabledSteps = setSteps(root, dead, false);
  return report;
}

module.exports = {
  CORE, MODULES, MODULE_NAMES, PROFILES, DEFAULT_PROFILE,
  ownerOf, selection, profileNameOf, filesFor, installedFilter, installSize, moduleOfSkill,
  list, add, remove, enableSteps, stepResolves, missingModule, readCfg, projectAgents, wirePlaywright, allTemplateFiles, removeAndPrune,
};
