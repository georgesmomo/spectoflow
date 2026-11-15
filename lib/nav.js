'use strict';
/*
 * Which dashboard tabs a project starts with (D84). The dashboard grew fifteen tabs; a solo developer going from an idea
 * to a delivered app needs six, and the rest is noise until it is wanted. The default is therefore derived from what
 * the project has installed, not fixed:
 *
 *   always         board · chat · workflow · files · costs · personalize — the loop itself: see the work, talk to the agent,
 *                  watch the graph run, read and edit the files, know what it costs, and the place where every other tab
 *                  is switched on (personalize can never be switched off).
 *   with a module  attention ← governance (the spec guardian posts its findings there), or while a point is waiting ·
 *                  team (Agents & Skills) ← any module beyond the core (there is more to browse) ·
 *                  info ← the devops module or a configured delivery environment (the Delivery section lives there)
 *   opt in         requests · backlog · notes · meeting · docs · brain — nothing installs them, Personalize → Navigation tabs
 *                  turns them on
 *   old projects   a config.json with no `profile`/`modules` predates profiles: it keeps what it always had (everything but
 *                  notes and meeting), so nothing disappears for a project nobody asked to change.
 *
 * This only decides the DEFAULT. A project whose `config.json → navTabs` is saved keeps exactly that list (the dashboard
 * only appends tabs added since, at their own default) — a choice the user made is never overridden.
 */
const modules = require('./modules');
const environments = require('./environments');

// The dashboard's native tab ids, in their standard order (app.js's ROUTES and ops.js mirror it; ops.js reads it from here).
const NATIVE_TABS = ['board', 'chat', 'requests', 'attention', 'backlog', 'workflow', 'team', 'files', 'costs', 'notes', 'meeting', 'info', 'docs', 'brain', 'personalize'];
// What each tab shows, in plain words — what an agent tells a user who asks for something that already exists, and what the generation
// brief says before a custom page is built (D91). `aka`: other words a person uses for it.
const TAB_INFO = {
  board: { label: 'Board', shows: 'the overview: progress, phases, and every task as a list or a Kanban by status (to do, in progress, to validate, done...)', aka: ['kanban', 'overview', 'progress'] },
  chat: { label: 'Chat', shows: 'the conversation with the agent', aka: ['conversation'] },
  requests: { label: 'Requests', shows: 'the tasks waiting for the user: to validate and to analyze', aka: ['to validate', 'validation', 'validate'] },
  attention: { label: 'Attention', shows: 'the points an agent raised for the user, and notes they add', aka: ['alerts', 'notes to self'] },
  backlog: { label: 'Backlog', shows: 'a flat table of every task with its status, owner and level, sortable and filterable, with paging', aka: ['tasks', 'task list', 'todo list', 'statuses'] },
  workflow: { label: 'Workflow', shows: 'the steps of the flow and the live run', aka: ['pipeline', 'steps'] },
  team: { label: 'Agents & Skills', shows: 'the agent personas and the skills installed', aka: ['agents', 'skills'] },
  files: { label: 'Files', shows: 'the project files: browse, read, edit', aka: ['explorer', 'file explorer'] },
  costs: { label: 'Costs', shows: 'what the agents spent, by day, model and step, and the budgets', aka: ['usage', 'spend', 'budget'] },
  notes: { label: 'Notes', shows: 'a scratchpad for the user', aka: ['scratchpad', 'bloc note'] },
  meeting: { label: 'Daily meeting', shows: 'dated meeting notes, written by hand or by the agent', aka: ['standup', 'daily'] },
  info: { label: 'Info', shows: 'a project summary: counts, delivery', aka: ['summary', 'delivery'] },
  docs: { label: 'Documentation', shows: 'the supported agents and the command reference', aka: ['help', 'documentation'] },
  brain: { label: 'Second brain', shows: 'what spectoflow knows about the user and about this project', aka: ['memory', 'memories'] },
  personalize: { label: 'Personalize', shows: 'settings: mode, language, design, tabs, extensions (always on)', aka: ['settings'] },
};

const ALWAYS = ['board', 'chat', 'workflow', 'files', 'costs', 'personalize'];
const LEGACY_OFF = ['notes', 'meeting'];

// ids: every native tab id, in order (the dashboard's NATIVE_TABS). → { legacy, defaults: [{ id, enabled, why }] }
// `why` is a short code the client can show: core | module:<name> | modules | delivery | attention | opt-in | legacy
function defaults(root, config, ids, { attentionOpen = 0 } = {}) {
  const sel = modules.selection(config);
  const has = (m) => sel.modules.includes(m);
  const delivery = (() => { try { return environments.defaultTarget(root) !== 'none'; } catch { return false; } })();
  const out = ids.map((id) => {
    if (ALWAYS.includes(id)) return { id, enabled: true, why: 'core' };
    if (sel.legacy) return LEGACY_OFF.includes(id) ? { id, enabled: false, why: 'opt-in' } : { id, enabled: true, why: 'legacy' };
    if (id === 'attention') return has('governance') ? { id, enabled: true, why: 'module:governance' } : attentionOpen > 0 ? { id, enabled: true, why: 'attention' } : { id, enabled: false, why: 'opt-in' };
    if (id === 'team') return sel.modules.length ? { id, enabled: true, why: 'modules' } : { id, enabled: false, why: 'opt-in' };
    if (id === 'info') return has('devops') ? { id, enabled: true, why: 'module:devops' } : delivery ? { id, enabled: true, why: 'delivery' } : { id, enabled: false, why: 'opt-in' };
    return { id, enabled: false, why: 'opt-in' };
  });
  return { legacy: sel.legacy, defaults: out };
}

// The tabs as they are now: the saved list (config.json -> navTabs) completed with the tabs added since, each at its own default: the
// same reading the dashboard does (app.js currentNavTabs). Returns [{ id, enabled, label, shows }]
function current(root, config, attentionOpen = 0) {
  const def = defaults(root, config, NATIVE_TABS, { attentionOpen }).defaults;
  const dflt = (id) => (def.find((d) => d.id === id) || {}).enabled === true;
  const saved = Array.isArray(config && config.navTabs) ? config.navTabs.filter((v) => v && typeof v.id === 'string' && typeof v.enabled === 'boolean' && NATIVE_TABS.includes(v.id)) : [];
  const base = new Set(saved.map((v) => v.id)).size === saved.length ? saved.map((v) => ({ id: v.id, enabled: v.enabled })) : [];
  NATIVE_TABS.forEach((id, i) => {
    if (base.some((v) => v.id === id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const k = base.findIndex((v) => v.id === NATIVE_TABS[j]); if (k >= 0) { at = k + 1; break; } }
    base.splice(at, 0, { id, enabled: dflt(id) });
  });
  return base.map((v) => ({ id: v.id, enabled: v.id === 'personalize' ? true : v.enabled, label: TAB_INFO[v.id].label, shows: TAB_INFO[v.id].shows }));
}

// A tab by id, label or one of its other names ("tasks" -> backlog). Returns the id, or null.
function resolveTab(word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w) return null;
  return NATIVE_TABS.find((id) => id === w || TAB_INFO[id].label.toLowerCase() === w || TAB_INFO[id].aka.includes(w)) || null;
}

module.exports = { defaults, ALWAYS, NATIVE_TABS, TAB_INFO, current, resolveTab };
