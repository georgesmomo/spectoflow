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

module.exports = { defaults, ALWAYS };
