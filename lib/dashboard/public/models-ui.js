'use strict';
/*
 * Models in the dashboard (D97a): Personalize → Models (the default per agent, and per persona / per step under "Advanced") and the small
 * model chip of the chat composer (the model of ONE message). The server owns every rule (lib/models.js): this file only reads
 * config.json → models from project.read, the lists from the models.list op, and saves through settings.save.
 *
 * A classic script loaded BEFORE app.js: it only defines functions, and uses app.js's globals (P, el, t, $, withProject, showNote, flash,
 * REMOTE) when they are called, never while this file is being evaluated.
 */

const MODEL_LISTS = {}; // agent → { data, at, loading, ver }
const MODEL_ID_RE = /^[A-Za-z0-9._:/[\]#@-]{1,100}$/;
const mdValid = (v) => typeof v === 'string' && v[0] !== '-' && MODEL_ID_RE.test(v);
const mdConfig = () => { const m = typeof P !== 'undefined' && P && P.config && P.config.models; return m && typeof m === 'object' ? m : {}; };
// Agents that can be given a model AND are installed here (the others run on their own default).
const mdAgents = () => ((typeof P !== 'undefined' && P && P.knownAgents) || []).filter((a) => a.model && ((P.installedAgents || []).includes(a.id)));
const mdDefault = (agent) => { const d = mdConfig().default; return d && typeof d[agent] === 'string' ? d[agent] : ''; };

function mdLoad(agent, refresh) {
  const e = MODEL_LISTS[agent] || (MODEL_LISTS[agent] = { ver: 0 });
  if (e.loading || (!refresh && e.at && Date.now() - e.at < 120000)) return;
  e.loading = true;
  fetch(withProject('/api/models?agent=' + encodeURIComponent(agent) + (refresh ? '&refresh=1' : '')))
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { e.loading = false; e.at = Date.now(); if (d) { e.data = d; e.ver++; } if (refresh && d && d.apiError) showNote(t('settings.models.apiError', { why: d.apiError }), true); mdRender(true); })
    .catch(() => { e.loading = false; e.at = Date.now(); });
}

// An option's text: the label and the id (an alias like "default" is said in the viewer's language).
function mdOptionText(m) {
  const label = m.id === 'default' ? t('models.alias.default') : m.label;
  return label && label !== m.id ? `${label} · ${m.id}` : m.id;
}
// Fills a <select> for `agent`: first the "inherit / agent default" entry, then the lists grouped by where they come from, then the value in use when
// it is in none of them, then "Custom…". An id that is in no list is fine — it is only a remark, never a refusal.
function mdFillSelect(sel, agent, current, firstLabel, withCustom) {
  sel.innerHTML = '';
  const first = document.createElement('option'); first.value = ''; first.textContent = firstLabel; sel.append(first);
  const entry = MODEL_LISTS[agent] && MODEL_LISTS[agent].data;
  const seen = new Set();
  for (const g of (entry && entry.groups) || []) {
    const og = document.createElement('optgroup'); og.label = t('settings.models.group.' + g.id);
    for (const m of g.models) { seen.add(m.id); const o = document.createElement('option'); o.value = m.id; o.textContent = mdOptionText(m); og.append(o); }
    sel.append(og);
  }
  if (current && !seen.has(current)) {
    const og = document.createElement('optgroup'); og.label = t('settings.models.group.custom');
    const o = document.createElement('option'); o.value = current; o.textContent = current; og.append(o); sel.append(og);
  }
  if (withCustom) { const o = document.createElement('option'); o.value = '__custom__'; o.textContent = t('settings.models.custom'); sel.append(o); }
  sel.value = current || '';
}

// One picker: a select and, once "Custom…" is chosen, a text field. `onPick(id)` gets '' to clear.
function mdPicker(agent, current, firstLabel, onPick, disabled) {
  const box = el('span', 'md-picker');
  const sel = el('select', 'settings-select md-select'); sel.disabled = !!disabled; sel.setAttribute('aria-label', agent);
  mdFillSelect(sel, agent, current, firstLabel, true);
  const input = el('input', 'settings-select md-custom'); input.type = 'text'; input.hidden = true; input.maxLength = 100; input.placeholder = t('settings.models.customPh'); input.spellcheck = false; input.autocomplete = 'off';
  const bad = el('span', 'md-bad', t('settings.models.invalid')); bad.hidden = true;
  const commit = () => { const v = input.value.trim(); if (!v) { input.hidden = true; sel.value = current || ''; return; } if (!mdValid(v)) { bad.hidden = false; return; } bad.hidden = true; onPick(v); };
  sel.addEventListener('change', () => {
    if (sel.value === '__custom__') { input.hidden = false; input.value = ''; input.focus(); return; }
    input.hidden = true; bad.hidden = true; onPick(sel.value);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } else if (e.key === 'Escape') { input.hidden = true; bad.hidden = true; sel.value = current || ''; } });
  input.addEventListener('blur', commit);
  box.append(sel, input, bad);
  return box;
}

