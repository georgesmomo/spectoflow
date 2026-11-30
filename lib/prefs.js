'use strict';
/*
 * Per-viewer interface preferences — theme, design, last tab, chat open, sidebar, board view, expanded phases, chat size and view —
 * kept OUT of the committed .spectoflow/config.json (D82). They are one person's taste, not the project's rules:
 * a click on the theme toggle used to dirty git and, worse, be shared with the whole team through the repo.
 *
 * They live in the dashboard workspace, per project: projects/<id>/prefs.json (a folder not yet registered gets
 * projects/u-<hash of its path>/ and the file follows it when the project is registered). Project-level keys
 * (mode, language, agent, kanbanColumns, navTabs, commands, workflowAutoEnable, memoryAutoAdd, remoteRuns…)
 * stay in config.json.
 *
 * Reads layer: prefs.json > a legacy value still sitting in config.json > the global default (design only).
 * The dashboard still sees ONE `config` object (project.read merges them), so the front-end, the online relay's
 * cached snapshot and the design stamped into the first paint all keep working unchanged. Online, every viewer
 * of a project on a machine shares that machine's prefs — what config.json gave before, minus the git noise;
 * per-account preferences would need server-side storage and are not part of this.
 * `spectoflow update` moves leftovers out of config.json (migrate).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const registry = require('./registry');
const workspace = require('./workspace');
const globalConfig = require('./global-config');
const { withLock } = require('./lock');

// key → sanitizer returning the clean value or undefined (rejected, left as it was).
const KEYS = {
  design: (v) => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v) ? v : undefined),
  theme: (v) => (['light', 'dark'].includes(v) ? v : undefined),
  boardView: (v) => (['list', 'kanban'].includes(v) ? v : undefined),
  sideHidden: (v) => (typeof v === 'boolean' ? v : undefined),
  expandedPhases: (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : undefined),
  activeTab: (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined),
  chatOpen: (v) => (typeof v === 'boolean' ? v : undefined),
  chatSize: (v) => (['normal', 'large'].includes(v) ? v : undefined), // the floating chat's panel size (D98a)
  chatMode: (v) => (['chat', 'terminal'].includes(v) ? v : undefined), // the chat as a conversation or as the raw stream (D98a)
  // the detail panel's width in px (D98b): the dashboard clamps it to 360 px … 90% of the window, here only sanity
  drawerWidth: (v) => (Number.isFinite(v) && v >= 200 && v <= 10000 ? Math.round(v) : undefined),
};
const NAMES = Object.keys(KEYS);

function clean(obj) {
  const out = {};
  for (const k of NAMES) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, k)) { const v = KEYS[k](obj[k]); if (v !== undefined) out[k] = v; }
  }
  return out;
}

function unregisteredId(root) { return 'u-' + crypto.createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 12); }
function folder(root) {
  const entry = registry.findByPath(root);
  return workspace.projectDir(entry ? entry.id : unregisteredId(root));
}
const fileFor = (root) => path.join(folder(root), 'prefs.json');

function read(root) {
  try { return clean(JSON.parse(fs.readFileSync(fileFor(root), 'utf8'))); } catch { return {}; }
}

// Merge a validated patch into the file (read-modify-write under a lock, write-then-rename). → the prefs.
function write(root, patch) {
  const fp = fileFor(root);
  return withLock(fp + '.lock', () => {
    const next = { ...read(root), ...clean(patch) };
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(tmp, fp);
    return next;
  });
}

// What the dashboard receives as `config`: the project's config with the viewer keys layered on.
function merge(root, cfg) {
  const base = cfg || {};
  const out = { ...base, ...read(root) };
  if (out.design === undefined) { try { out.design = globalConfig.read().defaults.design; } catch { /* default stays unset */ } }
  return out;
}
const effective = (root) => merge(root, require('./store').readConfig(root));

// A registered project takes over the prefs it had while it was only a path.
function adopt(root, id) {
  try {
    const from = path.join(workspace.projectDir(unregisteredId(root)), 'prefs.json');
    const to = path.join(workspace.projectDir(id), 'prefs.json');
    if (fs.existsSync(from) && !fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); }
  } catch { /* prefs are a convenience */ }
}

// Move viewer keys still in config.json into prefs.json (an existing pref wins) and strip them from the config.
// With dryRun, reports only. → the keys that were (or would be) moved.
function migrate(root, { dryRun = false } = {}) {
  const cp = path.join(root, '.spectoflow', 'config.json');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); } catch { return []; }
  const present = NAMES.filter((k) => Object.prototype.hasOwnProperty.call(cfg, k));
  if (!present.length || dryRun) return present;
  const have = read(root), carry = {};
  for (const k of present) if (!(k in have)) carry[k] = cfg[k];
  if (Object.keys(clean(carry)).length) write(root, carry);
  for (const k of present) delete cfg[k];
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2) + '\n');
  return present;
}

module.exports = { KEYS: NAMES, clean, read, write, merge, effective, adopt, migrate, fileFor };
