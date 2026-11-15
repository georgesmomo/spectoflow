'use strict';
/*
 * Capabilities in plain words (D94). A step asks for a capability (`intake`, `planning`, `quality`…), an agent persona implements it, a skill is
 * the procedure — the ids are how the files talk, and a person reading the dashboard should never have to guess what "intake" means. So
 * wherever a capability is shown, it is shown as `capLabel(id)` ("Understanding the request") with one sentence, `capWhat(id)`, on hover and in
 * the step drawer. The ids in the markdown files do not change. Strings are in i18n.js (`cap.<id>` and `cap.<id>.what`, six languages); an id
 * with no entry (a user's own capability) is shown as it is.
 *
 * A classic script loaded after i18n.js and before app.js: it only defines functions and uses the global `t` / `el` when they are called.
 */
const CAP_IDS = ['intake', 'research', 'analysis', 'architecture', 'planning', 'testing', 'implementation', 'security', 'quality', 'design', 'operations', 'governance', 'customization'];

function capKnown(id) { return CAP_IDS.includes(String(id || '')); }
function capLabel(id) {
  const key = 'cap.' + id;
  if (!capKnown(id) || typeof t !== 'function') return String(id || '');
  const v = t(key);
  return v === key ? String(id) : v;
}
function capWhat(id) {
  if (!capKnown(id) || typeof t !== 'function') return '';
  const key = 'cap.' + id + '.what', v = t(key);
  return v === key ? '' : v;
}
// A little element: the plain label, the sentence and the id as its tooltip.
function capChip(id, cls) {
  const s = el('span', cls || 'cap-chip', capLabel(id));
  const w = capWhat(id);
  if (w) s.title = w + ' (' + id + ')';
  return s;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { CAP_IDS, capLabel, capWhat, capChip, capKnown };