// Saves a new models object. The server validates, drops the empty entries and also writes the agent's own project file for the default.
async function mdSave(mutate) {
  const cur = JSON.parse(JSON.stringify(mdConfig()));
  mutate(cur);
  flash();
  let r, j = null;
  try { r = await fetch(withProject('/api/settings'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: cur }) }); j = await r.json(); } catch (_) { r = null; }
  if (!r || !r.ok) { showNote((j && j.error) || t('settings.models.invalid'), true); mdRender(true); return; }
  if (j && j.config && P && P.config) P.config.models = j.config.models;
  const notes = [];
  for (const f of (j && j.modelFiles) || []) {
    if (f.status === 'written') notes.push(t('settings.models.fileWritten', { file: f.file }));
    else if (f.status === 'manual') notes.push(t('settings.models.fileManual', { file: f.file, line: f.line }));
    else if (f.status === 'refused') notes.push(t('settings.models.fileRefused', { file: f.file || '' }));
  }
  showNote([t('settings.models.saved'), ...notes].join(' · '), notes.some((n, i) => (j.modelFiles[i] || {}).status === 'refused'));
  mdRender(true);
}
const mdSetDefault = (agent, id) => mdSave((m) => { m.default = m.default || {}; if (id) m.default[agent] = id; else delete m.default[agent]; });
const mdSetOverride = (level, key, agent, id) => mdSave((m) => { m[level] = m[level] || {}; m[level][key] = m[level][key] || {}; if (id) m[level][key][agent] = id; else delete m[level][key][agent]; });

