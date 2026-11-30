'use strict';
/*
 * The Console rail's sections (D98b). A long flat list of icons is hard to scan; three small headings make it readable:
 *
 *   Work             board, chat, requests, attention, backlog, workflow, notes, daily meeting
 *   Project          files, agents & skills, second brain, costs, info, connections — and every custom dashboard
 *   Help & settings  documentation, personalize
 *
 * Only the tabs that are ON are laid out, and a viewer's saved order (config.json -> navTabs) is kept inside each section: the
 * sections themselves keep their own order, so a tab moved "above" another section's still reads under its own heading.
 * Pure (no DOM): designs/console.js applies it with CSS `order`; test/dashboard-nav-drawer.test.js checks it.
 */
(function (root) {
  const GROUPS = [
    { id: 'work', tabs: ['board', 'chat', 'requests', 'attention', 'backlog', 'workflow', 'notes', 'meeting'] },
    { id: 'project', tabs: ['files', 'team', 'brain', 'costs', 'info', 'connections'] },
    { id: 'help', tabs: ['docs', 'personalize'] },
  ];
  const FALLBACK = 'project'; // a custom dashboard, or a tab this list does not know yet

  function groupOf(tabId) {
    const g = GROUPS.find((x) => x.tabs.includes(tabId));
    return g ? g.id : FALLBACK;
  }

  // ids: the visible tab ids in the viewer's order. → [{ group, ids }] in section order, empty sections dropped.
  function layout(ids) {
    const out = GROUPS.map((g) => ({ group: g.id, ids: [] }));
    (ids || []).forEach((id) => { out.find((g) => g.group === groupOf(id)).ids.push(id); });
    return out.filter((g) => g.ids.length);
  }

  const api = { GROUPS, FALLBACK, groupOf, layout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpectoNavGroups = api;
})(typeof window !== 'undefined' ? window : globalThis);
