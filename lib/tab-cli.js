'use strict';
/*
 * `spectoflow tab` — switch a dashboard tab on or off from the terminal, the same thing as Personalize → Navigation tabs (D91).
 * A new project shows every tab but Notes and Daily meeting (D95a); a project that saved its own list may have hidden others. Someone who asks an
 * agent for a view that a built-in tab already gives must be told so and have it turned on — not get a hand-made copy.
 *
 *   spectoflow tab [list] [--json]            every tab, on or off, and what it shows
 *   spectoflow tab enable <tab>               (a tab by id, label or common name: backlog, "task list", kanban…)
 *   spectoflow tab disable <tab>              Personalize can never be switched off
 *
 * It edits config.json → navTabs the way the dashboard's own save does (the whole list, every tab once), so the open dashboard follows.
 */
const fs = require('fs');
const path = require('path');
const nav = require('./nav');
const store = require('./store');

function write(root, list) {
  const cp = path.join(root, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8'));
  cfg.navTabs = list.map((v) => ({ id: v.id, enabled: v.enabled }));
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2) + '\n');
}

// → { ok, id, enabled, changed, label, message }  (message when not ok)
function set(root, word, enabled) {
  const id = nav.resolveTab(word);
  if (!id) return { ok: false, message: `no such tab: "${word}" (spectoflow tab list)` };
  if (id === 'personalize' && !enabled) return { ok: false, id, message: 'Personalize stays on: it is the only place a tab can be switched back on.' };
  const list = nav.current(root, store.readConfig(root));
  const entry = list.find((v) => v.id === id);
  const changed = entry.enabled !== enabled;
  if (changed) { entry.enabled = enabled; write(root, list); }
  return { ok: true, id, enabled, changed, label: entry.label };
}

function main(argv, { cwd = process.cwd(), c, out = console.log } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String };
  if (!fs.existsSync(path.join(cwd, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const json = argv.includes('--json');
  const pos = argv.filter((a) => !a.startsWith('--'));
  const sub = ['list', 'enable', 'disable', 'on', 'off'].includes(pos[0]) ? pos[0] : (pos.length ? 'enable' : 'list');
  const word = pos[0] && ['list', 'enable', 'disable', 'on', 'off'].includes(pos[0]) ? pos.slice(1).join(' ') : pos.join(' ');
  if (sub === 'list') {
    const list = nav.current(cwd, store.readConfig(cwd));
    if (json) { out(JSON.stringify({ tabs: list }, null, 2)); return 0; }
    for (const t of list) out(`  ${t.enabled ? color.g('●') : color.dim('○')} ${color.bold(t.id.padEnd(12))} ${color.dim(t.shows)}`);
    out(`\n  ${color.g('spectoflow tab enable <tab>')}   ${color.g('spectoflow tab disable <tab>')}`);
    return 0;
  }
  if (!word) { out(`Which tab? spectoflow tab ${sub} <tab>   (spectoflow tab list)`); return 1; }
  const r = set(cwd, word, sub === 'enable' || sub === 'on');
  if (json) { out(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1; }
  if (!r.ok) { out(`${color.y('!')} ${r.message}`); return 1; }
  out(`${color.g('✓')} ${r.label} tab is ${r.enabled ? 'on' : 'off'}${r.changed ? '' : ' (it already was)'} — ${r.enabled ? 'it shows in the dashboard menu now (spectoflow dashboard)' : 'hidden from the menu'}.`);
  return 0;
}

module.exports = { main, set };