let mdSig = '';
function mdRender(force) {
  const root = typeof $ === 'function' ? $('#modelsRoot') : null;
  if (root) mdRenderSettings(root, !!force);
  mdRenderChips();
}
function mdRenderSettings(root, force) {
  const c = (P && P.config) || {};
  const agents = mdAgents();
  agents.forEach((a) => mdLoad(a.id, false));
  const sig = JSON.stringify([typeof currentLang === 'string' ? currentLang : 'en', mdConfig(), agents.map((a) => a.id), agents.map((a) => (MODEL_LISTS[a.id] || {}).ver || 0), !!REMOTE, c.agent, (P.agents || []).map((a) => a.name), (P.workflow || []).map((s) => s.id), agents.map((a) => !!((MODEL_LISTS[a.id] || {}).data || {}).apiAvailable)]);
  if (!force && sig === mdSig) return;
  // Never rebuild under a field being typed in: the next render tick does it.
  const ae = document.activeElement;
  if (!force && ae && root.contains(ae) && ae.tagName === 'INPUT') return;
  mdSig = sig;
  root.innerHTML = '';
  if (!agents.length) { root.append(el('p', 'settings-card-note', t('settings.models.none'))); return; }
  if (REMOTE) root.append(el('p', 'settings-card-note', t('settings.models.remote')));
  for (const a of agents) {
    const row = el('div', 'md-row');
    row.append(el('span', 'md-label', a.label || a.id));
    row.append(mdPicker(a.id, mdDefault(a.id), t('settings.models.agentDefault'), (id) => mdSetDefault(a.id, id), REMOTE));
    root.append(row);
  }
  const unsupported = (P.knownAgents || []).filter((a) => !a.model && a.headless && (P.installedAgents || []).includes(a.id));
  if (unsupported.length) root.append(el('p', 'settings-field-hint', t('settings.models.unsupported', { agents: unsupported.map((a) => a.label).join(', ') })));
  const acts = el('div', 'md-actions');
  if (!REMOTE && agents.some((a) => ((MODEL_LISTS[a.id] || {}).data || {}).apiAvailable)) {
    const b = el('button', 'btn', t('settings.models.refresh')); b.type = 'button'; b.title = t('settings.models.refreshTitle');
    b.addEventListener('click', () => agents.forEach((a) => { if (((MODEL_LISTS[a.id] || {}).data || {}).apiAvailable) mdLoad(a.id, true); }));
    acts.append(b);
  }
  if (acts.childNodes.length) root.append(acts);
  root.append(el('p', 'settings-field-hint md-files', t('settings.models.files')));

  // Advanced: a model for one persona or one workflow step — for the active agent (what the other agents keep is said, not hidden).
  const det = document.createElement('details'); det.className = 'md-advanced'; if (mdAdvancedOpen) det.open = true;
  det.addEventListener('toggle', () => { mdAdvancedOpen = det.open; });
  det.append(el('summary', null, t('settings.models.advanced')));
  const active = agents.find((a) => a.id === c.agent);
  if (!active) det.append(el('p', 'settings-card-note', t('settings.models.advancedNone')));
  else {
    det.append(el('p', 'settings-card-note', t('settings.models.advancedNote', { agent: active.label || active.id })));
    const section = (title, level, items) => {
      if (!items.length) return;
      det.append(el('h4', 'md-sub', title));
      const table = (mdConfig()[level]) || {};
      for (const it of items) {
        const row = el('div', 'md-row');
        const lab = el('span', 'md-label', it.title); if (it.key !== it.title) lab.title = it.key;
        row.append(lab);
        const mine = table[it.key] && typeof table[it.key][active.id] === 'string' ? table[it.key][active.id] : '';
        row.append(mdPicker(active.id, mine, t('settings.models.inherit'), (id) => mdSetOverride(level, it.key, active.id, id), REMOTE));
        const others = Object.entries(table[it.key] || {}).filter(([ag]) => ag !== active.id);
        if (others.length) row.append(el('span', 'md-also', t('settings.models.also') + ' ' + others.map(([ag, id]) => `${ag}: ${id}`).join(', ')));
        det.append(row);
      }
    };
    section(t('settings.models.personas'), 'byPersona', (P.agents || []).map((a) => ({ key: a.name, title: a.title || a.name })));
    section(t('settings.models.steps'), 'byStep', (P.workflow || []).filter((s) => s.id).map((s) => ({ key: s.id, title: s.name || s.id })));
  }
  root.append(det);
}
let mdAdvancedOpen = false;

// ---- the chat composer's chip: the model of the next message ----
// A select per chat surface (#runModel in the floating widget, #tabRunModel in the Chat tab). Its first entry says what the message gets without a
// choice (the project default for the agent, or "the agent's own"); picking another one applies to that message only and resets after it is sent.
function mdChipValue(promptEl) {
  const sel = promptEl && promptEl.id === 'tabRunPrompt' ? $('#tabRunModel') : $('#runModel');
  return sel && !sel.hidden && !sel.disabled ? sel.value : '';
}
function mdResetChip(promptEl) {
  const sel = promptEl && promptEl.id === 'tabRunPrompt' ? $('#tabRunModel') : $('#runModel');
  if (sel) sel.value = '';
}
function mdRenderChips() {
  for (const [selId, agentId] of [['#runModel', '#runAgent'], ['#tabRunModel', '#tabRunAgent']]) {
    const sel = $(selId); if (!sel) continue;
    const agentSel = $(agentId);
    const agent = (agentSel && agentSel.value) || (P && P.config && P.config.agent) || '';
    const cap = (P.knownAgents || []).find((a) => a.id === agent);
    const usable = !REMOTE && !!cap && cap.model && (P.installedAgents || []).includes(agent);
    sel.hidden = !usable;
    if (!usable) continue;
    mdLoad(agent, false);
    const def = mdDefault(agent);
    const sig = JSON.stringify([agent, def, (MODEL_LISTS[agent] || {}).ver || 0, typeof currentLang === 'string' ? currentLang : 'en']);
    if (sel.dataset.sig === sig) continue;
    const keep = sel.value;
    mdFillSelect(sel, agent, '', t('chat.model.default', { model: def || t('chat.model.agentOwn') }), false);
    sel.dataset.sig = sig;
    if (keep && Array.from(sel.options).some((o) => o.value === keep)) sel.value = keep;
    sel.title = t('chat.model.title');
  }
}
