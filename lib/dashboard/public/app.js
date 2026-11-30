'use strict';
// Kept as a mutable object (not reassigned) so every existing STATUS[key] lookup keeps working
// unchanged; updateStatusLabels() (called at the top of every render()) refreshes its values from
// the current UI language, so a language change re-labels every status chip/column/legend for free.
const STATUS = { todo:'To do', in_progress:'In progress', to_validate:'To validate', to_analyze:'To analyze', done:'Done', blocked:'Blocked' };
function updateStatusLabels(){ for(const k of Object.keys(STATUS)) STATUS[k]=t('status.'+k); }
let P = null, openTaskId = null;
let filter = { status: 'all', q: '' }; // board filter state — client-side only, read-only
// boardView/sideHidden/expandedPhases/activeTab/chatOpen used to be per-viewer localStorage
// preferences; they are now real project settings, persisted server-side via /api/settings (same
// mechanism as design/mode/language/agent — see saveSetting() below) so they survive a reload on any
// device/browser, including through the online-hosted dashboard. Each starts at the same default the
// old localStorage-absent fallback used, then is reconciled from P.config the first time it loads
// (see syncSettingsFromServer(), called once from load()) — after that they're local state mutated
// only by user actions, exactly like the old localStorage-backed vars were.
// The 14 native tab ids, mirroring ops.js's NATIVE_TABS exactly — the client's own source of truth
// for "what's a real native tab id" (used to validate P.config.navTabs before trusting it, same
// defensive stance as ROUTES further down). Task 1 shipped the original 11, all default-enabled; Task
// 2 (Sous-projet C) registered 'notes' — the Bloc note scratchpad — as the first tab that must start
// OFF by default (an opt-in feature, per the user's explicit request); Task 3 registers 'meeting' —
// the Daily meeting tab — the same way, so DEFAULT_OFF_TABS exists rather than a blanket "every
// native tab defaults to enabled" the way Task 1 assumed.
const NATIVE_TABS = ['board', 'chat', 'requests', 'attention', 'backlog', 'workflow', 'team', 'files', 'costs', 'notes', 'meeting', 'info', 'connections', 'docs', 'brain', 'personalize'];
// Which tabs a project starts with is the server's call (lib/nav.js, sent as P.nav): every tab but the opt-in Notes and Daily meeting
// (D95a), unless the project saved its own list. This fallback is for a hub that does not say.
const DEFAULT_OFF_TABS = new Set(['notes', 'meeting']);
function navDefaultEnabled(id) {
  if (id === 'personalize') return true;
  const d = P && P.nav && P.nav.defaults, e = Array.isArray(d) && d.find((x) => x && x.id === id);
  return e ? !!e.enabled : !DEFAULT_OFF_TABS.has(id);
}
function defaultNavTabs() { return NATIVE_TABS.map((id) => ({ id, enabled: navDefaultEnabled(id) })); }
let boardView = 'list'; // 'list' | 'kanban'
let sideHidden = false; // right sidebar (Journal/Specs/Running) — mainly to give Kanban's own-width columns more room
// Kanban column visibility + per-column page size (Sous-projet B, Task 2) — same persisted-project-
// setting shape as the vars above. kanbanColumns defaults to every status (today's behavior); the
// server (writeConfig()) refuses to ever persist an empty array, and the client UI mirrors that same
// rule (see toggleKanbanColumn()) so the last visible column can't be turned off either way.
let kanbanColumns = Object.keys(STATUS);
let kanbanPageSize = 10; // 10 | 20
// Per-column "show more" reveal state — deliberately NOT persisted (a per-view convenience, not a
// saved preference): starts empty every load and is reset on any full render() tick (SSE reload) or
// on re-filtering (search) / changing the page size, but survives a "Show more" click itself (that
// handler adds to this set then re-renders the board without clearing it first).
let kanbanExpanded = new Set();
let backlogFilter = { status: 'open', q: '' }; // backlog defaults to open (not-done) tasks
let backlogSort = { col: 'id', dir: 'asc' };   // backlog sort state — client-side only
let backlogPage = 1; const BACKLOG_PAGE = 25;   // backlog pagination — client-side only
let attnFilter = 'open';                          // attention tab filter — client-side only
// The design skin itself is applied server-side, before the client even sees this file: hub-server.js
// (lib/dashboard/inject-design.js) stamps data-design="..." straight into the served index.html's
// <html> tag from the project's real config.design — no localStorage read needed for first paint.

// The project this dashboard tab is showing — derived once from the URL's /p/<id>/... prefix. The
// hub-server's legacy-route redirect (sub-project 3) guarantees a bookmark without this prefix never
// reaches this file directly; it 302s to a /p/<id>/... URL first. Null defensively (no prefix at
// all) — every helper below no-ops in that case rather than assuming the prefix is always present.
const PROJECT_ID = (() => { const m = location.pathname.match(/^\/p\/([0-9a-f]{6})(?:\/|$)/); return m ? m[1] : null; })();
// Every /api/* fetch/EventSource call funnels its URL through this — the one place a project id gets
// attached, so no call site can forget it. Handles both "no query string yet" (?p=) and "already has
// one" (&p=, e.g. '/api/agentfile?path=...').
function withProject(url) { if (!PROJECT_ID) return url; return url + (url.includes('?') ? '&' : '?') + 'p=' + encodeURIComponent(PROJECT_ID); }
// Prefixes an app-internal path (e.g. '/board', '/custom/x') with /p/<id> for history.pushState/
// replaceState — every page navigation this file performs stays within the current project.
function projectPath(rest) { return PROJECT_ID ? '/p/' + PROJECT_ID + rest : rest; }
// location.pathname's segments with a leading /p/<id> stripped, if present — the single place that
// strip happens, so tabFromPath()/taskFromPath() never have to know about the prefix twice.
function pathSegments() { const s = location.pathname.split('/').filter(Boolean); return (s[0] === 'p' && s[1]) ? s.slice(2) : s; }

// ---- online dashboard (C1): offline, read-only state ----
// Served by the relay while a project's machine is away, /api/project carries online:false + lastSeen.
// One guard on fetch() short-circuits every mutating /api call to a 503 (instead of touching ~40 call
// sites); the banner says why; the busy state (updateChatBusyUI) disables the run/orchestrate buttons.
// The local hub never sends online:false, so none of this ever triggers locally.
let OFFLINE=false;
const _fetch=window.fetch.bind(window);
window.fetch=(url,opts)=>{
  const method=((opts&&opts.method)||'GET').toUpperCase();
  if(OFFLINE&&method!=='GET'&&String(url).startsWith('/api/')) return Promise.resolve(new Response(JSON.stringify({error:t('offline.readonly')}),{status:503,headers:{'Content-Type':'application/json'}}));
  return _fetch(url,opts);
};
// Served by the online relay? Its project.read always carries `online`; the local hub's never does.
// Online, the Second brain tab shows only the project memory: the personal brain is the machine owner's.
let REMOTE=false;
function setOffline(p){
  REMOTE=typeof p.online==='boolean';
  OFFLINE=p.online===false;
  document.body.classList.toggle('is-offline',OFFLINE);
  const bar=$('#offlineBar'); if(!bar) return;
  bar.hidden=!OFFLINE;
  if(OFFLINE){ const when=p.lastSeen?new Date(p.lastSeen).toLocaleString():'—'; $('#offlineText').textContent=t('offline.banner',{name:p.projectName||'project',when}); }
  updateChatBusyUI();
}

// ---- generalized per-project settings persistence (Sous-projet B) ----
// Every dashboard preference below (theme/boardView/sideHidden/expandedPhases/activeTab/chatOpen) is
// now a real config.json field, saved through the exact same /api/settings op used by design/mode/
// language/agent — see docs' Sous-projet B note. A frequent-write setting (activeTab, chatOpen,
// expandedPhases can change on nearly every click) is debounced so a burst of clicks collapses into
// one write/round-trip; the visible UI/DOM always updates synchronously and instantly regardless —
// only the persistence call is delayed. Reused for the rarer settings too (design/theme/boardView/
// sideHidden) since a 300ms delay on one isolated click is imperceptible and it keeps one code path.
let _saveSettingTimer = null, _saveSettingPending = null;
function saveSetting(patch) {
  _saveSettingPending = Object.assign(_saveSettingPending || {}, patch);
  clearTimeout(_saveSettingTimer);
  _saveSettingTimer = setTimeout(() => {
    const body = _saveSettingPending; _saveSettingPending = null;
    fetch(withProject('/api/settings'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  }, 400);
}
// Reconciles the local, session-scoped preference vars from the server's config the first time a
// project's data loads — after that they're local state, mutated only by user actions (exactly like
// the old localStorage-backed vars were), and saved back out via saveSetting() above. Only ever
// applied once (settingsSynced) so a later reload (SSE-driven, e.g. another viewer editing a task)
// never clobbers a change the user just made locally that hasn't finished its debounce yet.
let settingsSynced = false;
function syncSettingsFromServer() {
  if (settingsSynced || !P || !P.config) return;
  settingsSynced = true;
  const c = P.config;
  if (typeof c.theme === 'string') document.documentElement.setAttribute('data-theme', c.theme);
  if (typeof c.boardView === 'string') boardView = c.boardView;
  if (typeof c.sideHidden === 'boolean') { sideHidden = c.sideHidden; applySideHidden(); }
  if (Array.isArray(c.expandedPhases)) { expandedPhases = new Set(c.expandedPhases); updatePhaseToggleAll(); }
  // activeTab: a URL deep-link (tabFromPath()) always wins over the saved preference — matches the
  // old localStorage priority order exactly (tabFromPath() || saved || 'board').
  if (typeof c.activeTab === 'string' && !tabFromPath()) { activeTab = normalizeTab(c.activeTab); applyActiveTab(); }
  if (typeof c.chatOpen === 'boolean' && c.chatOpen) setChat(true);
  chatApplyPrefs(c); // the widget's size, the Chat | Terminal view (D98a)
  if (Array.isArray(c.kanbanColumns) && c.kanbanColumns.length) kanbanColumns = c.kanbanColumns.filter((k) => STATUS[k]);
  if (c.kanbanPageSize === 10 || c.kanbanPageSize === 20) kanbanPageSize = c.kanbanPageSize;
  if (Number.isFinite(c.drawerWidth)) SpectoDrawer.setWidth(c.drawerWidth, false);
}

// ---- nav tabs enable/disable/reorder (Sous-projet C, Task 1) ----------------------------------
// Unlike the per-viewer preferences above, navTabs is read fresh from P.config on every render() —
// it's shared, structural nav config (closer to P.customDashboards than to a per-viewer convenience
// like boardView), so another viewer/session disabling or reordering a tab must take effect on this
// tab's very next SSE-driven reload, not just after this tab's own next full page load. A local
// optimistic edit (toggleNavTab()/moveNavTab() below) mutates P.config.navTabs directly so it's
// still reflected instantly and survives until the debounced save round-trips.
function currentNavTabs() {
  const c = P && P.config, arr = c && c.navTabs;
  // A config saved before a new native tab existed (e.g. any project's navTabs from before this task
  // added 'notes' — including one with no navTabs field at all, like a project that predates Task 1)
  // is a genuinely common case, not just a malformed one: keep whatever known, non-duplicate entries
  // it already has (preserving the viewer's own enable-state/order) and only append the ids it's
  // missing, each at ITS OWN default (see DEFAULT_OFF_TABS) — never reset the whole array back to
  // defaults just because it's short one id. A truly invalid entry (unknown id, duplicate, wrong
  // shape) is dropped rather than trusted.
  const known = Array.isArray(arr)
    ? arr.filter((v) => v && typeof v === 'object' && typeof v.id === 'string' && typeof v.enabled === 'boolean' && NATIVE_TABS.includes(v.id))
    : [];
  const noDupes = new Set(known.map((v) => v.id)).size === known.length;
  const base = noDupes ? known.slice() : [];
  // A tab added since the list was saved (Costs, for most projects) goes right after the tab that precedes it in the
  // standard order — never past Personalize — and starts at its own default; what the user chose is left alone.
  NATIVE_TABS.forEach((id, i) => {
    if (base.find((v) => v.id === id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const k = base.findIndex((v) => v.id === NATIVE_TABS[j]); if (k >= 0) { at = k + 1; break; } }
    base.splice(at, 0, { id, enabled: navDefaultEnabled(id) });
  });
  return base.map((v) => ({ id: v.id, enabled: v.id === 'personalize' ? true : !!v.enabled }));
}
// Hides/reorders the native <button class="tab"> elements inside #tabs to match currentNavTabs() —
// Console's rail and Orbit's radial menu both read #tabs live (see syncCustomTabs()'s own comment),
// so operating on the shared DOM here covers every design with no per-design code. Custom-dashboard
// tabs (syncCustomTabs()) are never touched: each native button is inserted right before whichever
// tab was already the first "custom:" one (or appended at the end if there isn't one yet), so native
// tabs always land before custom ones regardless of the order these two functions run in.
const LOCAL_ONLY_TABS = ['connections'];
function applyNavTabs() {
  const nav = $('#tabs'); if (!nav) return;
  const list = currentNavTabs();
  const anchor = nav.querySelector('.tab[data-tab^="custom:"]') || null;
  // Put the tabs in order — but never move one that is already in its place: taking a node out and putting it back restarts its
  // hover and any animation on it, and this ran on every refresh (D92).
  const wanted = list.map((entry) => nav.querySelector('.tab[data-tab="' + entry.id + '"]')).filter(Boolean);
  const current = [...nav.querySelectorAll('.tab')].filter((b) => wanted.includes(b));
  const inOrder = wanted.length === current.length && wanted.every((b, i) => b === current[i]) && (!anchor || wanted.every((b) => b.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING));
  list.forEach((entry) => {
    const btn = nav.querySelector('.tab[data-tab="' + entry.id + '"]');
    if (!btn) return;
    const show = entry.enabled && !(REMOTE && LOCAL_ONLY_TABS.includes(entry.id)); // Connections is this computer's: never offered online (D98c)
    if (btn.hidden === show) btn.hidden = !show;
    if (!inOrder) nav.insertBefore(btn, anchor);
  });
  // If the currently active NATIVE tab just became disabled (e.g. the user disabled the tab they're
  // viewing, or another viewer did and this tab just reloaded), navigate to a sensible fallback
  // instead of leaving a hidden/disabled panel showing.
  const activeEntry = list.find((e) => e.id === activeTab);
  if (activeEntry && !activeEntry.enabled) {
    const fallback = list.find((e) => e.id === 'board' && e.enabled) || list.find((e) => e.enabled);
    if (fallback) navigateTab(fallback.id);
  }
}
// Toggles one tab's enabled state (locked no-op for 'personalize' — mirrors the server's own refusal
// so a click there gives immediate, obvious feedback instead of a silently-ignored save) and applies
// it live, then persists the whole array via saveSetting() (the "whole array" contract writeConfig()
// expects, same as toggleKanbanColumn()'s kanbanColumns save).
function toggleNavTab(id) {
  if (id === 'personalize') return;
  const next = currentNavTabs().map((e) => e.id === id ? { id, enabled: !e.enabled } : e);
  if (P && P.config) P.config.navTabs = next;
  applyNavTabs(); renderNavTabsSettings(); saveSetting({ navTabs: next });
}
// Moves one tab up/down in the order (no-op at either boundary — mirrored by disabling the button in
// renderNavTabsSettings()) and applies + persists exactly like toggleNavTab().
function moveNavTab(id, dir) {
  const list = currentNavTabs();
  const i = list.findIndex((e) => e.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  if (P && P.config) P.config.navTabs = list;
  applyNavTabs(); renderNavTabsSettings(); saveSetting({ navTabs: list });
}
// Renders the Personalize → "Navigation tabs" card: one row per native tab, in its own order — a
// checkbox (disabled + explained for 'personalize', which can never be turned off) and up/down
// reorder buttons (disabled at either boundary). Reuses each tab's own nav.* i18n label — no new tab
// names invented here.
function resetNavTabs() {
  if (P && P.config) delete P.config.navTabs;
  applyNavTabs(); renderNavTabsSettings(); saveSetting({ navTabs: null });
}
function renderNavTabsSettings() {
  const box = $('#navTabsList'); if (!box) return;
  const list = currentNavTabs();
  const reset = $('#navTabsReset'); if (reset) reset.hidden = !(P && P.config && Array.isArray(P.config.navTabs));
  box.innerHTML = '';
  list.forEach((entry, idx) => {
    const locked = entry.id === 'personalize';
    const row = el('div', 'nav-tabs-row' + (locked ? ' is-locked' : ''));
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = entry.enabled; cb.disabled = locked;
    cb.setAttribute('aria-label', t('nav.' + (entry.id === 'personalize' ? 'settings' : entry.id)));
    cb.addEventListener('change', () => toggleNavTab(entry.id));
    const label = el('span', 'nav-tabs-label', t('nav.' + (entry.id === 'personalize' ? 'settings' : entry.id)));
    if (locked) label.append(el('span', 'nav-tabs-lock-note', t('settings.navTabs.locked')));
    const move = el('div', 'nav-tabs-move');
    const up = el('button', null, '↑'); up.type = 'button'; up.title = t('settings.navTabs.moveUp'); up.setAttribute('aria-label', t('settings.navTabs.moveUp'));
    up.disabled = idx === 0; up.addEventListener('click', () => moveNavTab(entry.id, -1));
    const down = el('button', null, '↓'); down.type = 'button'; down.title = t('settings.navTabs.moveDown'); down.setAttribute('aria-label', t('settings.navTabs.moveDown'));
    down.disabled = idx === list.length - 1; down.addEventListener('click', () => moveNavTab(entry.id, 1));
    move.append(up, down);
    row.append(cb, label, move);
    box.append(row);
  });
}

// Personalize → "Commands" card. Lists the effective commands (built-ins until the user edits, then
// the persisted config.commands); each row toggles enabled, or opens an inline edit form. Add opens a
// blank form. All mutations write the WHOLE array via saveSetting({commands}) — the contract
// writeConfig() expects — mirroring toggleNavTab()/toggleKanbanColumn(). No native prompt/confirm
// (they block SSE): delete is a direct button (matches renderNavTabsSettings, which gates nothing on
// relay read-only either — there is no `P.config.readonly`/offline gating on this card, by design).
let _cmdEditIndex = null; // index being edited, -1 = adding, null = form closed
function currentCommands() { return SpectoCommands.effectiveCommands((P && P.config) || {}).map((c) => ({ trigger: c.trigger, description: c.description || '', instruction: c.instruction || '', enabled: c.enabled !== false })); }
function saveCommands(list) { if (P && P.config) P.config.commands = list; renderCommandsSettings(); saveSetting({ commands: list }); }
// Any list mutation other than the form's own submit closes an open edit form first — an index
// captured when the form opened can otherwise point past the end of the list, or at a DIFFERENT
// entry, once rows are added/removed/reordered underneath it (see renderCommandsSettings's own
// defensive guard below for the belt-and-suspenders half of this fix).
function toggleCommand(i) { _cmdEditIndex = null; const list = currentCommands(); if (!list[i]) return; list[i].enabled = !list[i].enabled; saveCommands(list); }
function deleteCommand(i) { _cmdEditIndex = null; const list = currentCommands(); list.splice(i, 1); saveCommands(list); }
function restoreCommands() { _cmdEditIndex = null; saveCommands(SpectoCommands.BUILTIN_COMMANDS.map((c) => ({ ...c }))); }
function openCmdForm(i) { _cmdEditIndex = i; renderCommandsSettings(); }
function closeCmdForm() { _cmdEditIndex = null; renderCommandsSettings(); }
function submitCmdForm() {
  const trg = $('#cmdFormTrigger').value.trim().toLowerCase();
  const desc = $('#cmdFormDesc').value.trim();
  const instr = $('#cmdFormInstr').value.trim();
  const errEl = $('#cmdFormErr'); errEl.textContent = '';
  const list = currentCommands();
  const others = list.filter((_, idx) => idx !== _cmdEditIndex).map((c) => c.trigger);
  const v = SpectoCommands.validateTrigger(trg, others);
  if (!v.ok) { errEl.textContent = t('settings.commands.err.' + v.error); return; }
  if (!instr) { errEl.textContent = t('settings.commands.err.emptyInstruction'); return; }
  const entry = { trigger: trg, description: desc, instruction: instr, enabled: _cmdEditIndex >= 0 ? list[_cmdEditIndex].enabled : true };
  if (_cmdEditIndex >= 0) list[_cmdEditIndex] = entry; else list.push(entry);
  _cmdEditIndex = null; saveCommands(list);
}
function renderCommandsSettings() {
  const box = $('#commandsList'); if (!box) return;
  box.innerHTML = '';
  const list = currentCommands();
  list.forEach((c, i) => {
    const row = el('div', 'cmd-row');
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = c.enabled;
    cb.setAttribute('aria-label', c.trigger); cb.addEventListener('change', () => toggleCommand(i));
    const lab = el('span', 'cmd-row-label'); lab.append(el('span', 'cmd-trigger', '/' + c.trigger));
    if (c.description) lab.append(el('span', 'cmd-desc', c.description));
    const acts = el('div', 'cmd-row-acts');
    const edit = el('button', 'btn', t('action.edit')); edit.type = 'button'; edit.addEventListener('click', () => openCmdForm(i));
    const del = el('button', 'btn danger', t('action.delete')); del.type = 'button'; del.addEventListener('click', () => deleteCommand(i));
    acts.append(edit, del); row.append(cb, lab, acts); box.append(row);
  });
  if (_cmdEditIndex !== null) {
    // Defensive: a stale index (from a mutation that somehow didn't already reset it) must never
    // throw here — fall back to a blank form rather than crashing render() mid-tick.
    const editing = (_cmdEditIndex >= 0 && list[_cmdEditIndex]) ? list[_cmdEditIndex] : { trigger: '', description: '', instruction: '' };
    const form = el('div', 'cmd-form');
    const mk = (id, ph, val, tag) => { const f = document.createElement(tag || 'input'); f.id = id; f.placeholder = ph; f.value = val || ''; return f; };
    const tr = mk('cmdFormTrigger', t('settings.commands.ph.trigger'), editing.trigger);
    const de = mk('cmdFormDesc', t('settings.commands.ph.desc'), editing.description);
    const ins = mk('cmdFormInstr', t('settings.commands.ph.instruction'), editing.instruction, 'textarea'); ins.className = 'chat-ta';
    const err = el('div', 'cmd-error'); err.id = 'cmdFormErr';
    const save = el('button', 'btn primary', t('action.save')); save.type = 'button'; save.addEventListener('click', submitCmdForm);
    const cancel = el('button', 'btn', t('action.cancel')); cancel.type = 'button'; cancel.addEventListener('click', closeCmdForm);
    const btns = el('div', 'cmd-form-btns'); btns.append(save, cancel);
    form.append(el('label', null, t('settings.commands.ph.trigger')), tr, el('label', null, t('settings.commands.ph.desc')), de, el('label', null, t('settings.commands.ph.instruction')), ins, err, btns);
    box.append(form);
  }
  const addBtn = $('#cmdAddBtn'), resBtn = $('#cmdRestoreBtn');
  if (addBtn) addBtn.onclick = () => openCmdForm(-1);
  if (resBtn) resBtn.onclick = restoreCommands;
}

const $ = (s,r=document)=>r.querySelector(s);
const $$ = (s,r=document)=>[...r.querySelectorAll(s)];
const el=(t,c,x)=>{const e=document.createElement(t); if(c)e.className=c; if(x!=null)e.textContent=x; return e;};
const allTasks=()=> (P.plans||[]).flatMap(pl=>pl.phases.flatMap(ph=>ph.tasks.map(t=>({...t,file:pl.file}))));
const runtimeTests=(id)=> (P.runtime&&P.runtime.tests&&P.runtime.tests[id])||null;

// ---- re-rendering without blinking (D92) ----------------------------------------------------------------------------
// Every refresh used to throw the whole page away and build it again: the percentage bars counted up from 0, the animated
// workflow links and the pulsing step restarted, the tabs were taken out and put back, scroll positions and hovers were lost —
// on EVERY file change, and an agent working in a terminal changes files all the time. Now a render function still builds its
// markup the same way, but into a hidden twin of its container; patchKids() then touches the live page only where the twin
// differs (an identical subtree is left exactly as it is: animation phase, scroll, focus, text selection). No change, no mutation.
// A node that carries a listener is only reused when it is identical (its handler closes over what it shows); one that differs
// is replaced whole, so no stale handler survives. (patchKids / patchAttrs: dom-patch.js, loaded before this file.)
let renderedOnce=false;
// Runs fn() — which rebuilds the containers named by `selectors` the way it always did — and merges the result into the live page.
function smartRender(selectors,fn){
  const live=selectors.map(sel=>$(sel)).filter(Boolean);
  if(!renderedOnce||!live.length) return fn(); // the first paint is a plain build (and keeps the entry animations)
  const holder=document.createElement('div');
  holder.setAttribute('aria-hidden','true');
  holder.style.cssText='position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;';
  const pairs=live.map(box=>({box,id:box.id,twin:box.cloneNode(false)}));
  pairs.forEach(p=>{ p.twin.style.width=p.box.clientWidth+'px'; holder.append(p.twin); });
  document.body.append(holder);
  pairs.forEach(p=>p.box.removeAttribute('id')); // the render function finds the twin by id
  let failed=false;
  try{ return fn(); }catch(e){ failed=true; throw e; }
  finally{
    pairs.forEach(p=>{ p.box.id=p.id; });
    if(!failed) pairs.forEach(p=>{ p.twin.style.width=p.box.style.width; if(!p.twin.getAttribute('style')) p.twin.removeAttribute('style'); patchAttrs(p.box,p.twin,'id'); patchKids(p.box,p.twin); });
    holder.remove();
  }
}

let lastPayload=null;
async function load(){
  const r = await fetch(withProject('/api/project')); const text = await r.text();
  // A refresh that brings nothing new (a scratch file, a rewrite with the same content, a second event for one change) changes nothing on screen.
  if(renderedOnce && text===lastPayload){ loadMemory('project'); return; }
  try{ P = JSON.parse(text); }catch(_){ return; }
  lastPayload=text;
  syncSettingsFromServer();
  REMOTE=typeof P.online==='boolean'; // known before the first paint: the personal brain is hidden online
  render(); renderedOnce=true; setOffline(P); renderUpdateBar(); notifyOrchestration(); fvNotifyEnd();
  if(typeof repoInvalidate==='function') repoInvalidate(); // files changed: the repository blocks read git again (repo-ui.js, D101)
  if(!REMOTE && !MEMORIES.user.data) loadBrain();
  loadMemory('project'); // .spectoflow/memory.md may be what just changed
  if(openTaskId) openDrawer(openTaskId,true);
  if(openStepId) renderStepDrawer(true);
}
// Coalesce bursts of SSE 'change'/'message' events into one reload so the board doesn't
// re-render (and flash) several times for a single agent action.
let loadTimer=null;
function scheduleLoad(){ clearTimeout(loadTimer); loadTimer=setTimeout(load,180); }
function connect(){
  const es = new EventSource(withProject('/api/events'));
  es.onopen = ()=>{ $('#sync').classList.remove('offline'); updateSyncLabel(); };
  es.onmessage = (ev)=>{
    let m; try{ m=JSON.parse(ev.data); }catch{ return; }
    if(m.type==='command-line'||m.type==='command-end') return cmdOnEvent(m); // the output of a command a card started (cmd-ui.js, D98c)
    if(m.type==='change'||m.type==='message') return scheduleLoad(); // messages live from runtime.messages
    if(m.type==='brain') return loadBrain();                    // ~/.spectoflow/brain.md changed (page, MCP, run line)
    if((m.type==='run-start'||m.type==='run-end') && m.task) return scheduleLoad(); // isolated work: the chat stays free
    if(m.type==='run-line' && m.task) return;
    if(m.type==='run-start'||m.type==='run-end') {
      sseBusy=(m.type==='run-start'); updateChatBusyUI();
      if(m.type==='run-start') chatRunStart(m); else { chatRunEnd(m); notify(t(m.code===0?'notify.done':'notify.failed',{project:P&&P.projectName||'spectoflow'}), ''); }
      lastPayload=null; scheduleLoad(); // the gate's Approve is shown only while the chat agent is idle (agentGate): draw it again even if nothing else changed
      return;
    }
    if(m.type==='run-delta') return chatRunDelta(m);            // the answer as it is typed, the steps the agent takes (D98a): ephemeral, the kept answer arrives with the run's end
    if(m.type==='run-line') return chatRunLine(m);              // raw output is ephemeral (not logged)
  };
  es.onerror = ()=>{ $('#sync').classList.add('offline'); updateSyncLabel(); };
}
// The chat transcript (renderChatLog, bubbles, the live answer, the Terminal view…) lives in chat-ui.js / chat-logic.js (D98a).
let answerDraft='';
// ---- structured questions (D84) ----------------------------------------------------------------------------------
// A question an agent put to the user — through `::spectoflow ask` (options, a recommendation, multi-select, "other") or
// as plain words — waits in runtime.orchestration (a workflow step's) or runtime.ask (the last chat run's), and is drawn as
// one card in both chat surfaces. The draft (what is ticked, what is typed) lives here, not in the DOM: SSE re-renders
// rebuild the surfaces, and the two of them must agree.
let askDraft={ id:'', selected:[], other:'' };
function currentAsk(){
  const rt=P&&P.runtime; if(!rt) return null;
  const o=rt.orchestration;
  if(o&&o.status==='awaiting_answer'){
    const real=o.ask&&o.ask.id;
    return { ask:real?o.ask:{ id:'', question:o.question||'', options:[], multi:false, allowOther:true }, who:t('approval.asks',{step:o.questionStep||''}), step:true, legacy:!real };
  }
  // A question the user's agent put in ITS TERMINAL (`spectoflow ask`, D93): shown here so nothing is asked in one place only.
  const ta=terminalAskNow();
  if(ta) return { ask:ta, who:t(ta.kind==='approval'?'ask.terminalValidate':'ask.terminalAsks',{agent:agentName(ta.agent)}), step:false, legacy:false, terminal:true, live:terminalAskLive(ta) };
  if(rt.ask&&rt.ask.id) return { ask:rt.ask, who:t('ask.agentAsks',{agent:(rt.ask.role&&rt.ask.role!=='agent')?rt.ask.role:(rt.ask.agent||'agent')}), step:false, legacy:false };
  return null;
}
const TERMINAL_ASK_MAX_MS=2*3600*1000, TERMINAL_WAIT_MS=20*1000;
function terminalAskNow(){
  const r=P&&P.runtime&&P.runtime.terminalAsk;
  if(!r||!r.id||!(Date.now()-Date.parse(r.at)<TERMINAL_ASK_MAX_MS)) return null;
  return r;
}
// Somebody is blocked on `spectoflow ask --wait` and polls: this card can be answered here (a browser page on this machine only).
function terminalAskLive(r){ return !REMOTE&&!!r.waitable&&!!r.waitAt&&(Date.now()-Date.parse(r.waitAt)<TERMINAL_WAIT_MS); }
const agentName=id=>{ const k=((P&&P.knownAgents)||[]).find(a=>a.id===id); return k?k.label:(id&&id!=='agent'?id.charAt(0).toUpperCase()+id.slice(1):t('ask.theAgent')); };
// The widget and the Chat tab each hold a card for the same question: a tick or a word in one shows in the other.
function syncAskCards(){
  $$('.ask-card').forEach(card=>{
    card.querySelectorAll('.ask-opt input').forEach(i=>{ const on=askDraft.selected.includes(i.value); if(i.checked!==on) i.checked=on; });
    const o=card.querySelector('.ask-other'); if(o&&o!==document.activeElement&&o.value!==askDraft.other) o.value=askDraft.other;
    const h=card.querySelector('.ask-other-hint'); if(h) h.hidden=!(card.querySelector('.ask-opt input[type=radio]')&&askDraft.other.trim());
  });
}
const askSig=cur=>cur.ask.id+'|'+JSON.stringify(cur.ask.options||[])+'|'+cur.ask.question+'|'+currentLangKey()+(cur.terminal?'|t'+(cur.live?'1':'0'):'');
function currentLangKey(){ return (P&&P.config&&P.config.language)||'en'; }
function askCard(cur){
  const ask=cur.ask, opts=ask.options||[];
  if(askDraft.id!==ask.id){
    const pre=opts.filter(o=>o.recommended).map(o=>o.id);
    askDraft={ id:ask.id, selected:ask.multi?pre:pre.slice(0,1), other:'' };
  }
  const row=el('div','approval ask-card'+(cur.terminal&&!cur.live?' is-terminal':'')); row.dataset.sig=askSig(cur); row.setAttribute('role','group');
  const qid='askq-'+Math.random().toString(36).slice(2,7);
  row.append(el('div','msg-role',cur.who));
  const q=el('div','approval-q',ask.question); q.id=qid; row.setAttribute('aria-labelledby',qid); row.append(q);
  if(cur.terminal&&!cur.live){
    // Asked in the terminal: the options are shown so the person sees what is on offer, but the answer is given where it was asked.
    if(opts.length){
      const list=el('ul','ask-options ask-readonly');
      opts.forEach(o=>{ const li=el('li','ask-opt'+(o.recommended?' is-rec':'')); const body=el('span','ask-opt-body'); const title=el('span','ask-opt-title',o.label);
        if(o.recommended) title.append(el('span','ask-rec',t('ask.recommended')));
        body.append(title); if(o.description) body.append(el('span','ask-opt-desc',o.description)); li.append(body); list.append(li); });
      row.append(list);
    }
    row.append(el('div','approval-note',t('ask.terminalNote')));
    return row;
  }
  if(cur.terminal&&cur.live) row.append(el('div','approval-note',t('ask.terminalWait',{agent:agentName(ask.agent)})));
  const err=el('div','ask-error'); err.hidden=true; err.setAttribute('role','alert');
  let other=null, hint=null;
  if(opts.length){
    row.append(el('div','ask-hint',t(ask.multi?'ask.pickMany':'ask.pickOne')));
    const list=el('div','ask-options'); list.setAttribute('role',ask.multi?'group':'radiogroup'); list.setAttribute('aria-label',t('ask.group'));
    opts.forEach(o=>{
      const lab=el('label','ask-opt'+(o.recommended?' is-rec':''));
      const inp=document.createElement('input'); inp.type=ask.multi?'checkbox':'radio'; inp.name='ask-'+ask.id+'-'+qid; inp.value=o.id; inp.checked=askDraft.selected.includes(o.id);
      inp.addEventListener('change',()=>{
        if(ask.multi) askDraft.selected=inp.checked?[...new Set([...askDraft.selected,o.id])]:askDraft.selected.filter(x=>x!==o.id);
        else askDraft.selected=inp.checked?[o.id]:[];
        err.hidden=true; syncAskCards();
      });
      const body=el('span','ask-opt-body'); const title=el('span','ask-opt-title',o.label);
      if(o.recommended) title.append(el('span','ask-rec',t('ask.recommended')));
      body.append(title); if(o.description) body.append(el('span','ask-opt-desc',o.description));
      lab.append(inp,body); list.append(lab);
    });
    row.append(list);
  }
  const send=async(decide)=>{
    const other_=askDraft.other.trim();
    if(!decide&&!askDraft.selected.length&&!other_){ err.textContent=t('ask.error.pick'); err.hidden=false; return; }
    const body=decide?{ id:ask.id, decide:true }:{ id:ask.id, selected:(!ask.multi&&other_)?[]:askDraft.selected.slice(), other:other_ };
    $$('.ask-card button').forEach(b=>{ b.disabled=true; });
    const ok=await postRunRequest('/api/ask/answer',body);
    if(ok) askDraft={ id:'', selected:[], other:'' };
    scheduleLoad();
  };
  if(ask.allowOther){
    other=el(opts.length?'input':'textarea','ask-other'+(opts.length?'':' approval-answer'));
    if(opts.length){ other.type='text'; other.maxLength=2000; } else { other.rows=2; }
    other.placeholder=t(opts.length?'ask.other':'approval.answerPh'); other.value=askDraft.other;
    other.setAttribute('aria-label',t(opts.length?'ask.other':'approval.answerPh'));
    other.addEventListener('input',()=>{ askDraft.other=other.value; err.hidden=true; syncAskCards(); });
    other.addEventListener('keydown',e=>{ if(e.key==='Enter'&&(!e.shiftKey)&&(opts.length||e.metaKey||e.ctrlKey)){ e.preventDefault(); send(false); } });
    row.append(other);
    if(opts.length){ hint=el('div','ask-hint ask-other-hint',t('ask.otherHint')); hint.hidden=!(!ask.multi&&askDraft.other.trim()); row.append(hint); }
  }
  row.append(err);
  const acts=el('div','c-actions');
  const go=el('button','btn primary',t('action.sendAnswer')); go.type='button'; go.addEventListener('click',()=>send(false));
  acts.append(go);
  if(opts.length||!cur.step){ const dec=el('button','btn',t('ask.decide')); dec.type='button'; dec.title=t('ask.decideTitle'); dec.addEventListener('click',()=>send(true)); acts.append(dec); }
  if(cur.step){ const c=el('button','btn',t('action.cancel')); c.type='button'; c.addEventListener('click',()=>approve('cancel')); acts.append(c); }
  row.append(acts);
  return row;
}
// A run the user's AGENT started (`spectoflow next`, no dashboard process behind it) can stop at a policy gate or a sign-off. Only a
// person approves it: here with a click (a browser page — a script is refused), or in a terminal of their own (D90). Local only.
function agentGateRaw(){
  if(REMOTE) return null;
  const r=P&&P.flow&&P.flow.run;
  if(!r||r.driver!=='agent'||!r.nodes||['cancelled','done'].includes(r.status)) return null;
  const id=Object.keys(r.nodes).find(k=>r.nodes[k].state==='awaiting_approval');
  if(!id) return null;
  const n=r.nodes[id];
  return {run:r.id,step:id,name:wfStepName(id),signoff:n.stage==='signoff',reason:n.reason||''};
}
// The agent asked "do you approve?" itself (`"kind":"approval"` in its question): THAT card is the one to click, so the gate's own Approve /
// Cancel (chat card, top banner, run bar) step aside — one thing to answer, not two (rc.9 test). Another option than "yes" brings the gate back.
// A question asked in a terminal nobody is waiting on cannot be answered here: the gate keeps the button then (D93).
function gateQuestionPending(){
  const cur=currentAsk();
  return !!(cur&&!cur.legacy&&cur.ask&&cur.ask.kind==='approval'&&!(cur.terminal&&!cur.live));
}
// While the dashboard's own chat agent is still working, the gate is the agent's to settle: it is probably about to ask (the card used to show
// for a few seconds, then be replaced by the question). The card appears when its turn ends, if nothing else is asked then (D101).
function agentGate(){
  const g=agentGateRaw(); if(!g) return null;
  if(sseBusy||gateQuestionPending()) return null;
  return g;
}
async function flowApprove(ag,decision){
  const r=await fetch(withProject('/api/flow/approve'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({run:ag.run,step:ag.step,decision})});
  if(!r.ok){ const d=await r.json().catch(()=>({})); showChatError(d.error||t('files.saveError')); scheduleLoad(); return; }
  // The dashboard's own chat agent stopped at this gate: nothing runs now, so tell it to carry on, as the person would have typed it (rc.6 test).
  const j=await r.json().catch(()=>({}));
  if(decision==='approve'&&j.carryOn&&!isChatBusy()) postRunRequest('/api/run',{prompt:'I approved "'+ag.name+'" in the dashboard. Carry on.',display:t('approval.carryOn'),agent:j.carryOn.agent||undefined});
}
// The click reads the gate when it happens: patchKids keeps an identical button (and its closure) across refreshes, so a captured run / step
// would go stale when the next run has a step of the same name (D101).
function flowGateButtons(ag){
  const act=(decision)=>{ const g=agentGateRaw(); if(!g){ scheduleLoad(); return; } flowApprove(g,decision); };
  const a=el('button','btn primary',t('action.approve')); a.type='button'; a.addEventListener('click',()=>act('approve'));
  const c=el('button','btn',t('action.cancel')); c.type='button'; c.addEventListener('click',()=>act('cancel'));
  const acts=el('div','c-actions'); acts.append(a,c); return acts;
}
function flowGateCard(ag,asked){
  const row=el('div','approval flow-gate');
  row.append(el('div','msg-role',t(ag.signoff?'approval.flowSign':'approval.flow',{step:ag.name})));
  // The agent is asking the same thing in its terminal ("I validate the spec and start building?"): its words, with the button that answers it.
  if(asked) row.append(el('div','approval-q',asked.ask.question));
  else if(ag.reason) row.append(el('div','approval-q',ag.reason));
  row.append(el('div','approval-note',t('approval.flowNote')));
  row.append(flowGateButtons(ag));
  return row;
}
function renderApproval(container){
  if(!container) return;
  const o=(P.runtime&&P.runtime.orchestration)||null;
  const ag=(o&&['awaiting_approval','awaiting_answer'].includes(o.status))?null:agentGate();
  const cur0=currentAsk();
  // A step waits at a gate AND the agent asks about it in its terminal: one card, the one with the Approve button (D93).
  const cur=(cur0&&cur0.terminal&&!cur0.live&&ag)?null:cur0;
  let row=container.querySelector('.approval');
  // A question card that has not changed is left exactly as it is: the person may be choosing, or typing.
  if(cur&&!cur.legacy&&row&&row.classList.contains('ask-card')&&row.dataset.sig===askSig(cur)){ if(row!==container.lastElementChild) container.append(row); return; }
  const hadFocus=!!(row&&row.contains(document.activeElement));
  if(row) row.remove();
  if(cur&&!cur.legacy){ row=askCard(cur); }
  else if(ag){ row=flowGateCard(ag,cur0&&cur0.terminal?cur0:null); }
  else if(!o) return;
  else if(o.status==='awaiting_approval'){
    row=el('div','approval');
    row.append(el('div','msg-role','orchestrator · awaiting approval'));
    const a=el('button','btn primary',t('action.approve')); a.addEventListener('click',()=>approve('approve'));
    const c=el('button','btn',t('action.cancel')); c.addEventListener('click',()=>approve('cancel'));
    const acts=el('div','c-actions'); acts.append(a,c); row.append(acts);
  } else if(o.status==='awaiting_answer'){
    // A run saved before questions were structured: the step's agent ended on plain words, answered in plain words.
    row=el('div','approval');
    row.append(el('div','msg-role',t('approval.asks',{step:o.questionStep||''})));
    row.append(el('div','approval-q',o.question||''));
    const ta=el('textarea','approval-answer'); ta.rows=2; ta.placeholder=t('approval.answerPh'); ta.value=answerDraft;
    ta.addEventListener('input',()=>{ answerDraft=ta.value; });
    const send=()=>{ const v=ta.value.trim(); if(!v) return; answerDraft=''; approve('answer',v); };
    ta.addEventListener('keydown',e=>{ if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){ e.preventDefault(); send(); } });
    const a=el('button','btn primary',t('action.sendAnswer')); a.addEventListener('click',send);
    const c=el('button','btn',t('action.cancel')); c.addEventListener('click',()=>approve('cancel'));
    const acts=el('div','c-actions'); acts.append(a,c); row.append(ta,acts);
    if(hadFocus){ ta.focus(); ta.selectionStart=ta.selectionEnd=ta.value.length; }
  } else if(o.runId && ['failed','blocked','interrupted','paused'].includes(o.status)){
    row=el('div','approval');
    row.append(el('div','msg-role',t('approval.stopped.'+o.status)));
    const bad=(o.steps||[]).find(x=>x.reason&&['blocked','failed'].includes(x.status));
    if(bad) row.append(el('div','approval-q',bad.name+' — '+bad.reason));
    const r=el('button','btn primary',t('action.resume')); r.addEventListener('click',resumeRun);
    const acts=el('div','c-actions'); acts.append(r); row.append(acts);
  } else { answerDraft=''; return; }
  container.append(row); scrollChat(container);
}
// A launch refused before any agent ran (no runner, a custom command not allowed yet…) has no run-start/
// run-end to show for it: say so in the chat, without persisting anything.
function showChatError(message){
  chatContainers().forEach(container=>{
    clearIdle(container);
    container.insertBefore(el('div','msg chat-error',message),container.querySelector(':scope > .approval'));
    scrollChat(container);
  });
}
// Native browser notifications when an agent finishes or a step waits for approval — only while this tab
// isn't in front (D77). Permission is asked on the user's own click that starts agent work, never unprompted.
function askNotifyPermission(){ try{ if('Notification' in window && Notification.permission==='default') Notification.requestPermission(); }catch(_){} }
function notify(title,body){
  try{
    if(!document.hidden || !('Notification' in window) || Notification.permission!=='granted') return;
    const n=new Notification(title,{body,tag:'spectoflow-'+(P&&P.projectName||'')});
    n.onclick=()=>{ window.focus(); n.close(); };
  }catch(_){}
}
let notifiedApproval='';
function notifyOrchestration(){
  const o=P&&P.runtime&&P.runtime.orchestration;
  const step=o&&o.steps&&o.steps[o.currentStep];
  const key=(o&&(o.status==='awaiting_approval'||o.status==='awaiting_answer'))?`${o.id}:${o.currentStep}:${o.status}`:'';
  if(key && key!==notifiedApproval){ notify(t(o.status==='awaiting_answer'?'notify.answer':'notify.approval',{project:P.projectName||'spectoflow'}), step?step.name:''); }
  notifiedApproval=key;
  // …a step of a run the user's own agent started, waiting at a gate (the person at the terminal may be looking at this tab, not that one)…
  const ag=agentGate(), agKey=ag?`${ag.run}:${ag.step}`:'';
  if(agKey && agKey!==notifiedAgentGate){ notify(t('notify.approval',{project:P.projectName||'spectoflow'}), ag.name); }
  notifiedAgentGate=agKey;
  // …and a chat run that ended on a question for the user.
  const ask=P&&P.runtime&&P.runtime.ask, askKey=ask&&ask.id?`${ask.runId||''}:${ask.id}`:'';
  if(askKey && askKey!==notifiedAsk){ notify(t('notify.answer',{project:P.projectName||'spectoflow'}), ask.question||''); }
  notifiedAsk=askKey;
  // …and one it asks in its own terminal (the person may be on this tab, not that window).
  const ta=terminalAskNow(), taKey=ta?ta.id+':'+ta.at:'';
  if(taKey && taKey!==notifiedTerminalAsk){ notify(t('notify.answer',{project:P.projectName||'spectoflow'}), ta.question||''); }
  notifiedTerminalAsk=taKey;
}
let notifiedAsk='', notifiedAgentGate='', notifiedTerminalAsk='';
async function postRunRequest(url,body){
  askNotifyPermission();
  const r=await fetch(withProject(url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!r.ok){ const d=await r.json().catch(()=>({})); showChatError(d.error||t('files.saveError')); if(/needs your OK/.test(d.error||'')) scheduleLoad(); }
  return r.ok;
}
// setChat / setChatSize (the widget) are in chat-ui.js: DOM-only, they never persist — the user's own toggles do (toggleChat below).
// doRun/doOrchestrate default to the floating widget's textarea/select; the Chat tab has its own
// #tabRunPrompt/#tabRunAgent (an id can't be shared by two elements) and passes them explicitly —
// one code path, same endpoints, for both surfaces.
// isChatBusy() also guards the Ctrl/Cmd+Enter keyboard shortcuts, which call doRun() directly and
// would otherwise bypass the buttons' own disabled state.
function isChatBusy(){ return sseBusy || (P&&P.runtime&&P.runtime.orchestration&&P.runtime.orchestration.status==='running'); }
// If `raw` is a slash-command invocation of a known enabled command, return the expanded
// { prompt, display }; otherwise null (the raw text is sent unchanged). Uses the live config.
function expandForSend(raw){
  try { return SpectoCommands.expandCommand(raw, SpectoCommands.effectiveCommands((P&&P.config)||{})); }
  catch(_){ return null; }
}
async function doRun(promptEl,agentEl){
  if(isChatBusy()) return;
  promptEl=promptEl||$('#runPrompt'); agentEl=agentEl||$('#runAgent');
  const raw=promptEl.value.trim(); if(!raw) return;
  const agent=agentEl.value;
  const ex=expandForSend(raw);
  const model=mdChipValue(promptEl); // the chip's choice for THIS message ('' = the project's configured model, D97a)
  const body=ex ? {prompt:ex.prompt, display:ex.display, agent} : {prompt:raw, agent};
  if(model) body.model=model;
  if(promptEl.dataset.sending) return; // Enter pressed twice before the first answer came back: one message
  promptEl.dataset.sending='1';
  let ok=false; try{ ok=await postRunRequest('/api/run',body); } finally{ delete promptEl.dataset.sending; }
  if(!ok) return;
  promptEl.value=''; hideCmdMenu(); mdResetChip(promptEl); chatAfterSend(promptEl,raw); // the prompt renders as a bubble from the message log
}
async function doOrchestrate(promptEl){
  if(isChatBusy()) return;
  promptEl=promptEl||$('#runPrompt');
  const raw=promptEl.value.trim(); if(!raw) return;
  const ex=expandForSend(raw);
  if(!(await postRunRequest('/api/orchestrate',{request: ex?ex.prompt:raw}))) return;
  promptEl.value=''; hideCmdMenu(); chatAfterSend(promptEl,raw);
}
// ---- slash-command autocomplete: a single reused #cmdMenu popover, anchored above whichever chat
// textarea is active. Shows while the input is exactly "/word" (no space yet); hides once args begin.
// Keyboard (menu open only): ↑/↓ move, Enter/Tab select, Esc close — plain Enter in a textarea is a
// newline (send is Ctrl/Cmd+Enter), so intercepting it here doesn't change send behavior. ----
let _cmdMenuInput=null, _cmdMenuItems=[], _cmdMenuSel=-1;
function cmdMenuEl(){ return $('#cmdMenu'); }
function hideCmdMenu(){ const m=cmdMenuEl(); if(m){ m.hidden=true; m.innerHTML=''; } _cmdMenuInput=null; _cmdMenuItems=[]; _cmdMenuSel=-1; }
function slashQuery(v){ const m=String(v||'').match(/^\/([a-z0-9_-]*)$/i); return m?m[1]:null; }
function openCmdMenu(inputEl){
  const q=slashQuery(inputEl.value);
  if(q===null){ hideCmdMenu(); return; }
  const cmds=SpectoCommands.matchCommands(q, SpectoCommands.effectiveCommands((P&&P.config)||{}));
  const m=cmdMenuEl(); if(!m) return;
  _cmdMenuInput=inputEl; _cmdMenuItems=cmds; _cmdMenuSel=cmds.length?0:-1;
  m.innerHTML='';
  if(!cmds.length){ m.append(el('div','cmd-empty', t('commands.menuEmpty'))); }
  else cmds.forEach((c,i)=>{
    const it=el('div','cmd-item'+(i===0?' is-sel':'')); it.setAttribute('role','option'); it.dataset.i=String(i);
    it.append(el('span','cmd-trigger','/'+c.trigger));
    if(c.description) it.append(el('span','cmd-desc',c.description));
    it.addEventListener('mousedown',(e)=>{ e.preventDefault(); pickCmd(i); });
    m.append(it);
  });
  m.hidden=false; positionCmdMenu(inputEl);
}
function positionCmdMenu(inputEl){
  const m=cmdMenuEl(); if(!m||m.hidden) return;
  const r=inputEl.getBoundingClientRect();
  m.style.left=Math.round(r.left)+'px';
  m.style.width=Math.round(r.width)+'px';
  // place above the input; if it would clip the top, place below instead
  const h=m.offsetHeight||160;
  const top = r.top-h-6 >= 8 ? r.top-h-6 : r.bottom+6;
  m.style.top=Math.round(top)+'px';
}
function moveCmdSel(d){
  if(!_cmdMenuItems.length) return;
  _cmdMenuSel=(_cmdMenuSel+d+_cmdMenuItems.length)%_cmdMenuItems.length;
  $$('.cmd-item',cmdMenuEl()).forEach((n,i)=>n.classList.toggle('is-sel',i===_cmdMenuSel));
}
function pickCmd(i){
  const c=_cmdMenuItems[i]; const inp=_cmdMenuInput;
  if(!c||!inp) { hideCmdMenu(); return; }
  inp.value='/'+c.trigger+' ';
  hideCmdMenu();
  inp.focus(); inp.selectionStart=inp.selectionEnd=inp.value.length;
}
// Returns true if it handled the key (caller should preventDefault + stop).
function cmdMenuKey(e){
  const m=cmdMenuEl(); if(!m||m.hidden) return false;
  if((e.metaKey||e.ctrlKey)&&e.key==='Enter') return false; // let the send shortcut through untouched
  if(e.key==='ArrowDown'){ if(_cmdMenuItems.length){ moveCmdSel(1); return true; } return false; }
  if(e.key==='ArrowUp'){ if(_cmdMenuItems.length){ moveCmdSel(-1); return true; } return false; }
  if(e.key==='Enter'||e.key==='Tab'){ if(_cmdMenuSel>=0){ pickCmd(_cmdMenuSel); return true; } }
  if(e.key==='Escape'){ hideCmdMenu(); return true; }
  return false;
}
async function approve(decision,note){ await fetch(withProject('/api/orchestrate/approve'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(note===undefined?{decision}:{decision,note})}); }
// A run that failed, was blocked or was interrupted (a restart) picks up where it stopped: done steps are not repeated.
async function resumeRun(){ flash(); await postRunRequest('/api/orchestrate/resume',{}); }
// ---- chat context management: condense the log via the agent, or wipe it (Chat tab only — the
// floating widget stays "quick access", full controls live where there's room to read them) ----
async function summarizeChat(agentEl){
  if(isChatBusy()) return;
  const agent=(agentEl||$('#tabRunAgent'))?.value;
  flash();
  await postRunRequest('/api/chat/summarize',{agent});
}
async function clearChat(){
  flash();
  await fetch(withProject('/api/chat/clear'),{method:'POST'});
}
async function patchTask(id,patch){ flash(); await fetch(withProject('/api/task/'+encodeURIComponent(id)),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)}); }
async function addComment(id,text,action){ flash(); await fetch(withProject('/api/task/'+encodeURIComponent(id)+'/comment'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,action})}); }
async function toggleStep(name){
  flash();
  const r=await fetch(withProject('/api/workflow/toggle'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
  let j=null; try{ j=await r.json(); }catch{ j=null; }
  // Switching a step on may have installed its module (D95a): say it. A refusal (online: modules are installed on the owner's machine) is said too.
  if(!r.ok) showNote((j&&j.error)||'Could not change this step.',true);
  else if(j&&j.enabled){
    // A step switched on after work was done is taken into account by itself (D97d): say when it will run, and offer to start it now (this machine only).
    const parts=(j.installed||[]).map(m=>t('workflow.moduleInstalled',{module:m.label||m.name}));
    const cu=j.catchUp;
    if(cu) parts.push(t('catchup.'+String(cu.mode).replace(/-/g,''),{step:cu.step}));
    else if(!parts.length) parts.push(t('workflow.stepEnabled'));
    const runNow=cu&&cu.mode==='next-turn'&&!REMOTE&&!isChatBusy()
      ? {label:t('catchup.runNow'),run:()=>{ const sel=$('#runAgent'); postRunRequest('/api/run',{prompt:catchUpPrompt(cu),agent:(sel&&sel.value)||(P&&P.config&&P.config.agent)||undefined}); }}
      : null;
    showNote(parts.join(' '),false,runNow);
  }
}
// What the dashboard asks the agent when "Run it now" is clicked: the catch-up starts from `spectoflow next`, no new request.
function catchUpPrompt(cu){ return 'Run "spectoflow next" and follow what it says. '+(cu&&cu.step?cu.step:'A workflow step')+' was switched on after the last run finished, so it starts as a catch-up run for the code as it is now (no new request is needed).'; }
function showNote(text,isError,action){
  let n=document.getElementById('flowNote');
  if(!n){ n=document.createElement('div'); n.id='flowNote'; n.setAttribute('role','status'); document.body.appendChild(n); }
  n.textContent=text; n.className='flow-note'+(isError?' err':''); n.hidden=false;
  if(action){ const b=document.createElement('button'); b.type='button'; b.className='btn btn-xs flow-note-btn'; b.textContent=action.label; b.addEventListener('click',()=>{ n.hidden=true; action.run(); }); n.append(' ',b); }
  clearTimeout(showNote.t); showNote.t=setTimeout(()=>{ n.hidden=true; },action?15000:6000);
}
function flash(){ const s=$('#sync'); s.classList.add('saving'); $('#syncLabel').textContent='writing…'; setTimeout(()=>{ s.classList.remove('saving'); updateSyncLabel(); },800); }

// ---- "agent is running" state — no visible feedback used to exist between clicking Send/
// Orchestrate/Summarize and the result showing up (the only outward sign, on Windows, was a real
// console window popping up behind the agent's own spawn — now suppressed, so this replaces it):
// a small spinner + disabled buttons for as long as an agent run is actually in flight. Driven by
// two signals — SSE run-start/run-end (Send, Summarize, each individual Orchestrate step) and
// runtime.orchestration.status (stays 'running' across the gaps between orchestrate steps, which
// SSE run-start/run-end alone would flicker through). ----
let sseBusy=false;
function updateChatBusyUI(){
  const orchStatus=P&&P.runtime&&P.runtime.orchestration&&P.runtime.orchestration.status;
  const busy=sseBusy||orchStatus==='running'||OFFLINE;
  document.body.classList.toggle('chat-busy',!!busy);
  // #meetingGenBtn/#meetingRunStatus (Sous-projet C, Task 3) ride the exact same busy signal — this
  // is a single local agent process, so a meeting Generate run must disable Send/Orchestrate/
  // Summarize too, and vice versa (only one agent run is ever in flight at once).
  [$('#runBtn'),$('#orchBtn'),$('#widgetSummarizeBtn'),$('#tabRunBtn'),$('#tabOrchBtn'),$('#tabSummarizeBtn'),$('#meetingGenBtn')].forEach(b=>{ if(b) b.disabled=!!busy; });
  const tabStatus=$('#tabChatStatus'); if(tabStatus) tabStatus.hidden=!busy;
  const widgetStatus=$('#widgetChatStatus'); if(widgetStatus) widgetStatus.hidden=!busy;
  const meetingStatus=$('#meetingRunStatus'); if(meetingStatus) meetingStatus.hidden=!busy;
}

function renderWorkflowNow(){ smartRender(['#wfDiagram'],renderWorkflow); }
function render(){
  const c = P.config||{};
  i18nSetLang(c.language||'en'); updateStatusLabels(); // language drives the whole UI, not just agent output
  { const pn=P.projectName || c.projectType || 'project', e=$('#projectName'); if(e.textContent!==pn) e.textContent=pn; }
  const bv=$('#brandVer'); if(bv){ if(P.version){ const v='v'+P.version; if(bv.textContent!==v) bv.textContent=v; bv.hidden=false; } else { bv.hidden=true; } }
  // mode/language are edited live from the bar itself — see the #topMode/#topLang selects synced
  // in renderSettings() below (called on every render tick) and saved via saveSettings().
  // agent select — widget (#runAgent) and Chat tab (#tabRunAgent) each get their own populated
  // <select>, since an id can't be shared by two elements; same option list, same source of truth.
  // Shows every known agent (not just ones already in config.json → runners — a freshly-installed
  // agent works the first time, runner.js falls back to the registry default), disabling any that
  // isn't genuinely installed or can't run headless (e.g. kimi).
  [$('#runAgent'),$('#tabRunAgent')].forEach(sel=>fillAgentSelect(sel,P.knownAgents||[],runnableAgentIds(),c.agent));
  const s=SpectoStats.stats(P);
  const meterFill=$('#globalMeterFill');
  // D96a: the headline is what is BUILT (done + to validate); the validated share is the solid part on top of it.
  if(meterFill) meterFill.style.width=(s.builtPct||0)+'%';
  const meterDone=$('#globalMeterDone');
  if(meterDone) meterDone.style.width=(s.pct||0)+'%';
  const meter=$('#globalMeter');
  if(meter) meter.title=t('kpi.globalTitle',{built:s.builtPct,done:s.pct,n:s.built,total:s.total});
  renderFollow(); // the agent works in a git worktree of its own and its work is what is shown (lib/follow.js)
  renderValidateBar(); // tasks waiting for the user's check (D95b)
  renderLive(); // the "work in progress" bar of a run an agent drives from its own terminal, and the sync indicator
  smartRender(['#overview'],renderOverview);
  smartRender(['#specs','#running','#board'],renderBoard);
  smartRender(['#backlogBody','#backlogPager'],renderBacklog);
  renderWorkflowNow();
  smartRender(['#agents','#skills'],renderTeam);
  renderChatLog($('#chatLog')); renderChatLog($('#chatTabLog')); renderChatChips();
  smartRender(['#journal'],renderSidebar); smartRender(['#requestsList'],renderRequests); smartRender(['#attnList'],renderAttention);
  smartRender(['#infoGrid'],renderInfo); smartRender(['#docsBody'],renderDocs);
  smartRender(['#settingsReadonly','#navTabsList','#commandsList','#czRoot','#setRunnersTrust'],renderSettings);
  renderFiles(); renderNotes(); renderMeeting(); renderBrain(); smartRender(['#costsBody'],renderCosts); applySideHidden(); updateChatBusyUI();
  renderCustomDashboards(); // adds/removes nav tabs + panels before applyActiveTab() below reads them
  applyNavTabs(); // hide/reorder native tabs per config.navTabs (may itself navigate away from a just-disabled active tab)
  applyActiveTab(); // re-apply the current tab so an SSE-driven re-render never resets to Board
  if(typeof helpHydrate==='function') helpHydrate(); // the "?" buttons' accessible names, in this tick's language
  applyI18nStatic(); // re-translate the static markup (nav, headers, placeholders…) for this tick's language
  drawerRelabel(); // the detail panel's own labels follow the language too
  if(window.SpectoRail) SpectoRail.refresh(); // the Console rail's section headings follow the language and the tabs
}

// ---- Requests tab: tasks awaiting review/input (to_validate / to_analyze) ----
function renderRequests(){
  const list=$('#requestsList'); if(!list) return;
  const toAsk=SpectoStats.stats(P).toAsk||[];
  const count=$('#requestsCount'); if(count) count.textContent=toAsk.length;
  list.innerHTML='';
  if(!toAsk.length){ list.append(li('empty',t('requests.empty'))); return; }
  toAsk.forEach(t=>{
    const row=el('li','request-row'); row.tabIndex=0;
    row.append(el('span','request-id',t.id));
    row.append(el('span','request-title',t.title));
    row.append(el('span','chip s-'+t.status,STATUS[t.status]||t.status));
    row.append(el('span','request-file',t.file));
    const open=()=>openDrawer(t.id);
    row.addEventListener('click',open);
    row.addEventListener('keydown',e=>{ if(e.key==='Enter')open(); });
    list.append(row);
  });
}

// ---- right sidebar: "Journal" (read-only runtime.messages feed) ----
// Capped to the 5 most recent entries by default — a long-running project's journal used to render
// its entire history inline and blow up the sidebar. "See more" reveals the rest for this session
// (client-side only; not persisted, so the rail opens compact again next visit).
const JOURNAL_PAGE=5;
let journalExpanded=false;
function renderSidebar(){ renderJournal(); }
function renderJournal(){
  const box=$('#journal'); if(!box) return;
  const msgs=((P.runtime&&P.runtime.messages)||[]).filter(isJournalMessage).slice().reverse(); // reverse-chronological
  $('#journalCount').textContent=msgs.length;
  box.innerHTML='';
  if(!msgs.length){ box.append(el('div','empty',t('journal.empty'))); journalToggleBtn(0,0); return; }
  const shown = journalExpanded ? msgs : msgs.slice(0,JOURNAL_PAGE);
  shown.forEach(m=>{
    const row=el('div','journal-row'+(m.role==='user'?' j-you':' k-'+(m.kind||'message')));
    row.append(el('div','journal-head', m.role + (m.agent&&m.agent!==m.role?(' · '+m.agent):'')));
    row.append(el('div','journal-text', m.text));
    box.append(row);
  });
  journalToggleBtn(msgs.length, shown.length);
}
function journalToggleBtn(total,shownCount){
  const btn=$('#journalMore'); if(!btn) return;
  if(total<=JOURNAL_PAGE){ btn.hidden=true; return; }
  btn.hidden=false;
  btn.textContent = journalExpanded ? t('journal.seeLess') : t('journal.seeMore')+` (${total-shownCount})`;
}
const journalMoreBtn=$('#journalMore');
if(journalMoreBtn) journalMoreBtn.addEventListener('click',()=>{ journalExpanded=!journalExpanded; renderJournal(); });

// ---- SVG helpers ----------------------------------------------------------
// The chart *markup* (donut/ring/bars arcs & rows) is built by the pure,
// unit-tested SpectoCharts module (charts.js); here we just wrap its
// SVG-string output in a DOM node and, for bars, drive the count-up.
function htmlBlock(cls,html){ const d=el('div',cls); d.innerHTML=html; return d; }

function ring(pct,size,opts){ return htmlBlock('ring-wrap', SpectoCharts.ring(pct,Object.assign({size:size||72},opts))); }

// Returns {wrap, center:null} — donut's centre label is now baked into the SVG
// via opts.center/opts.sub (see renderOverview), so there is no DOM centre node.
function donut(segments,size,opts){
  const wrap=htmlBlock('donut-wrap', SpectoCharts.donut(segments,Object.assign({size:size||140},opts)));
  return {wrap,center:null};
}

// Horizontal progress bars from [{label,pct,sub}]; animates any data-count spans.
function bars(rows){
  const items=(rows||[]).map(r=>({label:r.label,value:r.pct,solid:r.solid,sub:r.sub,suffix:r.suffix,color:r.color}));
  const wrap=htmlBlock('bars-block', SpectoCharts.bars(items));
  wrap.querySelectorAll('[data-count]').forEach(countUp);
  return wrap;
}
function countUp(node){
  // The count-up is for the first paint only. On a live refresh it restarted from 0 every time and made the bars flash (D92).
  const target=Number(node.dataset.count)||0; const suffix=node.textContent.replace(/^0*/,'');
  if(renderedOnce){ node.textContent=target+suffix; return; }
  let cur=0; const step=Math.max(1,Math.round(target/20));
  const tick=()=>{ cur=Math.min(target,cur+step); node.textContent=cur+suffix; if(cur<target) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

// helpAdd(node, id): a "?" button (help.js) at the end of a title or label; nothing when no words are written for that id. → the node.
function helpAdd(node,id){ if(id&&typeof helpButton==='function'){ const b=helpButton(id,'is-sm'); if(b) node.append(b); } return node; }
function kpiCard(label,visual,sub,accent,helpId){
  const c=el('div','kpi');
  if(accent){ c.style.borderLeftColor=accent; c.classList.add('has-accent'); }
  c.append(helpAdd(el('div','kpi-label',label),helpId));
  const body=el('div','kpi-body'); body.append(visual); c.append(body);
  if(sub) c.append(el('div','kpi-sub',sub));
  return c;
}
function numBlock(val,color,isText){
  const d=el('div','kpi-num'+(isText?' is-text':''),String(val));
  if(color) d.style.color=color;
  return d;
}
function ocard(title,content,helpId){
  const c=el('div','ocard');
  c.append(helpAdd(el('div','ocard-title',title),helpId));
  c.append(content);
  return c;
}

function renderOverview(){
  const box=$('#overview'); if(!box) return;
  const s=SpectoStats.stats(P);
  box.innerHTML='';

  // KPI row
  const kpis=el('div','kpi-row');
  kpis.append(kpiCard(t('kpi.globalProgress'), ring(s.builtPct,52,{solid:s.pct,stroke2:'var(--s-done)',stroke3:'var(--s-to_validate)'}), t('kpi.builtSub',{built:s.built,total:s.total,done:s.done}), cssv('--s-done'), 'board.progress'));
  // "In progress" is what is being worked on right now: the tasks marked in progress AND the step of the run an agent is on. With no task
  // marked (agents often do not), the running step itself is the number's place — it must never read 0 while an app is being built (D92).
  const fa=s.running&&s.running.flow;
  const stepNow=fa&&(fa.current||fa.next);
  const inProg=s.byStatus.in_progress||0;
  const stepNote=stepNow?t('kpi.stepNow',{step:stepNow.name}):'';
  kpis.append(kpiCard(t('status.in_progress'),
    (!inProg&&stepNow)?numBlock(stepNow.name,'var(--s-in_progress)',true):numBlock(inProg,'var(--s-in_progress)'),
    stepNote?(inProg?t('kpi.tasksLabel')+' · '+stepNote:stepNote):t('kpi.tasksLabel'), cssv('--s-in_progress'), 'board.inprogress'));
  kpis.append(kpiCard(t('status.to_validate'), numBlock(s.byStatus.to_validate||0,'var(--s-to_validate)'), t('kpi.awaitingReview'), cssv('--s-to_validate'), 'board.validate'));
  const r=s.running||{};
  let runVal='—', runSub=t('kpi.noRunsYet');
  if(r.agents>0){ runVal=`${r.agents} ${t('kpi.running').toLowerCase()}`; runSub=t('kpi.agentsActive'); }
  else if(fa){ runVal=fa.waiting?t('live.syncWaiting'):t('kpi.agentAtWork'); runSub=t(fa.driver==='agent'?'kpi.viaTerminal':'kpi.orchestration'); }
  else if(r.orchestration&&r.orchestration.status){ runVal=r.orchestration.status; runSub=t('kpi.orchestration'); }
  else if(r.lastRun){ runVal=r.lastRun.status||'—'; runSub=t('kpi.lastPrefix')+(r.lastRun.tool||'—'); }
  kpis.append(kpiCard(t('kpi.running'), numBlock(runVal, r.agents>0?'var(--signal)':'var(--muted)', true), runSub, cssv('--signal'), 'board.running.kpi'));
  box.append(kpis);

  // Status donut + legend
  const segments=s.statuses.map(k=>({key:k,value:s.byStatus[k]||0,color:cssv('--s-'+k)}));
  const d=donut(segments,140,{center:String(s.total),sub:t('chart.tasksSub')});
  const legend=el('div','legend');
  segments.forEach(seg=>{
    const item=el('div','legend-item');
    const sw=el('span','legend-swatch'); sw.style.background=seg.color;
    item.append(sw, el('span','legend-label',STATUS[seg.key]||seg.key), el('span','legend-count',String(seg.value)));
    legend.append(item);
  });
  const donutRow=el('div','donut-row'); donutRow.append(d.wrap,legend);

  // Scope-vs-delivered area curve — history is a snapshot of {date,total,done}
  // recorded by the server; seed a synthetic prior point when there's only one
  // so the line actually draws instead of a single dot.
  let hist=(P.runtime&&P.runtime.history)||[];
  if(hist.length===1){ hist=[{date:hist[0].date,total:0,done:0},hist[0]]; }
  const area=htmlBlock('area-wrap', hist.length
    ? SpectoCharts.area(
        [{name:t('chart.scope'),color:cssv('--cool'),data:hist.map(h=>h.total)},
         {name:t('chart.delivered'),color:cssv('--signal'),data:hist.map(h=>h.done)}],
        hist.map(h=>(h.date||'').slice(5)))
    : '<div class="empty">'+t('chart.noHistory')+'</div>');
  // enrich the area's hit-rect tooltips with the actual scope/delivered values
  // for that point (charts.js keeps them pure — just the date label)
  area.querySelectorAll('.area-hit').forEach((hit,i)=>{
    const h=hist[i]; if(!h) return;
    hit.dataset.tip = `<b>${h.date||''}</b><br>${t('chart.scope')}: ${h.total||0} · ${t('chart.delivered')}: ${h.done||0}`;
  });
  const topRow=el('div','overview-top');
  topRow.append(ocard(t('chart.statusDistribution'), donutRow, 'board.status'));
  topRow.append(ocard(t('chart.scopeVsDelivered'), area, 'board.scope'));
  box.append(topRow);

  // Workflow-at-a-glance strip (reuses the wf-arrow flow animation) — clicking a step opens the same
  // step drawer as the dedicated Workflow tab (openStepDrawer), so a step can be read and switched on or off
  // right from the Board without switching tabs.
  const strip=el('div','wf-strip');
  const run=P.flow&&P.flow.run;           // a run exists: the strip shows where IT is (done, in progress, upcoming, skipped), not only what is switched on
  const steps=fvStripSteps(run);           // the file's steps, plus the ones added to this run (D96b)
  const rnOf=(st)=>run&&run.nodes&&st.id?run.nodes[st.id]||null:null;
  const MI_ICON={done:'✓',running:'●',awaiting_approval:'!',awaiting_answer:'?',failed:'✕',blocked:'✕',skipped:'–',interrupted:'‖',paused:'‖',cancelled:'–'};
  steps.forEach((st,i)=>{
    const rn=rnOf(st);
    const state=run?(rn?rn.state:'off'):null;
    const node=el('div','wf-mini'+(run?' run-'+state:(st.enabled?'':' off'))+(st.name===wfPopStep||(st.added&&st.id===openStepId)?' is-selected':''));
    node.dataset.name=st.name; node.dataset.id=st.id||'';
    node.tabIndex=0; node.setAttribute('role','button'); node.setAttribute('aria-expanded',String(st.name===wfPopStep));
    node.title=st.name+(rn?' — '+(rn.state==='skipped'?fvWhy(rn):fvStateLabel(rn.state)):'');
    if(run&&MI_ICON[state]) node.append(el('span','mi-ic',MI_ICON[state])); else node.append(el('span','dot'));
    node.append(el('span','nm',st.name));
    if(st.added){ const ad=el('span','mi-tag is-added',t('wf.added')); ad.title=t('wf.addedTip'); node.append(ad); }
    if(run&&state==='running') node.append(el('span','mi-tag',t('wf.inProgress')));
    else if(run&&(state==='awaiting_answer'||state==='awaiting_approval')) node.append(el('span','mi-tag is-wait',t('wf.waitingYou')));
    else if(run&&(state==='failed'||state==='blocked')) node.append(el('span','mi-tag is-bad',t('wf.stopped')));
    const sel=(e)=>{ e.stopPropagation(); if(wfPopStep===st.name) closeWfPop(); else openStepDrawer(st.id); };
    node.addEventListener('click',sel);
    node.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); sel(e); } });
    strip.append(node);
    if(i<steps.length-1){
      const nx=rnOf(steps[i+1]);
      const cls=run?(rn&&['done','skipped'].includes(rn.state)?(nx&&nx.state==='running'?' is-live':' is-done'):' off'):(st.enabled&&steps[i+1].enabled?'':' off');
      strip.append(el('div','wf-arrow'+cls));
    }
  });
  if(!steps.length) strip.append(el('div','empty',t('board.noWorkflow')));
  let glance=strip;
  if(run){
    const act=SpectoStats.flowActivity(run,Date.now());
    glance=el('div','wf-glance'); glance.append(el('div','wf-glance-cap',t(act.active?'wf.glance.run':'wf.glance.last',{done:act.done,total:act.total})),strip);
  }
  box.append(ocard(t('board.workflowGlance'), glance, 'board.glance'));

  // Per-phase progress bars — only phases that actually hold tasks (headings with no checkbox tasks
  // are noise, not phases), and cap the list height with an internal scroll so a big project with
  // dozens of phases can't blow up the overview.
  const phaseRows=s.phases.filter(ph=>ph.total>0).map(ph=>({label:ph.title,pct:ph.builtPct,suffix:'%',solid:ph.pct,color:'var(--s-done)',sub:t('phase.sub',{built:ph.built,total:ph.total,done:ph.done})}));
  if(phaseRows.length){
    const barsEl=bars(phaseRows);
    if(phaseRows.length>8) barsEl.classList.add('scroll-cap');
    box.append(ocard(t('board.phaseProgress',{n:phaseRows.length}), barsEl, 'board.phases'));
  }
}

function taskMatches(t){
  if(filter.status!=='all' && t.status!==filter.status) return false;
  const q=filter.q.trim().toLowerCase();
  if(q && !((t.title+' '+t.id).toLowerCase().includes(q))) return false;
  return true;
}
function updateFilterChips(){
  $$('#statusChips .fchip').forEach(b=> b.classList.toggle('active', b.dataset.status===filter.status));
}

function renderBoard(){
  const tasks = allTasks(); // unfiltered — used only to tell "no plans" apart from "no matches"
  updateFilterChips();

  const specs=$('#specs'); specs.innerHTML=''; $('#specsCount').textContent=(P.specs||[]).length;
  if(!(P.specs||[]).length) specs.append(li('empty',t('board.noneYet')));
  (P.specs||[]).forEach(s=> specs.append(li(null,s)));

  const running = (P.runtime&&P.runtime.agents||[]).filter(a=>a.status==='running');
  const rl=$('#running'); rl.innerHTML=''; $('#runCount').textContent=running.length;
  if(!running.length) rl.append(li('empty',t('board.noAgentRunning')));
  running.forEach(a=>{ const e=li('run-live',''); e.innerHTML=`<b>${a.tool}</b> · ${a.task||'—'}`; rl.append(e); });

  const board=$('#board'); board.innerHTML='';
  updateBoardViewToggle(); updateKanbanPageSizeToggle();
  if(kanbanColsOpen) renderKanbanColsPop(); // keep an open popover's checkbox state fresh across a live reload
  board.classList.toggle('is-kanban', boardView==='kanban');
  if(!tasks.length){ board.append(emptyState()); return; }
  if(boardView==='kanban'){ renderKanban(board, tasks); return; } // columns by status
  let shown=0;
  (P.plans||[]).forEach(pl=> pl.phases.forEach(ph=>{
    const filtered=ph.tasks.filter(taskMatches);
    shown+=filtered.length;
    if(!filtered.length) return; // hide phases with zero matching tasks
    board.append(renderPhase(ph,pl.file,filtered));
  }));
  if(!shown) board.append(noMatchState());
  updatePhaseToggleAll();
}
// Kanban view — one column per status, filtered by the text search (columns already are the
// statuses). Only enabled columns (kanbanColumns) render at all; each column shows up to
// kanbanPageSize tasks (of its own filtered list) with a "Show more" reveal for the rest —
// see kanbanExpanded above for the reset rules.
function renderKanban(board, tasks){
  const q=filter.q.trim().toLowerCase();
  const match=(t)=> !q || (t.title+' '+t.id).toLowerCase().includes(q);
  const cols=el('div','kanban');
  Object.keys(STATUS).filter(st=> kanbanColumns.includes(st)).forEach(st=>{
    const colTasks=tasks.filter(t=> t.status===st && match(t));
    const col=el('div','kanban-col');
    const head=el('div','kanban-col-head');
    const dot=el('span','kanban-dot'); dot.style.background='var(--s-'+st+')';
    head.append(dot, el('span','kanban-col-title',STATUS[st]||st), el('span','kanban-col-count',String(colTasks.length)));
    col.append(head);
    const body=el('div','kanban-col-body');
    if(!colTasks.length) body.append(el('div','kanban-empty','—'));
    const expanded=kanbanExpanded.has(st);
    const visible=expanded?colTasks:colTasks.slice(0,kanbanPageSize);
    visible.forEach(t=> body.append(renderTask(t)));
    col.append(body);
    const remaining=colTasks.length-visible.length;
    if(remaining>0){
      const more=el('button','mini-btn kanban-more',t('board.kanbanShowMore',{n:remaining}));
      more.type='button';
      more.addEventListener('click',()=>{ kanbanExpanded.add(st); renderBoard(); });
      col.append(more);
    }
    cols.append(col);
  });
  board.append(cols);
}
function updateBoardViewToggle(){ $$('#boardViewToggle .vt-btn').forEach(b=> b.classList.toggle('active', b.dataset.view===boardView)); }
function updateKanbanPageSizeToggle(){ $$('#kanbanPageSize .vt-btn').forEach(b=> b.classList.toggle('active', Number(b.dataset.size)===kanbanPageSize)); }
function li(cls,txt){ const e=el('li',cls); e.textContent=txt; return e; }
function emptyState(){ const d=el('div','empty'); d.style.padding='40px'; d.textContent=t('board.noPlans'); return d; }
function noMatchState(){ const d=el('div','empty'); d.style.padding='40px'; d.textContent=t('board.noTasksMatch'); return d; }

// ---- Backlog tab: flat, sortable, filterable table of every task ----------
// Rows are built from P.plans (not allTasks()) so each task carries its phase title.
function backlogRows(){
  const rows=[];
  (P.plans||[]).forEach(pl=> pl.phases.forEach(ph=> ph.tasks.forEach(t=>{
    rows.push({ id:t.id, title:t.title, phase:ph.title, status:t.status, owner:t.owner||'', level:t.level||'standard', comments:(t.comments||[]).length, file:pl.file });
  })));
  return rows;
}
function backlogMatches(r){
  if(backlogFilter.status==='open'){ if(r.status==='done') return false; }       // "open" = every not-done task
  else if(backlogFilter.status!=='all' && r.status!==backlogFilter.status) return false;
  const q=backlogFilter.q.trim().toLowerCase();
  if(q && !((r.id+' '+r.title).toLowerCase().includes(q))) return false;
  return true;
}
function sortBacklogRows(rows){
  const {col,dir}=backlogSort; const mul=dir==='asc'?1:-1;
  return rows.slice().sort((a,b)=>{
    if(col==='comments') return (a.comments-b.comments)*mul;
    let av=a[col], bv=b[col];
    if(col==='status'){ av=STATUS[a.status]||a.status; bv=STATUS[b.status]||b.status; }
    av=String(av==null?'':av).toLowerCase(); bv=String(bv==null?'':bv).toLowerCase();
    if(av<bv) return -1*mul;
    if(av>bv) return 1*mul;
    return 0;
  });
}
function updateBacklogFilterChips(){
  $$('#backlogStatusChips .fchip').forEach(b=> b.classList.toggle('active', b.dataset.status===backlogFilter.status));
}
function updateBacklogSortHeaders(){
  $$('#backlogTable thead th').forEach(th=>{
    const active=th.dataset.col===backlogSort.col;
    th.classList.toggle('is-sorted',active);
    if(active) th.dataset.dir=backlogSort.dir; else th.removeAttribute('data-dir');
  });
}
function renderBacklog(){
  const body=$('#backlogBody'); if(!body) return;
  updateBacklogFilterChips(); updateBacklogSortHeaders();
  const all=backlogRows();
  const cnt=$('#backlogCount'); if(cnt) cnt.textContent=all.length;
  const filtered=sortBacklogRows(all.filter(backlogMatches));
  const pages=Math.max(1,Math.ceil(filtered.length/BACKLOG_PAGE));
  if(backlogPage>pages) backlogPage=pages;
  if(backlogPage<1) backlogPage=1;
  body.innerHTML='';
  if(!all.length){ body.append(backlogEmptyRow(t('board.noPlans'))); return renderBacklogPager(0,1); }
  if(!filtered.length){ body.append(backlogEmptyRow(t('board.noTasksMatch'))); return renderBacklogPager(0,1); }
  const start=(backlogPage-1)*BACKLOG_PAGE;
  filtered.slice(start,start+BACKLOG_PAGE).forEach(r=> body.append(backlogRow(r)));
  renderBacklogPager(filtered.length,pages);
}
function renderBacklogPager(total,pages){
  const pager=$('#backlogPager'); if(!pager) return; pager.innerHTML='';
  if(total<=BACKLOG_PAGE){ if(total) pager.append(el('span','pager-info', t(total>1?'backlog.pagerTasks':'backlog.pagerTask',{n:total}))); return; }
  const prev=el('button','pager-btn',t('backlog.prev')); prev.disabled=backlogPage<=1;
  prev.addEventListener('click',()=>{ backlogPage--; renderBacklog(); });
  const next=el('button','pager-btn',t('backlog.next')); next.disabled=backlogPage>=pages;
  next.addEventListener('click',()=>{ backlogPage++; renderBacklog(); });
  const from=(backlogPage-1)*BACKLOG_PAGE+1, to=Math.min(total,backlogPage*BACKLOG_PAGE);
  pager.append(prev, el('span','pager-info',t('backlog.pagerRange',{from,to,total,page:backlogPage,pages})), next);
}
function backlogEmptyRow(txt){
  const tr=el('tr','backlog-empty-row'); const td=el('td',null,txt); td.colSpan=7; tr.append(td); return tr;
}
function backlogRow(r){
  const tr=el('tr','backlog-row'); tr.tabIndex=0;
  tr.append(el('td','bl-id',r.id));
  tr.append(el('td','bl-title',r.title));
  tr.append(el('td','bl-phase',r.phase));
  const stTd=el('td','bl-status'); stTd.append(el('span','chip s-'+r.status,STATUS[r.status]||r.status)); tr.append(stTd);
  tr.append(el('td','bl-owner', r.owner?('@'+r.owner):'—'));
  tr.append(el('td','bl-level', r.level));
  tr.append(el('td','bl-comments', r.comments?('💬 '+r.comments):''));
  const open=()=>openDrawer(r.id);
  tr.addEventListener('click',open);
  tr.addEventListener('keydown',e=>{ if(e.key==='Enter')open(); });
  return tr;
}

// ---- phase expand state: we track which phases are EXPANDED (default = none), so on a big
// project the board opens compact — just phase headers with progress — and the user opens what
// they need. Persisted per phase title, project-wide (config.json → expandedPhases, debounced —
// see saveSetting()); starts empty and is reconciled from server config once, in
// syncSettingsFromServer(). ----
function saveExpanded(set){ saveSetting({expandedPhases:[...set]}); }
let expandedPhases=new Set();
function allPhaseTitles(){ const set=new Set(); (P.plans||[]).forEach(pl=> pl.phases.forEach(ph=> set.add(ph.title))); return [...set]; }
function updatePhaseToggleAll(){
  const btn=$('#phaseToggleAll'); if(!btn) return;
  const titles=allPhaseTitles();
  const allOpen = titles.length>0 && titles.every(x=> expandedPhases.has(x));
  btn.textContent = allOpen ? t('board.collapseAll') : t('board.expandAll');
  btn.dataset.state = allOpen ? 'open' : 'closed';
}

function renderPhase(ph,file,filteredTasks){
  const isCollapsed=!expandedPhases.has(ph.title);
  const sec=el('section','phase'+(isCollapsed?' is-collapsed':''));
  const head=el('div','phase-head'); head.tabIndex=0; head.setAttribute('role','button'); head.setAttribute('aria-expanded',String(!isCollapsed));
  head.append(el('span','chevron'));
  head.append(el('span','phase-title',ph.title));
  head.append(el('span','phase-src',file));
  const d=ph.tasks.filter(t=>t.status==='done').length, tot=ph.tasks.length;
  const b=d+ph.tasks.filter(t=>t.status==='to_validate').length; // D96a: built = validated + waiting for the person
  const pct=tot?Math.round((d/tot)*100):0, bpct=tot?Math.round((b/tot)*100):0;
  const track=el('div','phase-bar'); const fill=el('div','phase-bar-fill'); fill.style.width=pct+'%'; fill.style.background='var(--s-done)';
  if(bpct>pct){ const wait=el('div','phase-bar-wait'); wait.style.width=bpct+'%'; track.append(wait); }
  track.append(fill);
  head.append(track);
  const pstat=el('span','phase-stat',`${b}/${tot}`); pstat.title=t('phase.sub',{built:b,total:tot,done:d});
  head.append(pstat);
  const toggle=()=>{
    const now=sec.classList.toggle('is-collapsed');
    head.setAttribute('aria-expanded',String(!now));
    if(now) expandedPhases.delete(ph.title); else expandedPhases.add(ph.title);
    saveExpanded(expandedPhases); updatePhaseToggleAll();
  };
  head.addEventListener('click',toggle);
  head.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); toggle(); } });
  sec.append(head);
  const wrap=el('div','tasks');
  filteredTasks.forEach(t=> wrap.append(renderTask(t)));
  sec.append(wrap); return sec;
}
function renderTask(t){
  const c=el('div','task'+(t.status==='in_progress'?' is-in_progress':''));
  c.tabIndex=0;
  const top=el('div','task-top');
  top.append(el('span','task-id',t.id));
  top.append(el('span','lvl',t.level||'standard'));
  top.append(el('span','chip s-'+t.status,STATUS[t.status]||t.status));
  c.append(top);
  c.append(el('div','task-title',t.title));
  if(t.tags&&t.tags.length){
    const tags=el('div','task-tags');
    t.tags.forEach(tg=> tags.append(el('span','tag',tg)));
    c.append(tags);
  }
  const foot=el('div','task-foot');
  const iso=isoState(t.id);
  if(iso) foot.append(el('span','iso-chip is-'+iso.status,'⎇ '+window.t('iso.chip.'+iso.status))); // `t` is the task here
  if(t.owner) foot.append(el('span','owner','@'+t.owner));
  if(t.comments&&t.comments.length) foot.append(el('span','cmt-count','💬 '+t.comments.length));
  const tr=runtimeTests(t.id);
  if(tr) foot.append(el('span','tflag '+(tr.failed?'fail':'pass'), tr.failed?`${tr.failed} failing`:`${tr.passed||0} passing`));
  c.append(foot);
  const open=()=>openDrawer(t.id);
  c.addEventListener('click',open);
  c.addEventListener('keydown',e=>{ if(e.key==='Enter')open(); });
  return c;
}

// Plain-language explanation of what each workflow step does, resolved from the step name — so the
// detail zone teaches the user what the pipeline is, not just that a step exists.
function wfDesc(s){
  const n=String(s.name||'').toLowerCase();
  if(/brainstorm|idea|intake/.test(n)) return t('wf.desc.brainstorm');
  if(/analy/.test(n)) return t('wf.desc.analysis');
  if(/spec/.test(n)) return t('wf.desc.spec');
  if(/plan/.test(n)) return t('wf.desc.plan');
  if(/develop|implement|\bcode\b/.test(n)) return t('wf.desc.develop');
  if(/integration/.test(n)) return t('wf.desc.integration');
  if(/end.?to.?end|e2e/.test(n)) return t('wf.desc.e2e');
  if(/unit/.test(n)||/\btest/.test(n)) return t('wf.desc.unit');
  if(/secur/.test(n)) return t('wf.desc.security');
  if(/review/.test(n)) return t('wf.desc.review');
  if(/deploy|deliver|ship|release|publish/.test(n)) return t('wf.desc.deploy');
  return t('wf.desc.fallback');
}
let wfPopStep=null; // name of the step whose click-popover is open (null = closed)

// Workflow — the graph, read-only: the steps in dependency order, one column per level (steps in a column do not
// depend on each other), each with what it carries — a condition, "required", a gate, a check, a loop back — and,
// once a run exists, where it stands (hover a skipped step for why). Clicking a step opens a floating popover with
// what it does, who does it, its graph details and the enable/disable button. On narrow screens the pipeline
// reflows into a centered wrap (no horizontal scroll).
function wfRunNode(s){ if(!wfShowRun()) return null; const r=P.flow&&P.flow.run; return r&&r.nodes&&s.id?r.nodes[s.id]||null:null; } // the workflow-file view carries no run state: it says what is SET UP, the run view says what HAPPENED
function wfBadge(cls,text,title){ const b=el('span','wf-badge '+cls,text); if(title) b.title=title; return b; }
function wfStepName(id){ const x=(P.workflow||[]).find(w=>w.id===id); return x?x.name:id; }
function wfGate(s){ return s.gate||(s.policy?'policy':null); }
function wfBadges(s){
  const box=el('div','wf-badges');
  if(s.when) box.append(wfBadge('b-when',t('wf.badge.when'),s.when));
  if(s.required) box.append(wfBadge('b-req',t('wf.badge.required')));
  if(wfGate(s)) box.append(wfBadge('b-gate',t('wf.badge.gate.'+wfGate(s))));
  if(s.check) box.append(wfBadge('b-check',t('wf.badge.check',{kind:s.check})));
  if(s.onReject) box.append(wfBadge('b-loop',t('wf.badge.loop',{step:wfStepName(s.onReject),max:s.max||3})));
  return box;
}
function wfShort(s,n){ s=String(s||''); return s.length>n?s.slice(0,n-1)+'…':s; }
// The run on the graph, live (every SSE tick re-reads project.read): its state, how far it got, what it has cost so far,
// and — when a step has put a question — a way to the question card.
function wfRunBar(run){
  const nodes=run.nodes||{}; const ids=Object.keys(nodes).filter(id=>nodes[id].state!=='skipped');
  const done=ids.filter(id=>nodes[id].state==='done').length;
  const bar=el('div','wf-runbar st-'+run.status);
  const head=el('div','wf-runhead');
  head.append(el('span','wf-runstate st-'+run.status,t('wf.state.'+run.status)));
  helpAdd(head,'workflow.run');
  head.append(el('span','wf-runreq',wfShort(run.request||'',90)));
  head.append(el('span','wf-runprog',t('wf.run.progress',{done,total:ids.length})));
  { const cur=ids.find(id=>nodes[id].state==='running'); const w=fvWho((cur&&nodes[cur].by)||run.by,cur,'who wf-who'); if(w) head.append(w); }
  let cost=0, any=false; ids.forEach(id=>{ const u=nodes[id].usage; if(u&&u.costRuns){ cost+=u.costUsd||0; any=true; } });
  if(any) head.append(el('span','wf-runcost',t('wf.run.cost',{cost:fmtCost(cost)})));
  const waiting=ids.find(id=>nodes[id].state==='awaiting_answer');
  // a step waits for an answer, or for the sign-off the agent itself asked the person (its question in the chat replaces the gate's buttons, D101)
  if(waiting||(ids.some(id=>nodes[id].state==='awaiting_approval')&&gateQuestionPending())){
    const b=el('button','btn wf-runanswer',t('wf.run.answer')); b.type='button';
    b.addEventListener('click',fvGoToQuestion);
    head.append(b);
  }
  const ag=agentGate();
  if(ag&&ag.run===run.id){ const g=flowGateButtons(ag); g.classList.add('wf-rungate'); g.title=t(ag.signoff?'approval.flowSign':'approval.flow',{step:ag.name}); head.append(g); }
  bar.append(head);
  const track=el('div','wf-runtrack'); track.setAttribute('role','progressbar'); track.setAttribute('aria-valuemin','0'); track.setAttribute('aria-valuemax',String(ids.length)); track.setAttribute('aria-valuenow',String(done));
  const fill=el('div','wf-runfill'); fill.style.width=(ids.length?Math.round(done/ids.length*100):0)+'%'; track.append(fill); bar.append(track);
  return bar;
}
function renderWorkflow(){
  const box=$('#wfDiagram'); box.innerHTML='';
  const steps=P.workflow||[];
  if(!steps.length){ box.append(el('div','empty',t('board.noWorkflow'))); closeWfPop(); return; }
  const flow=P.flow||{};
  box.append(fvViewHeader(flow.run)); // says which of the two is on screen: the run's plan or the workflow file
  const enabledCount=steps.filter(s=>s.enabled).length;
  const legend=el('div','wf-legend');
  legend.append(el('span','wf-legend-dot'));
  legend.append(helpAdd(el('span','wf-legend-txt',t('workflow.stepsEnabled',{enabled:enabledCount,total:steps.length})),'workflow.steps'));
  if(flow.errors&&flow.errors.length){
    const bad=el('div','wf-problems'); bad.append(el('b',null,t('wf.problems')));
    flow.errors.forEach(e=>bad.append(el('div',null,`line ${e.line}${e.step?` (${e.step})`:''}: ${e.message}`)));
    box.append(bad);
  }
  const run=flow.run;
  if(run&&wfShowRun()){ box.append(wfRunBar(run)); box.append(fvRunPlan(run)); return; } // the run's plan: what really happened, step by step
  box.append(legend);
  if(!run) box.append(el('div','wf-runline',t('wf.noRun')));
  const pipe=el('div','wf-pipeline');
  const lay=flow.layout||{};
  const cols=new Map();
  steps.forEach((s,i)=>{ const l=Number.isInteger(lay[s.id])?lay[s.id]:i; if(!cols.has(l)) cols.set(l,[]); cols.get(l).push([s,i]); });
  const keys=[...cols.keys()].sort((a,b)=>a-b);
  keys.forEach((k,ci)=>{
    const col=el('div','wf-col');
    for(const [s,i] of cols.get(k)){
      const rn=wfRunNode(s);
      const step=el('div','wf-step2'+(s.enabled?' on':' off')+(rn?' run-'+rn.state:'')+(s.name===wfPopStep?' is-selected':'')); step.style.setProperty('--i',i); step.dataset.idx=i; step.dataset.id=s.id;
      step.tabIndex=0; step.setAttribute('role','button'); step.setAttribute('aria-expanded',String(s.name===wfPopStep));
      step.title=rn&&rn.state==='skipped'&&rn.reason?`${s.name} — ${rn.reason}`:s.name;
      const circle=el('div','wf-circle');
      circle.innerHTML=(typeof ICON!=='undefined'&&ICON.wf)?ICON.wf(s.name):'';
      if(rn&&rn.state==='awaiting_answer'){ const qm=el('span','wf-qmark','?'); qm.setAttribute('aria-hidden','true'); circle.append(qm); }
      step.append(circle);
      const cap=el('div','wf-caption'); cap.append(document.createTextNode(s.name));
      if(s.optional) cap.append(el('span','wf-opt2',t('workflow.optional')));
      step.append(cap);
      if(rn&&(rn.state!=='pending'||rn.loops)){
        const st=el('span','wf-state st-'+rn.state,t('wf.state.'+rn.state)+(rn.loops?` ↺ ${rn.loops}/${rn.max||3}`:''));
        if(rn.reason) st.title=rn.reason;
        step.append(st);
        // A skipped step says why on the graph itself (a hover does not exist on a phone); what a step cost, once it ran.
        if(rn.state==='skipped'&&rn.reason){ const why=el('span','wf-why',wfShort(String(rn.reason).replace(/^condition not met:\s*/i,''),64)); why.title=rn.reason; step.append(why); }
        if(rn.usage&&rn.usage.runs) step.append(el('span','wf-cost',usageLine(rn.usage)));
      }
      step.append(wfBadges(s));
      const sel=(e)=>{ if(e) e.stopPropagation(); if(wfPopStep===s.name) closeWfPop(); else openStepDrawer(s.id); };
      step.addEventListener('click',sel);
      step.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); sel(e); } });
      col.append(step);
    }
    pipe.append(col);
    if(ci<keys.length-1){
      const on=cols.get(k).some(([x])=>x.enabled)&&cols.get(keys[ci+1]).some(([x])=>x.enabled);
      const left=cols.get(k).map(([x])=>wfRunNode(x)).filter(Boolean), right=cols.get(keys[ci+1]).map(([x])=>wfRunNode(x)).filter(Boolean);
      const reached=left.length&&left.every(n=>['done','skipped'].includes(n.state));
      const live=right.some(n=>['running','awaiting_answer','awaiting_approval'].includes(n.state));
      pipe.append(el('div','wf-link'+(on?' on':'')+(reached?' is-done':'')+(live?' is-live':'')));
    }
  });
  box.append(pipe);
  if(keys.length<steps.length) box.append(el('div','wf-note',t('wf.columns')));
}
// ---- Workflow → Analyze the project (D75): what the file analysis would switch on or off now. Nothing is
// written until the user applies the ticked changes. Lives outside #wfDiagram so SSE re-renders keep it open.
let wfSuggestion=null, wfSuggestPicked=null, wfSuggestNote='';
async function analyzeWorkflow(){
  const box=$('#wfSuggest'); if(!box) return;
  box.hidden=false; box.innerHTML=''; box.append(el('div','empty',t('drawer.loading')));
  try{
    const r=await fetch(withProject('/api/workflow/suggest'));
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    wfSuggestion=d; wfSuggestPicked=new Set(d.changes.map(c=>c.name)); wfSuggestNote='';
  }catch(err){ wfSuggestion=null; wfSuggestNote=t('workflow.analyzeError'); }
  renderWfSuggest();
}
function closeWfSuggest(){ wfSuggestion=null; wfSuggestNote=''; const box=$('#wfSuggest'); if(box){ box.hidden=true; box.innerHTML=''; } }
function renderWfSuggest(){
  const box=$('#wfSuggest'); if(!box) return;
  box.innerHTML='';
  if(!wfSuggestion){ if(wfSuggestNote){ box.hidden=false; box.append(el('div','wf-suggest-note',wfSuggestNote)); } return; }
  const d=wfSuggestion; box.hidden=false;
  const head=el('div','wf-suggest-head');
  head.append(el('span','wf-suggest-detected',t('workflow.detected',{type:t('workflow.type.'+d.projectType),phase:t('workflow.phase.'+d.phase)})));
  const x=el('button','wf-suggest-close','×'); x.type='button'; x.title=t('workflow.dismiss'); x.setAttribute('aria-label',t('workflow.dismiss')); x.addEventListener('click',closeWfSuggest);
  head.append(x); box.append(head);
  if(wfSuggestNote) box.append(el('div','wf-suggest-note',wfSuggestNote));
  if(!d.changes.length){ box.append(el('div','wf-suggest-ok',t('workflow.matches'))); return; }
  const list=el('div','wf-suggest-list');
  d.changes.forEach(c=>{
    const row=el('label','wf-suggest-row');
    const cb=el('input'); cb.type='checkbox'; cb.checked=wfSuggestPicked.has(c.name);
    cb.addEventListener('change',()=>{ if(cb.checked) wfSuggestPicked.add(c.name); else wfSuggestPicked.delete(c.name); applyBtn.disabled=!wfSuggestPicked.size; });
    const change=el('span','wf-suggest-change '+(c.to?'is-on':'is-off'),`${c.from?t('workflow.on'):t('workflow.off')} → ${c.to?t('workflow.on'):t('workflow.off')}`);
    row.append(cb, el('span','wf-suggest-name',c.name), change, el('span','wf-suggest-reason',t('workflow.reason.'+c.reason)));
    list.append(row);
  });
  box.append(list);
  const acts=el('div','wf-suggest-actions');
  const applyBtn=el('button','btn primary',t('workflow.apply')); applyBtn.type='button'; applyBtn.disabled=!wfSuggestPicked.size;
  applyBtn.addEventListener('click',async()=>{
    applyBtn.disabled=true; flash();
    try{
      const r=await fetch(withProject('/api/workflow/apply'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({names:[...wfSuggestPicked]})});
      const res=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(res.error||'error');
      wfSuggestion=null; wfSuggestNote=t('workflow.applied',{n:(res.changed||[]).length});
    }catch(err){ wfSuggestNote=t('workflow.analyzeError'); }
    renderWfSuggest(); scheduleLoad();
  });
  const cancel=el('button','btn',t('workflow.dismiss')); cancel.type='button'; cancel.addEventListener('click',closeWfSuggest);
  acts.append(applyBtn,cancel); box.append(acts);
}
// Personalize → a custom agent command set by config.json, not yet allowed on this machine (D76).
function renderUntrustedRunners(){
  const box=$('#setRunnersTrust'); if(!box) return;
  const list=(!REMOTE && P && P.untrustedRunners) || [];
  box.innerHTML=''; box.hidden=!list.length;
  if(!list.length) return;
  box.append(el('div','runner-trust-title',t('runners.title')), el('div','runner-trust-hint',t('runners.hint')));
  list.forEach(r=>{
    const row=el('div','runner-trust-row');
    row.append(el('span','runner-trust-agent',r.agent), el('code','runner-trust-cmd',r.command));
    const b=el('button','btn',t('runners.allow')); b.type='button';
    b.addEventListener('click',async()=>{ b.disabled=true; flash(); await fetch(withProject('/api/runners/trust'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:r.agent})}); scheduleLoad(); });
    row.append(b); box.append(row);
  });
}
// The project's framework files are older than the installed spectoflow (D77). Local only.
const semverLess=(a,b)=>{
  // major.minor.patch[-prerelease]: 1.0.0-rc.1 is older than 1.0.0 and newer than 0.44.0
  const p=v=>{ const m=String(v||'').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/); return m?[+m[1],+m[2],+m[3],m[4]||null]:[0,0,0,null]; };
  const x=p(a), y=p(b);
  for(let i=0;i<3;i++){ if(x[i]!==y[i]) return x[i]<y[i]; }
  if(x[3]===y[3]||x[3]===null) return false;
  if(y[3]===null) return true;
  return x[3].localeCompare(y[3],undefined,{numeric:true})<0;
};
let updateNote='';
function renderUpdateBar(){
  const bar=$('#updateBar'); if(!bar) return;
  const stale=!REMOTE && P && P.version && P.kitVersion && semverLess(P.version,P.kitVersion);
  bar.hidden=!stale && !updateNote;
  $('#updateText').textContent=updateNote || (stale ? t('update.banner',{from:'v'+P.version,to:'v'+P.kitVersion}) : '');
  $('#updateBtn').hidden=!stale;
}
async function updateProject(){
  const b=$('#updateBtn'); b.disabled=true; flash();
  try{
    const r=await fetch(withProject('/api/project/update'),{method:'POST'});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    updateNote=t('update.done',{n:d.refreshed})+(d.review&&d.review.length?' '+t('update.review',{n:d.review.length}):'');
  }catch(e){ updateNote=t('update.error'); }
  b.disabled=false; scheduleLoad();
  setTimeout(()=>{ updateNote=''; renderUpdateBar(); },8000);
}
// The step popover is gone (D92): a step opens in the side drawer (flow-view.js — openStepDrawer / renderStepDrawer).
// What is left here is the "close it" hook the tab switch and the empty states use.
function openWfPop(name){ const st=(P.workflow||[]).find(x=>x.name===name); if(st) openStepDrawer(st.id); }
function closeWfPop(){ if(openStepId){ closeStepDrawer(); SpectoDrawer.close(); } }

// ---- Attention tab: agent/user-raised points; validate → real task ----------
function attnItems(){ return (P.runtime&&P.runtime.attention)||[]; }
function renderAttention(){
  const list=$('#attnList'); if(!list) return;
  const items=attnItems();
  const openN=items.filter(i=>i.status!=='resolved').length;
  const badge=$('#attnBadge'); if(badge){ if(badge.textContent!==String(openN)) badge.textContent=openN; badge.hidden=openN===0; }
  const count=$('#attnCount'); if(count) count.textContent=items.length;
  $$('.attn-filters .fchip').forEach(b=> b.classList.toggle('active', b.dataset.attn===attnFilter));
  const shown=items.filter(i=> attnFilter==='all' ? true : attnFilter==='resolved' ? i.status==='resolved' : i.status!=='resolved');
  list.innerHTML='';
  if(!shown.length){ list.append(el('div','empty', attnFilter==='resolved'?t('attn.emptyResolved'):t('attn.emptyOpen'))); return; }
  shown.forEach(it=> list.append(attnRow(it)));
}
function attnRow(it){
  const row=el('div','attn-row'+(it.status==='resolved'?' is-resolved':'')+(it.source==='agent'?' from-agent':''));
  const head=el('div','attn-head');
  head.append(el('span','attn-src '+(it.source==='agent'?'is-agent':'is-user'), it.source==='agent'?('⚑ '+(it.by||t('attn.agentFallback'))):('✎ '+t('attn.you'))));
  if(it.at) head.append(el('span','attn-time',(String(it.at).replace('T',' ')).slice(0,16)));
  if(it.status==='resolved') head.append(el('span','chip s-done', it.promotedTo?('→ '+it.promotedTo):t('attn.resolvedChip')));
  row.append(head);
  const txt=el('div','attn-text', it.text); row.append(txt);
  const acts=el('div','attn-actions');
  if(it.status!=='resolved'){
    const val=el('button','btn primary',t('action.validateToTask')); val.addEventListener('click',()=>promoteAttn(it.id));
    const res=el('button','btn',t('action.resolve')); res.addEventListener('click',()=>patchAttn(it.id,{status:'resolved'}));
    const edit=el('button','btn',t('action.edit')); edit.addEventListener('click',()=>editAttn(it,txt));
    acts.append(val,res,edit);
  }else{
    const re=el('button','btn',t('action.reopen')); re.addEventListener('click',()=>patchAttn(it.id,{status:'open'})); acts.append(re);
  }
  const del=el('button','btn danger',t('action.delete')); del.addEventListener('click',()=>deleteAttn(it.id));
  acts.append(del); row.append(acts);
  return row;
}
function editAttn(it,txtNode){
  const ta=el('textarea','attn-edit'); ta.value=it.text; txtNode.replaceWith(ta); ta.focus();
  let done=false;
  const save=()=>{ if(done) return; done=true; const v=ta.value.trim(); if(v&&v!==it.text) patchAttn(it.id,{text:v}); else renderAttention(); };
  ta.addEventListener('blur',save);
  ta.addEventListener('keydown',e=>{ if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){ e.preventDefault(); save(); } if(e.key==='Escape'){ done=true; renderAttention(); } });
}
async function addAttn(text){ flash(); await fetch(withProject('/api/attention'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text})}); }

// ---- Backlog "+ Add task" — a manual checkbox task, no agent involved ----
function openBacklogAddForm(){
  const form=$('#backlogAddForm'); if(!form) return;
  const list=$('#blPhaseList');
  if(list){ list.innerHTML=''; allPhaseTitles().forEach(ti=> list.append(new Option(ti))); }
  const err=$('#blAddError'); if(err) err.hidden=true;
  form.hidden=false; form.classList.add('is-open');
  $('#blAddTitle').focus();
}
function closeBacklogAddForm(){
  const form=$('#backlogAddForm'); if(!form) return;
  form.hidden=true; form.classList.remove('is-open');
  ['blAddTitle','blAddPhase','blAddOwner'].forEach(id=>{ const f=$('#'+id); if(f) f.value=''; });
  const lvl=$('#blAddLevel'); if(lvl) lvl.value='standard';
}
async function submitBacklogAdd(){
  const err=$('#blAddError');
  const title=($('#blAddTitle').value||'').trim();
  if(!title){ if(err){ err.textContent=t('backlog.addTitleRequired'); err.hidden=false; } $('#blAddTitle').focus(); return; }
  const phase=($('#blAddPhase').value||'').trim();
  const owner=($('#blAddOwner').value||'').trim();
  const level=$('#blAddLevel').value;
  flash();
  const r=await fetch(withProject('/api/task'),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({title, phase:phase||undefined, owner:owner||undefined, level})});
  if(!r.ok){
    const j=await r.json().catch(()=>({}));
    if(err){ err.textContent=j.error||t('backlog.addFailed'); err.hidden=false; }
    return;
  }
  closeBacklogAddForm();
}
async function patchAttn(id,patch){ flash(); await fetch(withProject('/api/attention/'+encodeURIComponent(id)),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)}); }
async function deleteAttn(id){ flash(); await fetch(withProject('/api/attention/'+encodeURIComponent(id)),{method:'DELETE'}); }
async function promoteAttn(id){ flash(); await fetch(withProject('/api/attention/'+encodeURIComponent(id)+'/promote'),{method:'POST'}); }

// ---- Settings tab + topbar quick-switch: change autonomy mode + output language (writes config.json) ----
// Mode/language can be changed from two places — the Settings tab (#setMode/#setLang) and the
// always-visible topbar selects (#topMode/#topLang, in .brand-sub, present in every design). Both
// pairs are kept in sync: renderSettings() (every render tick) writes the current config into all
// four; a change on any one immediately mirrors into its sibling before saving, so saveSettings()
// never reads a stale value from the pair the user didn't touch.
function fillLangSelect(sel,lang){
  if(!sel) return;
  if(![...sel.options].some(o=>o.value===lang)){ const o=document.createElement('option'); o.value=lang; o.textContent=lang; sel.append(o); }
  sel.value=lang;
}
function setLangSelect(lang){ fillLangSelect($('#setLang'),lang); fillLangSelect($('#topLang'),lang); }
function setModeSelects(mode){ [$('#setMode'),$('#topMode')].forEach(s=>{ if(s) s.value=mode; }); }

// ---- active agent: always visible (topbar #topAgent) + editable (Settings #setAgent). Never lets
// the user activate an agent that isn't actually installed — options for a not-installed known agent
// are present but disabled, and P.installedAgents itself comes from the server testing each agent's
// real CLI (bin on PATH, or the project's own config dir), not a guess.
// ids that can actually be SPAWNED right now: installed AND headless-capable (a known agent like
// kimi can be "installed" and even the active agent, but nothing can run it non-interactively).
function runnableAgentIds(){
  const installed=P.installedAgents||[];
  return (P.knownAgents||[]).filter(a=>a.headless&&installed.includes(a.id)).map(a=>a.id);
}
function fillAgentSelect(sel,known,installed,active){
  if(!sel) return;
  const empty=!installed.length;
  sel.classList.toggle('is-empty',empty);
  sel.disabled=empty;
  if(empty){ sel.innerHTML=''; const o=document.createElement('option'); o.value=''; o.textContent=t('topbar.agent.none'); sel.append(o); return; }
  const sig=known.map(a=>a.id+':'+(installed.includes(a.id)?1:0)).join(',');
  if(sel.dataset.sig!==sig){
    sel.innerHTML='';
    known.forEach(a=>{
      const o=document.createElement('option'); o.value=a.id; o.textContent=a.label;
      if(!installed.includes(a.id)) o.disabled=true;
      sel.append(o);
    });
    sel.dataset.sig=sig;
  }
  if(active) sel.value=active;
}
function setAgentSelects(){
  const c=(P&&P.config)||{};
  const known=P.knownAgents||[], installed=P.installedAgents||[];
  fillAgentSelect($('#topAgent'),known,installed,c.agent);
  fillAgentSelect($('#setAgent'),known,installed,c.agent);
  const hint=$('#setAgentHint'); if(hint){ const empty=!installed.length; hint.hidden=!empty; hint.classList.toggle('is-empty',empty); if(empty) hint.textContent=t('topbar.agent.none'); }
}
function showAgentError(msg){
  const hint=$('#setAgentHint'); if(!hint) return;
  hint.hidden=false; hint.classList.add('is-empty'); hint.textContent=msg;
  setTimeout(()=>{ if(P&&P.installedAgents&&P.installedAgents.length) hint.hidden=true; },4000);
}
async function saveAgent(id){
  if(!id) return;
  flash();
  const r=await fetch(withProject('/api/settings'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:id})});
  if(!r.ok){ const body=await r.json().catch(()=>({})); showAgentError(body.error||t('topbar.agent.none')); setAgentSelects(); return; }
}
// ---- design skins (data-design) — a shared, project-level setting (not per-viewer, Sous-projet B):
// first paint comes from the server (inject-design.js stamps data-design into index.html itself, from
// config.design), instant switching still applies the DOM attribute directly client-side, and the
// choice is persisted the same way as any other project setting (saveSetting -> /api/settings). ----
function currentDesign(){ return document.documentElement.getAttribute('data-design')||'console'; }
function applyDesign(id){ document.documentElement.setAttribute('data-design',id); }
async function saveDesign(id){ applyDesign(id); if(P) render(); /* re-read token colours into the SVG charts */ flash(); saveSetting({design:id}); }

function renderSettings(){
  const c=(P&&P.config)||{};
  setModeSelects(c.mode||'semi');
  setLangSelect(c.language||'en');
  setAgentSelects();
  const wfAuto=$('#setWorkflowAuto'); if(wfAuto) wfAuto.checked=c.workflowAutoEnable!==false;
  const mp=$('#setMaxParallel'); if(mp&&document.activeElement!==mp) mp.value=Number.isInteger(c.maxParallelTasks)&&c.maxParallelTasks>=1?c.maxParallelTasks:1;
  renderUntrustedRunners();
  mdRender(); // Personalize → Models and the chat's model chip (models-ui.js)
  // design switcher — options from the DESIGNS registry (designs.js)
  const dsel=$('#setDesign');
  if(dsel){
    const designs=(typeof DESIGNS!=='undefined')?DESIGNS:[{id:'control-room',name:'Control Room'}];
    if(dsel.options.length!==designs.length){ dsel.innerHTML=''; designs.forEach(d=>{ const o=document.createElement('option'); o.value=d.id; o.textContent=d.name; if(d.desc) o.title=d.desc; dsel.append(o); }); }
    // reconcile from the project-level default (config.design) only — design is no longer a
    // per-viewer localStorage choice (Sous-projet B).
    if(c.design && c.design!==currentDesign() && designs.some(d=>d.id===c.design)) document.documentElement.setAttribute('data-design',c.design);
    dsel.value=currentDesign();
  }
  const box=$('#settingsReadonly');
  if(box){
    box.innerHTML='';
    const rows=[[t('info.activeAgent'),c.agent||'—'],[t('info.projectType'),c.projectType||'—'],
      [t('field.plansFolder'),c.plansDir||'plans'],[t('field.specsFolder'),c.specsDir||'specs'],
      [t('field.frameworkVersion'), P&&P.version?('v'+P.version):'—']];
    rows.forEach(([k,v])=>{ const r=el('div','settings-ro-row'); r.append(el('span','settings-ro-k',k), el('span','settings-ro-v',String(v))); box.append(r); });
  }
  const fv=$('#footerVer'); if(fv) fv.textContent = (P&&P.version) ? ('v'+P.version) : '';
  renderNavTabsSettings();
  renderCommandsSettings();
  renderCustomize();
}
async function saveSettings(){
  flash();
  const mode=($('#setMode')||$('#topMode')).value, language=($('#setLang')||$('#topLang')).value;
  await fetch(withProject('/api/settings'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,language})});
  const s=$('#settingsSaved'); if(s){ s.hidden=false; setTimeout(()=>{ s.hidden=true; },1500); }
}

// ---- Custom dashboards (Customize page → generate-dashboard skill) ---------------------------
// A custom dashboard is a DECLARATIVE block spec (.spectoflow/dashboards/<id>.json, embedded
// in P.customDashboards by the server) — never raw HTML/CSS/JS. Every block below reuses the exact
// same components the built-in Board renders with (kpiCard/ocard/bars/donut/statTile/mdLite/el), so a
// generated dashboard automatically matches the active design — and any design switched to later —
// with zero page-specific styling. The block schema is enforced by `spectoflow dashboard validate`
// (Node-side validator); this is the independent browser-side reader for the same shape.
function resolveBind(s,bindPath,fallback){
  if(bindPath==null) return fallback;
  let v=s;
  for(const p of String(bindPath).split('.')){ if(v==null) return fallback; v=v[p]; }
  return v==null?fallback:v;
}
function renderCustomBlock(b,s){
  switch(b.type){
    case 'markdown': return htmlBlock('cd-markdown', mdLite(b.content||''));
    case 'kpi-row': {
      const row=el('div','kpi-row');
      (b.items||[]).forEach(it=>{
        const val=it.bind!=null?resolveBind(s,it.bind,it.value):it.value;
        row.append(kpiCard(it.label||'', numBlock(val==null?'—':val,it.color||'var(--signal)'), it.sub||'', cssv(it.colorVar||'--signal')));
      });
      return row;
    }
    case 'chart-bars': {
      const rows=(b.rows||[]).map(r=>({label:r.label||'', pct:r.bind!=null?(resolveBind(s,r.bind,r.pct||0)):(r.pct||0), suffix:'%', sub:r.sub||''}));
      return ocard(b.title||'', bars(rows));
    }
    case 'chart-donut': {
      const segs=(b.segments||[]).map(g=>({key:g.key||'', value:g.bind!=null?(resolveBind(s,g.bind,g.value||0)):(g.value||0), color:cssv(g.colorVar||'--muted')}));
      const total=segs.reduce((a,x)=>a+(Number(x.value)||0),0);
      const d=donut(segs,140,{center:String(total),sub:t('chart.tasksSub')});
      const legend=el('div','legend');
      segs.forEach(seg=>{ const item=el('div','legend-item'); const sw=el('span','legend-swatch'); sw.style.background=seg.color; item.append(sw, el('span','legend-label',seg.key), el('span','legend-count',String(seg.value))); legend.append(item); });
      const row=el('div','donut-row'); row.append(d.wrap,legend);
      return ocard(b.title||'', row);
    }
    case 'table': {
      const wrap=el('div','table-scroll'); const tbl=el('table','backlog-table');
      const thead=el('thead'); const htr=el('tr'); (b.columns||[]).forEach(c=>htr.append(el('th',null,String(c)))); thead.append(htr); tbl.append(thead);
      const tbody=el('tbody'); (b.rows||[]).forEach(r=>{ const tr=el('tr'); (r||[]).forEach(c=>tr.append(el('td',null,String(c)))); tbody.append(tr); }); tbl.append(tbody);
      wrap.append(tbl);
      return b.title? ocard(b.title,wrap) : wrap;
    }
    case 'list': {
      const ul=el('ul','flatlist'); (b.items||[]).forEach(x=>ul.append(li(null,String(x))));
      return b.title? ocard(b.title,ul) : ul;
    }
    case 'stat-tile-row': {
      const row=el('div','stat-tiles');
      (b.items||[]).forEach(it=>{ const val=it.bind!=null?resolveBind(s,it.bind,it.value):it.value; row.append(statTile(val==null?'—':String(val), it.label||'', it.sub||'')); });
      return row;
    }
    default: return el('div','empty','Unknown block type: '+b.type);
  }
}
function customDashboardTabs(){ return $$('#tabs .tab[data-tab^="custom:"]'); }
// Adds/removes nav tabs + panels to match P.customDashboards, and refreshes an existing tab's label
// if the dashboard was regenerated with a new title. Console's rail and Orbit's radial menu both read
// #tabs live, so a custom tab appears in either design's navigation with no design-specific change.
function syncCustomTabs(list){
  const tabsNav=$('#tabs'); if(!tabsNav) return;
  const wanted=new Set(list.map(spec=>'custom:'+spec.id));
  customDashboardTabs().forEach(btn=>{
    const id=btn.dataset.tab;
    if(!wanted.has(id)){ const panel=$('.panel[data-panel="'+id+'"]'); if(panel) panel.remove(); btn.remove(); }
  });
  list.forEach(spec=>{
    const id='custom:'+spec.id;
    let btn=$('#tabs .tab[data-tab="'+id+'"]');
    if(!btn){
      btn=el('button','tab'); btn.dataset.tab=id;
      const icoKey=spec.icon||'info';
      const ico=el('span','tab-ico'); ico.dataset.icon=icoKey; if(typeof ICON!=='undefined'&&ICON[icoKey]) ico.innerHTML=ICON[icoKey];
      btn.append(ico, el('span','tab-label',spec.title||spec.id));
      btn.addEventListener('click',()=>navigateTab(id));
      tabsNav.append(btn);
      const panel=el('section','panel'); panel.dataset.panel=id;
      const wrap=el('div','custom-dash-wrap');
      wrap.append(el('h2','panel-title',spec.title||spec.id));
      wrap.append(el('div','custom-dash-body'));
      panel.append(wrap);
      $('.stage').append(panel);
    } else {
      const lbl=btn.querySelector('.tab-label'); if(lbl) lbl.textContent=spec.title||spec.id;
      const title=$('.panel[data-panel="'+id+'"] .panel-title'); if(title) title.textContent=spec.title||spec.id;
    }
  });
}
function renderCustomDashboards(){
  const list=P.customDashboards||[];
  syncCustomTabs(list);
  const s=SpectoStats.stats(P);
  list.forEach(spec=>{
    const box=$('.panel[data-panel="custom:'+spec.id+'"] .custom-dash-body'); if(!box) return;
    const twin=box.cloneNode(false);
    (spec.blocks||[]).forEach(b=> twin.append(renderCustomBlock(b,s)));
    patchKids(box,twin); // same rule as the built-in panels: only what differs is touched
  });
}

// ---- Settings → Customize: add dashboards/skills/agents by description, or "Auto" -------------
// Generation itself is real agent work (research, clarify, write a file) — this UI never does it
// client-side. It just constructs a plain-language prompt (recognized by SPECTOFLOW.md's Router, which
// hands it to framework-curator) and sends it through the SAME /api/run + group-chat pipeline every
// other "Run" already uses, then jumps to Chat so the requester watches it happen and can answer any
// clarifying question there — no separate conversational UI to build or keep in sync.
const CZ_KINDS=[
  { kind:'dashboard', promptAdd:(d)=>'Add a custom dashboard: '+d, promptAuto:'Propose dashboard candidates for this project (Auto customize)' },
  { kind:'skill',     promptAdd:(d)=>'Create a new skill: '+d,     promptAuto:'Propose skill candidates for this project (Auto customize)' },
  { kind:'agent',     promptAdd:(d)=>'Create a new agent: '+d,     promptAuto:'Propose agent candidates for this project (Auto customize)' },
];
function czItemsFor(kind){
  if(kind==='dashboard') return (P.customDashboards||[]).map(spec=>({ title:spec.title||spec.id, sub:(spec.blocks||[]).length+' '+t('customize.blocksSub'), open:()=>navigateTab('custom:'+spec.id) }));
  if(kind==='skill') return (P.skills||[]).filter(s=>s.custom).map(s=>({ title:s.name, sub:s.description||'', open:()=>openFileDrawer('skill',s) }));
  return (P.agents||[]).filter(a=>a.custom).map(a=>({ title:a.title||a.name, sub:a.description||'', open:()=>openFileDrawer('agent',a) }));
}
function renderCustomize(){
  const root=$('#czRoot'); if(!root) return;
  const openKind=root.dataset.open||'';
  // a block with its form open spans the full row (see CSS) — an auto-fit grid would otherwise
  // still reserve empty trailing cells beside it for the two collapsed blocks that no longer fill
  // out a row, so drop to a single column for the whole grid while any block is open.
  root.classList.toggle('has-open', !!openKind);
  root.innerHTML='';
  CZ_KINDS.forEach(({kind})=>{
    const items=czItemsFor(kind);
    const block=el('div','cz-block'+(openKind===kind?' is-open':''));
    const head=el('div','cz-head');
    head.append(el('h3',null,t('customize.'+kind+'s')+' ('+items.length+')'));
    const addBtn=el('button','btn cz-add',t('customize.add.'+kind));
    addBtn.setAttribute('aria-expanded',String(openKind===kind));
    addBtn.addEventListener('click',()=>{ root.dataset.open=(openKind===kind)?'':kind; renderCustomize(); });
    head.append(addBtn); block.append(head);
    const list=el('div','cz-list');
    if(!items.length) list.append(el('div','empty',t('customize.empty.'+kind)));
    items.forEach(it=>{
      const row=el('div','cz-item'); row.tabIndex=0;
      row.append(el('span','cz-item-title',it.title));
      if(it.sub) row.append(el('span','cz-item-sub',it.sub));
      row.addEventListener('click',it.open);
      row.addEventListener('keydown',(e)=>{ if(e.key==='Enter') it.open(); });
      list.append(row);
    });
    block.append(list);
    if(openKind===kind){
      const form=el('div','cz-form');
      const ta=el('textarea','chat-ta'); ta.placeholder=t('customize.describePh');
      const sel=el('select','chat-agent');
      fillAgentSelect(sel,P.knownAgents||[],runnableAgentIds(),P.config&&P.config.agent);
      const actions=el('div','cz-form-actions');
      const autoBtn=el('button','btn',t('customize.auto'));
      const goBtn=el('button','btn primary',t('customize.generate'));
      autoBtn.addEventListener('click',()=>czSubmit(kind,null,sel.value));
      goBtn.addEventListener('click',()=>{ const v=ta.value.trim(); if(v) czSubmit(kind,v,sel.value); });
      actions.append(sel,autoBtn,goBtn);
      form.append(ta,actions);
      block.append(form);
    }
    root.append(block);
  });
}
async function czSubmit(kind,description,agent){
  const cfg=CZ_KINDS.find((c)=>c.kind===kind);
  const prompt=description?cfg.promptAdd(description):cfg.promptAuto;
  await postRunRequest('/api/run',{prompt,agent});
  const root=$('#czRoot'); if(root) root.dataset.open='';
  navigateTab('chat');
}

// ---- client-side routing: /<tab>[/<taskId>] via the History API ------------
// A custom dashboard (Customize page) gets its own tab id "custom:<id>" and its own URL shape
// /custom/<id> — kept out of ROUTES (a fixed list) since the set of custom ids is dynamic; recognized
// by a dedicated branch in tabFromPath()/navigateTab() instead.
const ROUTES=['board','requests','attention','backlog','workflow','team','files','costs','notes','meeting','chat','info','connections','docs','brain','personalize'];
// the tab used to be named/routed "settings" — old bookmarks and any localStorage value saved
// under that name still land on the Personalize tab instead of a blank panel.
function normalizeTab(t){ return t==='settings'?'personalize':t; }
function tabFromPath(){
  const s=pathSegments();
  if(s[0]==='custom'&&s[1]) return 'custom:'+decodeURIComponent(s[1]);
  const t=normalizeTab(s[0]);
  return ROUTES.includes(t)?t:null;
}
function taskFromPath(){ const s=pathSegments(); return (ROUTES.includes(s[0])&&s[1])?decodeURIComponent(s[1]):null; }
function navigateTab(tabId,push){
  if(tabId!=='chat') leaveChatFull(); // a fullscreen chat would hide the page this click is for (chat-ui.js)
  closeWfPop(); // a step drawer opened from one tab is not carried to another
  closeKanbanColsPop(); kanbanExpanded.clear(); // ditto for the Kanban columns popover + any "show more" reveals
  hideCmdMenu(); // ditto for the slash-command popover — never carry it across a tab switch
  activeTab=tabId; saveSetting({activeTab:tabId});
  if(push!==false){
    const isCustom=tabId.indexOf('custom:')===0;
    history.pushState(null,'', projectPath(isCustom ? '/custom/'+encodeURIComponent(tabId.slice(7)) : '/'+tabId));
  }
  applyActiveTab();
  closeNav(); // a tab pick closes the mobile menu
  // Landing on Chat: go straight to where you can read the latest and type, not wherever the log
  // was scrolled to last (only on an actual switch INTO the tab — applyActiveTab() alone runs on
  // every SSE render tick too, and re-scrolling/re-focusing there would fight the user's typing).
  if(tabId==='chat') setTimeout(()=>{ scrollChat($('#chatTabLog')); $('#tabRunPrompt').focus(); },60);
  if(tabId==='brain'){ renderBrain(); if(!MEMORIES.user.data) loadBrain(); if(!MEMORIES.project.data) loadMemory('project'); }
  if(tabId==='connections') connRender();
  if(tabId==='files') renderFiles(); // the tree is fetched lazily — only load it on an actual switch in
}
function closeNav(){ document.body.classList.remove('nav-open'); const nt=$('#navToggle'); if(nt) nt.setAttribute('aria-expanded','false'); }

// chip row: a small uppercase kicker label followed by one chip per item — used for
// agent standards/uses and the skill standard.
function chipRow(label,items){
  if(!items||!items.length) return null;
  const row=el('div','cu'); row.append(el('b',null,label));
  items.forEach(x=> row.append(el('span',null,x)));
  return row;
}
function agentCard(a){
  const c=el('div','card'); c.tabIndex=0;
  c.append(el('div','ct',a.title||a.name));
  if(a.capability) c.append(capChip(a.capability,'cc'));
  const std=chipRow(t('team.standardsLabel'),a.standards); if(std) c.append(std);
  const uses=chipRow(t('team.usesLabel'),a.uses); if(uses) c.append(uses);
  if(a.description) c.append(el('div','cd',a.description));
  const open=()=>openFileDrawer('agent',a);
  c.addEventListener('click',open);
  c.addEventListener('keydown',e=>{ if(e.key==='Enter')open(); });
  return c;
}
function skillCard(s){
  const c=el('div','card'); c.tabIndex=0;
  c.append(el('div','ct',s.name));
  if(s.capability) c.append(capChip(s.capability,'cc'));
  const std=chipRow(t('team.standardLabel'), s.standard?[s.standard]:null); if(std) c.append(std);
  if(s.inputs||s.outputs) c.append(el('div','io', (s.inputs||'—')+'  →  '+(s.outputs||'—')));
  if(s.description) c.append(el('div','cd',s.description));
  const open=()=>openFileDrawer('skill',s);
  c.addEventListener('click',open);
  c.addEventListener('keydown',e=>{ if(e.key==='Enter')open(); });
  return c;
}
function renderTeam(){
  const ag=$('#agents'); ag.innerHTML=''; $('#agentsCount').textContent=(P.agents||[]).length;
  (P.agents||[]).forEach(a=> ag.append(agentCard(a)));
  const sk=$('#skills'); sk.innerHTML=''; $('#skillsCount').textContent=(P.skills||[]).length;
  (P.skills||[]).forEach(s=> sk.append(skillCard(s)));
}

// ---- Agent/Skill file-body drawer — fetches the real markdown file and renders it with a
// tiny inline renderer (mdLite). Content is HTML-escaped before any markup is generated, so a
// crafted agent/skill file can never inject markup into the page.
// escHtml / mdLite live in md-lite.js (a tested module, loaded before this file): the whole text is escaped first,
// links are limited to http(s), mailto and relative URLs.
const { escHtml, mdLite } = window.SpectoMd;
async function openFileDrawer(kind,obj){
  openTaskId=null; openStepId=null; wfPopStep=null;
  const rel = kind==='agent' ? ('agents/'+(obj.file||(obj.name+'.md'))) : ('skills/'+obj.name+'/SKILL.md');
  const b=SpectoDrawer.body(); b.innerHTML='';
  SpectoDrawer.header({eyebrow:kind==='agent'?t('drawer.agent'):t('drawer.skill'),title:obj.title||obj.name,chips:[]});
  SpectoDrawer.footer(null);
  const sec=el('div','d-section'); sec.append(el('div','d-label',t('drawer.file',{rel})));
  const body=el('div','md-body'); body.append(el('div','empty',t('drawer.loading')));
  sec.append(body); b.append(sec);
  SpectoDrawer.open(); SpectoDrawer.scrollTop(0);
  try{
    const r=await fetch(withProject('/api/agentfile?path='+encodeURIComponent(rel)));
    const data=await r.json().catch(()=>({}));
    if(!r.ok){ body.innerHTML=''; body.append(el('div','empty', data.error||t('drawer.loadError'))); return; }
    body.innerHTML=mdLite(data.content||'');
  }catch(err){
    body.innerHTML=''; body.append(el('div','empty',t('drawer.loadError')));
  }
}

// ---- Info tab: read-only project overview (config, runners, counts, specs, active workflow) ----
function infoSection(title,iconKey,content,helpId){
  const sec=el('div','info-section');
  const head=el('div','info-section-head');
  const ico=el('span','info-section-ico');
  ico.innerHTML=(typeof ICON!=='undefined'&&ICON[iconKey])||'';
  head.append(ico, helpAdd(el('span','info-section-title',title),helpId));
  sec.append(head, content);
  return sec;
}
function infoRow(label,value){
  const row=el('div','info-row');
  row.append(el('span','info-row-label',label));
  row.append(el('span','info-row-value',String(value)));
  return row;
}
function statTile(value,label,sub){
  const tile=el('div','stat-tile');
  tile.append(el('div','stat-tile-val',String(value)));
  tile.append(el('div','stat-tile-label',label));
  if(sub) tile.append(el('div','stat-tile-sub',sub));
  return tile;
}

// ---- Costs tab (D84) ---------------------------------------------------------------------------------------------
// What the agents REPORTED, from project.read's `costs` (lib/costs.js): never estimated. A run that reported nothing is
// "not reported", never zero; a total says how many of its runs reported a cost.
function fmtCost(v){ if(typeof v!=='number'||!isFinite(v)) return t('costs.notReported'); if(v===0) return '$0'; return '$'+(v>=1?v.toFixed(2):v>=0.01?v.toFixed(3):v.toFixed(4)); }
function fmtTok(n){ n=Number(n)||0; return n>=1e6?(n/1e6).toFixed(n>=1e7?0:1)+'M':n>=1e3?(n/1e3).toFixed(n>=1e5?0:1)+'k':String(n); }
function fmtDur(ms){ const s=Math.round((Number(ms)||0)/1000); return s<60?s+'s':Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s'; }
const usageTokens=u=>(u.inputTokens||0)+(u.outputTokens||0)+(u.cacheReadTokens||0)+(u.cacheCreationTokens||0);
function usageLine(u){ return [u.costRuns?fmtCost(u.costUsd):t('costs.notReported'), fmtTok(usageTokens(u))+' '+t('costs.tok')].join(' · '); }
function costDayBars(days,useCost,unitKey){
  const shown=days.slice(-30);
  const val=d=>useCost?(d.costUsd||0):(d.tokens!=null?d.tokens:usageTokens(d));
  const max=Math.max(...shown.map(val),0)||1;
  const wrap=el('div','costs-days'); wrap.setAttribute('role','list');
  if(!shown.length){ wrap.append(el('div','empty',t('costs.none'))); return wrap; }
  shown.forEach(d=>{
    const col=el('div','costs-day'); col.setAttribute('role','listitem');
    const label=`${d.key} — ${useCost?fmtCost(d.costUsd)+' · ':''}${fmtTok(d.tokens!=null?d.tokens:usageTokens(d))} ${t('costs.tok')} · ${d.runs} ${t(unitKey||'costs.col.runs').toLowerCase()}`;
    col.title=label; col.setAttribute('aria-label',label);
    col.append(el('span','costs-day-val',useCost?fmtCost(d.costUsd):fmtTok(val(d))));
    const track=el('div','costs-day-track'); const bar=el('div','costs-bar'); bar.style.height=Math.max(3,Math.round(val(d)/max*100))+'%'; track.append(bar); col.append(track);
    col.append(el('span','costs-day-lbl',String(d.key).slice(5)));
    wrap.append(col);
  });
  return wrap;
}
function costTable(cols,rows,cls){
  const wrap=el('div','costs-scroll'); const tb=el('table','costs-table'+(cls?' '+cls:''));
  const head=el('tr'); cols.forEach(c=>{ const th=el('th',c.num?'num':null,c.label); th.scope='col'; head.append(th); });
  const thead=el('thead'); thead.append(head); tb.append(thead);
  const body=el('tbody');
  rows.forEach(r=>{ const tr=el('tr',r.cls||null); r.cells.forEach((cell,i)=>{ const td=el('td',cols[i].num?'num':null); if(cell&&cell.nodeType) td.append(cell); else td.textContent=cell==null?'':String(cell); if(r.titles&&r.titles[i]) td.title=r.titles[i]; tr.append(td); }); body.append(tr); });
  tb.append(body); wrap.append(tb); return wrap;
}
function costCell(r){
  const n=el('span',r.costRuns?null:'costs-none',r.costRuns?fmtCost(r.costUsd):t('costs.notReported'));
  if(r.costRuns&&r.costRuns<r.runs) { n.textContent+=' *'; n.title=t('costs.kpi.cost.sub',{n:r.costRuns,total:r.runs}); }
  return n;
}
function totalsRow(label,r,extra){
  return { cells:[label,String(r.runs+(r.unreportedRuns||0)),r.runs?fmtTok(r.tokens!=null?r.tokens:usageTokens(r)):'—',costCell(r)], titles:[extra||'','','',''] };
}
// ---- Budgets (D87): what the ceilings are, how much of each is spent, the last stop and what cannot be enforced; and — on the machine
// the project runs on — the form that sets them. Online the ceilings are shown but never editable here (a remote member cannot lift the
// limit that binds them; the team's own budget has its own page on the server).
let budgetDraft=null;
function budgetLabel(b){
  if(b.id.startsWith('day-')) return t('costs.budget.today');
  if(b.id.startsWith('task-')) return t('costs.budget.task',{id:b.id.split(':').slice(1).join(':')});
  return t('costs.budget.latestRun');
}
function budgetBar(b){
  const fmt=b.metric==='usd'?fmtCost:(n=>fmtTok(n)+' '+t('costs.tok'));
  const row=el('div','budget-row'+(b.over?' is-over':''));
  const head=el('div','budget-head');
  head.append(el('span','budget-label',budgetLabel(b)+' · '+(b.metric==='usd'?'USD':t('costs.col.tokens'))),el('span','budget-val',t('costs.budget.of',{spent:fmt(b.spent),limit:fmt(b.limit)})));
  const track=el('div','budget-track'); const fill=el('div','budget-fill'); fill.style.width=Math.max(2,b.pct)+'%'; track.append(fill);
  row.append(head,track);
  return row;
}
const BUDGET_FIELDS=[['usd','perRun','costs.budget.perRun'],['usd','perDay','costs.budget.perDay'],['usd','perTask','costs.budget.perTask'],['tokens','perRun','costs.budget.tokPerRun'],['tokens','perDay','costs.budget.tokPerDay'],['tokens','perTask','costs.budget.tokPerTask']];
function budgetForm(limits){
  const form=el('form','budget-form'); const msg=el('span','budget-msg');
  const draft=budgetDraft||{};
  BUDGET_FIELDS.forEach(([kind,key,label])=>{
    const id=kind+'.'+key; const cur=limits&&limits[kind]&&limits[kind][key];
    const lab=el('label','budget-field'); lab.append(el('span',null,t(label)));
    const inp=el('input'); inp.type='text'; inp.inputMode='decimal'; inp.name=id; inp.value=id in draft?draft[id]:(cur===null||cur===undefined?'':String(cur));
    inp.addEventListener('input',()=>{ budgetDraft=budgetDraft||{}; budgetDraft[id]=inp.value; });
    lab.append(inp); form.append(lab);
  });
  const save=el('button','btn',t('costs.budget.save')); save.type='submit';
  form.append(save,msg);
  form.addEventListener('submit',async(e)=>{
    e.preventDefault(); msg.textContent=''; msg.classList.remove('is-err');
    const out={usd:{},tokens:{}};
    for(const [kind,key,label] of BUDGET_FIELDS){
      const raw=form.elements[kind+'.'+key].value.trim().replace(',','.');
      if(raw!==''&&!isFinite(Number(raw))){ msg.textContent=t(label)+' ✗'; msg.classList.add('is-err'); return; }
      out[kind][key]=raw===''?null:Number(raw);
    }
    const body={budgets:{perRun:out.usd.perRun,perDay:out.usd.perDay,perTask:out.usd.perTask,tokens:out.tokens}};
    try{
      const r=await fetch(withProject('/api/settings'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const d=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d.error||'error');
      budgetDraft=null; msg.textContent=t('costs.budget.saved');
    }catch(err){ msg.textContent=err.message; msg.classList.add('is-err'); }
  });
  return form;
}
function budgetCard(c){
  const b=c&&c.budget; const wrap=el('div','budget-card');
  if(b&&b.last){
    const last=el('div','budget-last');
    last.textContent='⛔ '+t('costs.budget.last',{when:b.last.at?new Date(b.last.at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—',message:String(b.last.message||b.last.reason||'')});
    wrap.append(last);
  }
  if(b&&b.bars&&b.bars.length) b.bars.forEach(x=>wrap.append(budgetBar(x)));
  else if(!b||!b.hasLimits) wrap.append(el('div','empty',t('costs.budget.none')));
  (b&&b.warnings||[]).forEach(w=>wrap.append(el('div','budget-warn','⚠ '+String(w).replace(/^⚠\s*/,''))));
  if(!REMOTE){ wrap.append(el('div','budget-edit-title',t('costs.budget.edit')),budgetForm(b&&b.limits)); }
  else wrap.append(el('p','iso-hint',t('costs.budget.localOnly')));
  return ocard(t('costs.budget.title'),wrap,'costs.budget');
}
function serverBudgetCard(){
  const sb=P&&P.serverBudget; if(!sb) return null;
  const wrap=el('div','budget-card');
  const l=sb.limits||{};
  const fmtUsd=(spent,limit)=>limit===null||limit===undefined?fmtCost(spent):t('costs.budget.of',{spent:fmtCost(spent),limit:fmtCost(limit)});
  const day=(sb.spent&&sb.spent.day)||{usd:0}, month=(sb.spent&&sb.spent.month)||{usd:0};
  wrap.append(el('div','budget-val',t('costs.server.line',{day:fmtUsd(day.usd,l.perDayUsd),month:fmtUsd(month.usd,l.perMonthUsd)})));
  if(sb.canManage&&typeof sb.url==='string'&&/^\/projects\/[A-Za-z0-9_-]+\/budgets$/.test(sb.url)){ const a=el('a','budget-link',t('costs.server.manage')); a.href=sb.url; a.target='_blank'; a.rel='noopener'; wrap.append(a); }
  return ocard(t('costs.server.title'),wrap,'costs.server');
}

// The four kinds of token, side by side for the dashboard's runs and the terminal sessions (the cache is priced very differently from the rest).
function kindsTable(c,term){
  const d=c.total||{}, tm=term&&term.available&&term.total?term.total:null;
  const rows=[['input','inputTokens'],['output','outputTokens'],['cacheRead','cacheReadTokens'],['cacheWrite','cacheCreationTokens']];
  const cols=[{label:t('costs.col.kind')},{label:t('costs.col.dashboard'),num:true}];
  if(tm) cols.push({label:t('costs.col.terminal'),num:true},{label:t('costs.col.total'),num:true});
  const body=rows.map(([k,f])=>{ const a=d[f]||0,b=tm?(tm[f]||0):0; const cells=[t('costs.kind.'+k),fmtTok(a)]; if(tm) cells.push(fmtTok(b),fmtTok(a+b)); return {cells}; });
  return costTable(cols,body);
}
function terminalCost(tt){
  if(tt.estUsd===null||tt.estUsd===undefined) return { text:t('costs.notReported'), sub:t('costs.term.cost.none') };
  return { text:'≈ '+fmtCost(tt.estUsd), sub:tt.costComplete?t('costs.term.cost.est',{usd:fmtCost(tt.estUsd)}):t('costs.term.cost.some',{usd:fmtCost(tt.estUsd)}) };
}
// "Your terminal sessions" (lib/terminal-usage.js): the sessions you ran yourself, read from the agents' own transcripts on this machine.
function terminalSection(c,box){
  const term=c.terminal;
  const head=el('div','costs-section'); head.append(helpAdd(el('h3','costs-section-title',t('costs.term.title')),'costs.terminal'),el('p','costs-section-sub',t('costs.term.sub')));
  box.append(head);
  if(!term.available){ box.append(el('div','empty',t(term.pending?'costs.term.reading':'costs.term.none'))); return; }
  const tt=term.total;
  if(!tt||!tt.tokens){
    box.append(el('div','empty',t('costs.term.none')));
    if(!term.complete) box.append(el('p','costs-note',t('costs.term.partial')));
    return;
  }
  const cost=terminalCost(tt);
  const sessions=term.sources.reduce((n,x)=>n+x.sessions,0);
  const kp=el('div','costs-kpis');
  const tokNum=el('span','kpi-num',fmtTok(tt.tokens)); tokNum.title=t('costs.kpi.tokens.tip');
  kp.append(kpiCard(t('costs.kpi.tokens'),tokNum,t('costs.kpi.tokens.sub',{new:fmtTok(tt.newTokens),cache:fmtTok(tt.cacheReadTokens)}),cssv('--cool'),'costs.tokens'));
  kp.append(kpiCard(t('costs.grand.new'),el('span','kpi-num',fmtTok(tt.newTokens)),t('costs.term.sessions',{n:sessions,messages:tt.messages})));
  const costNum=el('span','kpi-num'+(tt.estUsd===null?' is-text':''),cost.text); costNum.title=t('costs.kpi.cost.tip');
  kp.append(kpiCard(t('costs.kpi.cost'),costNum,cost.sub,cssv('--signal'),'costs.price'));
  box.append(kp);
  const mcols=[{label:t('costs.col.model')},{label:t('costs.col.messages'),num:true},{label:t('costs.col.tokens'),num:true},{label:t('costs.col.newTokens'),num:true},{label:t('costs.col.cost'),num:true}];
  const mrows=(term.byModel||[]).map(r=>({ cells:[r.key,String(r.messages),fmtTok(r.tokens),fmtTok(r.newTokens),r.estUsd===null?el('span','costs-none',t('costs.notReported')):'≈ '+fmtCost(r.estUsd)] }));
  const top=el('div','overview-top costs-top');
  top.append(ocard(t('costs.term.perDay'),costDayBars((term.byDay||[]).map(d=>({ key:d.key, tokens:d.tokens, runs:d.messages })),false,'costs.col.messages'),'costs.perday'));
  top.append(ocard(t('costs.term.byModel'),mrows.length?costTable(mcols,mrows):el('div','empty',t('costs.none')),'costs.bymodel'));
  box.append(top);
  const foot=el('div','costs-term-foot');
  if(term.excluded&&term.excluded.sessions>0) foot.append(el('p','costs-note',t('costs.term.excluded',{n:term.excluded.sessions,tokens:fmtTok(term.excluded.tokens)})));
  if(!term.complete) foot.append(el('p','costs-note',t('costs.term.partial')));
  if(term.updatedAt){
    const line=el('p','costs-note',t('costs.term.updated',{when:new Date(term.updatedAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}));
    if(!REMOTE){ const b=el('button','btn btn-xs',t('costs.term.refresh')); b.type='button'; b.addEventListener('click',()=>{ b.disabled=true; fetch(withProject('/api/costs/refresh'),{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).catch(()=>{}).then(()=>scheduleLoad()); }); line.append(' ',b); }
    foot.append(line);
  }
  box.append(foot);
}
// ---- the run history, a page at a time (D99b). Page 1 is what project.read carries (the newest runs); the others come from `costs.runs`, one request
// per page, kept until a run is added (the key changes with the newest run id and the total) so going back and forth costs nothing.
let costsPage=1; const costsPageCache=new Map(); let costsPageKey=''; let costsPageBusy=0, costsPageErr='';
function costsRunsSize(c){ return (c&&c.runsPage)||20; }
function costsRunsTotal(c){ return c&&typeof c.runsTotal==='number'?c.runsTotal:((c&&c.runs)||[]).length; }
function costsRunsShown(c){
  const key=costsRunsTotal(c)+':'+((c.runs&&c.runs[0]&&c.runs[0].id)||''); if(key!==costsPageKey){ costsPageKey=key; costsPageCache.clear(); costsPageErr=''; }
  const w=SpectoStats.pageWindow(costsRunsTotal(c),costsPage,costsRunsSize(c)); costsPage=w.page;
  if(w.page===1) return c.runs||[];
  const got=costsPageCache.get(w.offset); if(got) return got;
  if(costsPageBusy!==w.offset) costsLoadPage(w.offset,costsRunsSize(c));
  return [];
}
async function costsLoadPage(offset,limit){
  costsPageBusy=offset; costsPageErr='';
  try{
    const r=await fetch(withProject('/api/costs/runs?offset='+offset+'&limit='+limit)); const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||t('costs.runs.error'));
    costsPageCache.set(offset,Array.isArray(d.runs)?d.runs:[]);
  }catch(e){ costsPageErr=e.message||t('costs.runs.error'); }
  costsPageBusy=0; smartRender(['#costsBody'],renderCosts);
}
function costsGo(page){ costsPage=page; costsPageErr=''; smartRender(['#costsBody'],renderCosts); }
function costsPager(c){
  const total=costsRunsTotal(c), size=costsRunsSize(c);
  if(total<=size) return null; // everything fits on one page: no pager
  const w=SpectoStats.pageWindow(total,costsPage,size);
  const pager=el('div','pager costs-pager'); pager.setAttribute('role','navigation'); pager.setAttribute('aria-label',t('costs.runs'));
  const prev=el('button','pager-btn',t('backlog.prev')); prev.type='button'; prev.disabled=w.page<=1; prev.addEventListener('click',()=>costsGo(costsPage-1)); // read the page when clicked: a button the page patch keeps (identical text) must not carry an old page number
  const next=el('button','pager-btn',t('backlog.next')); next.type='button'; next.disabled=w.page>=w.pages; next.addEventListener('click',()=>costsGo(costsPage+1));
  const info=el('span','pager-info',t('backlog.pagerRange',{from:w.from,to:w.to,total:w.total,page:w.page,pages:w.pages})); info.setAttribute('aria-live','polite');
  pager.append(prev,info,next);
  if(costsPageBusy) pager.append(el('span','pager-info',t('costs.runs.loading')));
  if(costsPageErr) pager.append(el('span','pager-info costs-pager-err',costsPageErr));
  return pager;
}
function renderCosts(){
  const box=$('#costsBody'); if(!box) return;
  // someone typing a budget must not lose it to the next refresh
  if(document.activeElement&&document.activeElement.closest&&document.activeElement.closest('#costsBody .budget-form')) return;
  box.innerHTML='';
  const c=P&&P.costs;
  box.append(budgetCard(c)); const sbc=serverBudgetCard(); if(sbc) box.append(sbc);
  const term=c&&c.terminal; // null on an older machine: the tab then reads as before
  const termHas=!!(term&&term.available&&term.total&&term.total.tokens>0);
  const dashHas=!!(c&&(c.dashboardHasData!=null?c.dashboardHasData:c.hasData));
  if(!c||(!dashHas&&!termHas&&!term)){ box.append(el('div','empty costs-empty',t('costs.empty')),el('p','costs-note',t('costs.note'))); return; }

  // Everything this machine knows about, and what it includes.
  if(termHas&&c.grand){
    const g=c.grand;
    const gk=el('div','costs-kpis');
    const spend=g.costUsd+g.estUsd;
    const gt=el('span','kpi-num',fmtTok(g.tokens)); gt.title=t('costs.kpi.tokens.tip');
    gk.append(kpiCard(t('costs.kpi.tokens'),gt,t('costs.kpi.tokens.sub',{new:fmtTok(g.newTokens),cache:fmtTok(g.cacheReadTokens)}),cssv('--cool'),'costs.tokens'));
    gk.append(kpiCard(t('costs.grand.new'),el('span','kpi-num',fmtTok(g.newTokens)),t('costs.kind.input')+' '+fmtTok(g.inputTokens)+' · '+t('costs.kind.output')+' '+fmtTok(g.outputTokens)+' · '+t('costs.kind.cacheWrite')+' '+fmtTok(g.cacheCreationTokens)));
    const gc=el('span','kpi-num'+(spend>0?'':' is-text'),spend>0?(g.estUsd>0?'≈ ':'')+fmtCost(spend):t('costs.notReported')); gc.title=t('costs.kpi.cost.tip');
    gk.append(kpiCard(t('costs.grand.cost'),gc,spend>0&&!g.costComplete?t('costs.grand.cost.partial'):'',cssv('--signal'),'costs.price'));
    const gcard=ocard(t('costs.grand.title'),gk,'costs.grand');
    gcard.append(el('p','costs-note',t('costs.grand.inc.both')));
    box.append(gcard);
  }
  if(term){ const h=el('div','costs-section'); h.append(helpAdd(el('h3','costs-section-title',t('costs.dash.title')),'costs.dashboard'),el('p','costs-section-sub',t('costs.dash.sub'))); box.append(h); }

  if(!dashHas){ box.append(el('div','empty costs-empty',t('costs.empty'))); }
  else {
    const tot=c.total;
    const kp=el('div','costs-kpis');
    const costNum=el('span','kpi-num'+(tot.costRuns?'':' is-text'),tot.costRuns?fmtCost(tot.costUsd):t('costs.notReported')); costNum.title=t('costs.kpi.cost.tip');
    const costSub=[t('costs.kpi.cost.sub',{n:tot.costRuns,total:tot.runs+c.unreported})]; if(tot.estUsd>0) costSub.push(t('costs.kpi.cost.est',{usd:fmtCost(tot.estUsd),n:tot.partialRuns||1}));
    kp.append(kpiCard(t('costs.kpi.cost'),costNum,costSub.join(' · '),cssv('--signal'),'costs.price'));
    const procTok=el('span','kpi-num',tot.runs?fmtTok(tot.tokens):'—'); procTok.title=t('costs.kpi.tokens.tip');
    kp.append(kpiCard(t('costs.kpi.tokens'),procTok,(tot.runs?t('costs.kpi.tokens.sub',{new:fmtTok(tot.newTokens!=null?tot.newTokens:tot.inputTokens+tot.outputTokens+tot.cacheCreationTokens),cache:fmtTok(tot.cacheReadTokens)}):t('costs.notReported')),cssv('--cool'),'costs.tokens'));
    // Never "all reported" with a run missing: a run cut short, or one with no figures at all, says so.
    const partial=tot.partialRuns||0;
    const runsSub=[]; if(c.unreported) runsSub.push(t('costs.kpi.runs.sub',{n:c.unreported})); if(partial) runsSub.push(t('costs.kpi.runs.partial',{n:partial}));
    kp.append(kpiCard(t('costs.kpi.runs'),el('span','kpi-num',String(tot.runs+c.unreported)),runsSub.length?runsSub.join(' · '):(tot.costRuns>=tot.runs?t('costs.kpi.runs.all'):t('costs.kpi.cost.sub',{n:tot.costRuns,total:tot.runs}))));
    kp.append(kpiCard(t('costs.kpi.avg'),el('span','kpi-num'+(tot.costRuns?'':' is-text'),tot.costRuns?fmtCost(tot.costUsd/tot.costRuns):t('costs.notReported')),t('costs.kpi.avg.sub')));
    box.append(kp);

    // per day: the cost where agents reported one, tokens otherwise — plain bars (an axis of whole numbers says nothing about cents)
    const useCost=tot.costRuns>0;
    const top=el('div','overview-top costs-top'); top.append(ocard(t(useCost?'costs.perDay.cost':'costs.perDay.tokens'),costDayBars(c.byDay||[],useCost),'costs.perday'));

    const cols=(first)=>[{label:first},{label:t('costs.col.runs'),num:true},{label:t('costs.col.tokens'),num:true},{label:t('costs.col.cost'),num:true}];
    const stepRows=(c.byStep||[]).map(r=>totalsRow(r.key,r));
    if(c.outside&&c.outside.runs>0) stepRows.push({ cls:'costs-outside', ...totalsRow(t('costs.outside'),c.outside) });
    const sec=(title,rows,first,hid)=>ocard(title,rows.length?costTable(cols(first),rows):el('div','empty',t('costs.none')),hid);
    top.append(sec(t('costs.byStep'),stepRows,t('costs.col.step'),'costs.bystep'));
    box.append(top);

    const mid=el('div','overview-top costs-top');
    mid.append(sec(t('costs.byAgent'),(c.byAgent||[]).map(r=>{ const row=totalsRow(r.key,r); if(r.unreportedRuns&&r.runs) row.titles[0]=t('costs.agentNoUsage',{n:r.unreportedRuns}); if(r.unreportedRuns&&!r.runs){ row.cells[3]=el('span','costs-none',t('costs.notReported')); row.titles[0]=t('costs.agentNoUsage',{n:r.unreportedRuns}); } return row; }),t('costs.col.agent'),'costs.byagent'));
    mid.append(sec(t('costs.byModel'),(c.byModel||[]).map(r=>totalsRow(r.key,r)),t('costs.col.model'),'costs.bymodel'));
    mid.append(ocard(t('costs.kinds'),kindsTable(c,term),'costs.kinds'));
    box.append(mid);

    const runCols=[{label:t('costs.col.when')},{label:t('costs.col.agent')},{label:t('costs.col.step')},{label:t('costs.col.tokens'),num:true},{label:t('costs.col.cost'),num:true},{label:t('costs.col.duration'),num:true}];
    const runRows=costsRunsShown(c).map(r=>{
      const when=r.at?new Date(r.at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
      const who=el('span','costs-who'); who.append(el('span','costs-agent',r.agent||'—')); if(r.resumed) who.append(el('span','costs-resumed',t('costs.resumed'))); if(r.stopReason==='budget-exceeded') who.append(el('span','costs-resumed costs-stopped',t('costs.stopped'))); if(r.model||(r.models&&r.models.length)){ const ms=(r.models&&r.models.length?r.models:[r.model]); const sp=el('span','costs-model',ms.join(', ')); if(r.modelAsked&&r.modelAsked!==ms[0]) sp.title=t('sd.modelAsked',{used:ms.join(', '),asked:r.modelAsked}); who.append(sp); }
      let cost=r.usage?(typeof r.usage.costUsd==='number'?fmtCost(r.usage.costUsd):el('span','costs-none',t('costs.notReported'))):el('span','costs-none',t('costs.notReported'));
      if(r.usage&&r.usage.estimated&&typeof r.usage.costUsd==='number'){ cost=el('span',null,'≈ '+fmtCost(r.usage.costUsd)); cost.title=t('costs.budget.est'); }
      return { cells:[when,who,r.step||(r.task?r.task:'—'),r.usage?fmtTok(usageTokens(r.usage)):'—',cost,r.durationMs?fmtDur(r.durationMs):'—'], titles:['','',r.steps&&r.steps.length>1?t('costs.steps',{names:r.steps.join(' → ')}):'','','',''] };
    });
    const runsBox=el('div','costs-runs-box'); runsBox.append(runRows.length?costTable(runCols,runRows,'costs-runs'):el('div','empty',t(costsPageBusy?'costs.runs.loading':'costs.none')));
    const pg=costsPager(c); if(pg) runsBox.append(pg);
    box.append(ocard(t('costs.runs'),runsBox,'costs.runs'));
  }
  if(term) terminalSection(c,box);
  box.append(el('p','costs-note',t('costs.note')));
}

function renderInfo(){
  const box=$('#infoGrid'); if(!box) return;
  box.innerHTML='';
  const c=P.config||{};
  const s=SpectoStats.stats(P);
  const steps=P.workflow||[];
  const enabledSteps=steps.filter(st=>st.enabled);

  // Project: mode/language/agent/type from config
  const projRows=el('div','info-rows');
  projRows.append(infoRow(t('info.projectType'), c.projectType||'—'));
  projRows.append(infoRow(t('info.mode'), c.mode||'—'));
  projRows.append(infoRow(t('info.language'), c.language||'—'));
  projRows.append(infoRow(t('info.activeAgent'), c.agent||'—'));
  box.append(infoSection(t('info.project'),'info',projRows,'info.project'));

  // Runners: agent → command, monospace
  const runners=c.runners||{};
  const runnerKeys=Object.keys(runners);
  const runnerRows=el('div','info-rows info-rows-mono');
  if(!runnerKeys.length) runnerRows.append(el('div','empty',t('info.noRunners')));
  runnerKeys.forEach(k=> runnerRows.append(infoRow(k, runners[k])));
  box.append(infoSection(t('info.runners'),'run',runnerRows,'info.runners'));

  // Counts: tasks/specs/agents/skills/enabled workflow steps
  const tiles=el('div','stat-tiles');
  tiles.append(statTile(`${s.built}/${s.total}`,t('info.tasksLabel'),t('info.builtSub',{pct:s.builtPct,done:s.done})));
  tiles.append(statTile(String((P.specs||[]).length),t('info.specsLabel'),t('info.filesSub')));
  tiles.append(statTile(String((P.agents||[]).length),t('info.agentsLabel'),t('info.personasSub')));
  tiles.append(statTile(String((P.skills||[]).length),t('info.skillsLabel'),t('info.proceduresSub')));
  tiles.append(statTile(`${enabledSteps.length}/${steps.length}`,t('info.workflowLabel'),t('info.stepsEnabledSub')));
  box.append(infoSection(t('info.counts'),'board',tiles,'info.counts'));

  // Specs: the P.specs filename list
  const specsList=el('ul','flatlist');
  const specs=P.specs||[];
  if(!specs.length) specsList.append(li('empty',t('board.noneYet')));
  specs.forEach(sp=> specsList.append(li(null,sp)));
  box.append(infoSection(t('info.specsLabel'),'backlog',specsList,'info.specs'));

  // Workflow: compact list of enabled steps (name + cap/skill)
  const wfList=el('div','info-wf-list');
  if(!enabledSteps.length) wfList.append(el('div','empty',t('info.noEnabledSteps')));
  enabledSteps.forEach(st=>{
    const row=el('div','info-wf-row');
    row.append(el('span','info-wf-name',st.name));
    const meta=[st.cap?capLabel(st.cap):'',st.skill].filter(Boolean).join(' · ');
    if(meta) row.append(el('span','info-wf-meta',meta));
    wfList.append(row);
  });
  box.append(infoSection(t('info.workflowLabel'),'workflow',wfList,'info.workflow'));

  const del=infoSection(t('deliver.title'),'run',deliveryBox(),'info.delivery');
  del.classList.add('deliver-section');
  box.append(del);
  box.append(infoSection(t('info.policy.title'),'run',policyBox(),'info.policy'));
  const repoSec=repoInfoSection(); if(repoSec) box.append(repoSec); // D100a (repo-ui.js)
}

// ---- Policy and sandbox (D87): the machine-checked rules of policy.md (project.read → policy), their problems, and what contains a
// remote or yolo run here (project.read → sandbox). Read-only: the policy is edited by a person, in the file.
function policyBox(){
  const p=(P&&P.policy)||{rules:[],errors:[]}, sb=P&&P.sandbox;
  const box=el('div','policy-box');
  if(p.errors&&p.errors.length){
    box.append(el('div','policy-problems',t('info.policy.problems')));
    p.errors.forEach(e=>box.append(el('div','policy-problem','line '+e.line+': '+e.message)));
  }
  const rows=el('div','info-rows');
  (p.rules||[]).forEach(r=>{
    const row=el('div','info-row'); row.append(el('span','info-row-label',t('info.policy.kind.'+r.kind)));
    const bits=[]; if(r.on) bits.push('on '+r.on); if(r.when) bits.push('when '+r.when); if(r.paths&&r.paths.length) bits.push(r.paths.join(', ')); if(r.max) bits.push(r.max+' files'); if(r.reason) bits.push('“'+r.reason+'”');
    row.append(el('span','info-row-value',bits.join(' · ')||'—')); rows.append(row);
  });
  if(!(p.rules||[]).length) box.append(el('div','empty',t('info.policy.none')));
  box.append(rows,el('p','iso-hint',t('info.policy.builtin')));
  if(sb) box.append(el('p','iso-hint',t('info.sandbox.line',{setting:sb.setting+(sb.network==='open'?' · network open':''),state:sb.available?t('info.sandbox.on',{reason:sb.reason||'—'}):t('info.sandbox.off',{reason:sb.reason||sb.code||'—'})})));
  return box;
}

// ---- Delivery (D83): the environments of config.json, the last `spectoflow deliver` result, and a Deliver button.
// Local: every environment gets a button. Online (D86): only an environment the machine says may be delivered from here
// (P.delivery.remote.envs: ssh, or compose on a team runner, and only when the owner allowed remote runs); the server checks
// project.deliver. State comes from P.delivery = { environments, errors, last, running, remote } (project.read).
let deliverError=null;
async function deliverNow(name){
  deliverError=null; flash();
  try{
    const r=await fetch(withProject('/api/deliver'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({env:name})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||t('deliver.error'));
  }catch(err){ deliverError=err.message; renderInfo(); }
}
function deliveryBox(){
  const d=(P&&P.delivery)||{environments:[],errors:[],last:null,running:false};
  const box=el('div','deliver-box');
  if(!d.environments.length && !d.errors.length) box.append(el('div','empty',t('deliver.none')));
  const rows=el('div','info-rows');
  d.environments.forEach(e=>{
    const row=el('div','info-row');
    row.append(el('span','info-row-label',e.name));
    const where=e.where || (e.type==='ssh' ? `ssh ${e.user}@${e.host}:${e.path}` : `compose ${e.file}`+(e.implicit?` (${t('deliver.detected')})`:''));
    row.append(el('span','info-row-value',`${where} · ${e.url ? e.url+(e.health||'') : t('deliver.noUrl')}`));
    if(!REMOTE || (d.remote && d.remote.enabled && (d.remote.envs||[]).includes(e.name))){
      const b=el('button','btn btn-xs deliver-go',d.running ? t('deliver.running') : t('deliver.run'));
      b.type='button'; b.disabled=!!d.running;
      b.addEventListener('click',()=>{ b.disabled=true; deliverNow(e.name); });
      row.append(b);
    }
    rows.append(row);
  });
  d.errors.forEach(er=>{ const row=el('div','info-row'); row.append(el('span','info-row-label',er.name)); row.append(el('span','info-row-value deliver-bad',er.message)); rows.append(row); });
  if(rows.children.length) box.append(rows);
  const l=d.last;
  if(l){
    const st=l.status==='healthy' ? 'done' : l.status==='running' ? 'in_progress' : 'blocked';
    const head=el('div','deliver-last');
    head.append(el('span','deliver-last-label',t('deliver.last')+' · '+l.env));
    head.append(el('span','chip s-'+st, l.status==='healthy' ? t('deliver.healthy') : l.status==='running' ? t('deliver.inProgress') : t('deliver.failed')));
    box.append(head);
    const steps=el('div','deliver-steps');
    (l.steps||[]).forEach(s=> steps.append(el('span','deliver-step '+(s.skipped?'is-skipped':s.ok?'is-ok':'is-bad'), (s.skipped?'○ ':s.ok?'✓ ':'✗ ')+s.name)));
    if(steps.children.length) box.append(steps);
    if(l.status==='healthy' && /^https?:\/\//.test(l.url||'')){ const p=el('p','deliver-line'); p.append(linkEl(l.url,l.url)); box.append(p); }
    if(l.status==='failed' && l.reason) box.append(el('p','deliver-line deliver-bad',(l.code?l.code+' — ':'')+l.reason));
    if(l.endedAt||l.startedAt) box.append(el('p','deliver-when',new Date(l.endedAt||l.startedAt).toLocaleString()));
  }
  if(deliverError) box.append(el('p','deliver-line deliver-bad',deliverError));
  const dh=deliveryHelp(d); if(dh) box.append(dh); // a failed delivery's missing piece as a command card (cmd-ui.js, D98c)
  if(REMOTE && d.environments.some(e=>!(d.remote && d.remote.enabled && (d.remote.envs||[]).includes(e.name)))) box.append(el('p','iso-hint',t('deliver.localOnly')));
  return box;
}

// ---- Documentation tab: which coding agents spectoflow can drive (with links to each one's own
// docs, sourced from the same registry the topbar switcher reads) + the CLI command reference.
// Never build this table from anything but P.knownAgents/P.installedAgents — that data comes from a
// real PATH/config-dir test on the server, never a guess spectoflow hasn't verified. ----
function linkEl(text,url){ const a=document.createElement('a'); a.href=url; a.target='_blank'; a.rel='noopener'; a.textContent=text; return a; }
function docsAgentsTable(){
  const known=P.knownAgents||[], installed=P.installedAgents||[];
  const wrap=el('div','table-scroll'); const tbl=el('table','backlog-table');
  const thead=el('thead'); const htr=el('tr');
  [t('docs.colAgent'),t('docs.colStatus'),t('docs.colDocs')].forEach(c=>htr.append(el('th',null,c)));
  thead.append(htr); tbl.append(thead);
  const tbody=el('tbody');
  known.forEach(a=>{
    const tr=el('tr');
    tr.append(el('td',null,a.label));
    const statusTd=el('td');
    const isInstalled=installed.includes(a.id);
    const chip=el('span','chip s-'+(isInstalled?'done':'todo'), isInstalled?t('docs.installed'):t('docs.notInstalled'));
    statusTd.append(chip);
    if(!a.headless){ statusTd.append(document.createTextNode(' ')); statusTd.append(el('span','docs-manual-badge',t('docs.manualOnly'))); }
    tr.append(statusTd);
    const docsTd=el('td');
    if(a.docsUrl) docsTd.append(linkEl(t('docs.officialDocs'),a.docsUrl));
    tr.append(docsTd);
    tbody.append(tr);
  });
  tbl.append(tbody); wrap.append(tbl);
  return wrap;
}
function docsCommandsTable(){
  const rows=[
    ['spectoflow init [dir] [--agent=a,b]', t('docs.cmd.init')],
    ['spectoflow update [--dry-run] [--force|-f]', t('docs.cmd.update')],
    ['spectoflow status', t('docs.cmd.status')],
    ['spectoflow dashboard [--port=NNNN]', t('docs.cmd.dashboard')],
    ['spectoflow dashboard status|stop|restart', t('docs.cmd.dashboardSub')],
    ['spectoflow dashboard create "…" | --auto', t('docs.cmd.dashboardCreate')],
    ['spectoflow skill create "…" | --auto', t('docs.cmd.skillCreate')],
    ['spectoflow agent create "…" | --auto', t('docs.cmd.agentCreate')],
    ['spectoflow list', t('docs.cmd.list')],
    ['spectoflow agents · skills · workflow', t('docs.cmd.explore')],
    ['spectoflow deliver [--env=<name>]', t('docs.cmd.deliver')],
    ['spectoflow env [add|remove <name>]', t('docs.cmd.env')],
    ['spectoflow repo create [--dry-run]', t('docs.cmd.repo')],
    ['spectoflow ci init [--dry-run]', t('docs.cmd.ci')],
  ];
  const wrap=el('div','table-scroll'); const tbl=el('table','backlog-table');
  const thead=el('thead'); const htr=el('tr');
  [t('docs.colCommand'),t('docs.colWhatItDoes')].forEach(c=>htr.append(el('th',null,c)));
  thead.append(htr); tbl.append(thead);
  const tbody=el('tbody');
  rows.forEach(([cmd,desc])=>{
    const tr=el('tr');
    const cmdTd=el('td'); const code=el('code',null,cmd); cmdTd.append(code); tr.append(cmdTd);
    tr.append(el('td',null,desc));
    tbody.append(tr);
  });
  tbl.append(tbody); wrap.append(tbl);
  return wrap;
}
function renderDocs(){
  const box=$('#docsBody'); if(!box) return;
  box.innerHTML='';
  box.append(infoSection(t('docs.agentsTitle'),'agents',docsAgentsTable(),'docs.agents'));
  box.append(infoSection(t('docs.commandsTitle'),'run',docsCommandsTable()));
  const note=el('p','docs-note');
  note.append(document.createTextNode(t('docs.moreNote')+' '));
  note.append(linkEl('github.com/georgesmomo/spectoflow','https://github.com/georgesmomo/spectoflow'));
  box.append(note);
}

// ---- Files tab: browse the project tree, view/edit any text file (Markdown rendered, HTML
// previewed in a sandboxed iframe, everything else as a plain monospace editor). The tree is
// fetched lazily (only while this tab is active) and never refetched mid-edit — an SSE 'change'
// event refreshes the TREE listing but never overwrites an open file's editor buffer, so an
// unrelated agent write elsewhere can't clobber unsaved work here. ----
let filesTreeData=null, filesOpenPath=null, filesOpenDirty=false;
let filesSelectedDir=''; // '' = project root — the folder + File/+ Folder create inside
const filesOpenDirs=new Set(); // persists which tree folders are expanded across a refresh
async function loadFilesTree(){
  try{
    const r=await fetch(withProject('/api/files/tree')); const d=await r.json().catch(()=>({}));
    filesTreeData = (r.ok && Array.isArray(d.tree)) ? d.tree : [];
  }catch{ filesTreeData=filesTreeData||[]; }
  renderFilesTree();
}
function renderFiles(){
  // Only the FIRST activation fetches — render() re-runs on every SSE 'change' (a chat message, a
  // task update, anything) and a full tree rebuild on each of those would yank rows out from under
  // an in-progress click. Fresh-after-your-own-action is handled by loadFilesTree() calls at the
  // point of action (filesCreate); the toolbar's Refresh button covers everything else.
  if(activeTab!=='files' || filesTreeData!=null) return;
  loadFilesTree();
}
function fNode(entry){
  const isTarget=entry.type==='dir'&&entry.path===filesSelectedDir;
  const row=el('div','f-row'+(entry.type==='dir'&&filesOpenDirs.has(entry.path)?' is-open':'')+(entry.path===filesOpenPath?' is-active':'')+(isTarget?' is-target':''));
  row.tabIndex=0;
  if(entry.type==='dir'){
    const chev=document.createElementNS('http://www.w3.org/2000/svg','svg');
    chev.setAttribute('viewBox','0 0 18 18'); chev.setAttribute('class','f-chevron'); chev.setAttribute('fill','none'); chev.setAttribute('stroke','currentColor'); chev.setAttribute('stroke-width','1.8');
    chev.innerHTML='<path d="M6.5 4l6 5-6 5"/>';
    row.append(chev);
  } else row.append(el('span',null,''));
  row.append(el('span','f-name',entry.name));
  const wrap=el('div','f-node');
  wrap.append(row);
  if(entry.type==='dir'){
    const kids=el('div','f-children'); kids.hidden=!filesOpenDirs.has(entry.path);
    (entry.children||[]).forEach(c=> kids.append(fNode(c)));
    wrap.append(kids);
    // a click both toggles expand/collapse AND marks this folder as where +File/+Folder create —
    // the two are independent ideas but sharing the click keeps the tree from needing a second,
    // easy-to-miss gesture just to pick a target folder.
    row.addEventListener('click',()=>{
      const open=filesOpenDirs.has(entry.path);
      if(open) filesOpenDirs.delete(entry.path); else filesOpenDirs.add(entry.path);
      row.classList.toggle('is-open',!open); kids.hidden=open;
      filesSelectedDir=entry.path;
      const root=$('#filesRootRow'); if(root) root.classList.remove('is-target');
      $$('#filesTree .f-row.is-target').forEach(r=> r!==row && r.classList.remove('is-target'));
      row.classList.add('is-target');
    });
  } else {
    row.addEventListener('click',()=> openFilesFile(entry.path));
  }
  return wrap;
}
function renderFilesTree(){
  const box=$('#filesTree'); if(!box) return;
  box.innerHTML='';
  const root=$('#filesRootRow'); if(root) root.classList.toggle('is-target',filesSelectedDir==='');
  if(!filesTreeData || !filesTreeData.length){ box.append(el('div','empty',t('files.empty'))); return; }
  filesTreeData.forEach(e=> box.append(fNode(e)));
}
function filesExt(p){ const m=/\.([a-z0-9]+)$/i.exec(p||''); return m?m[1].toLowerCase():''; }

// ---- syntax highlighting — vendored Prism.js (self-hosted static files under
// vendor/prism/, zero npm dependency; see index.html for the load order and Prism.manual note).
// Anything not recognized (or with no lang mapping, or before Prism has loaded a grammar for it)
// just renders as plain, escaped text — never a rendering error. ----
function filesHlLang(ext){
  if(['js','mjs','cjs','ts','jsx','tsx'].includes(ext)) return 'javascript';
  if(ext==='json') return 'json';
  if(ext==='css') return 'css';
  if(['html','htm'].includes(ext)) return 'markup';
  if(ext==='py') return 'python';
  if(['sh','bash'].includes(ext)) return 'bash';
  if(['yml','yaml'].includes(ext)) return 'yaml';
  if(ext==='java') return 'java';
  if(ext==='go') return 'go';
  if(ext==='cs') return 'csharp';
  if(ext==='c') return 'c';
  if(['cpp','cc','cxx','h','hpp'].includes(ext)) return 'cpp';
  if(ext==='rs') return 'rust';
  if(ext==='rb') return 'ruby';
  if(ext==='php') return 'php';
  if(ext==='swift') return 'swift';
  if(['kt','kts'].includes(ext)) return 'kotlin';
  if(ext==='sql') return 'sql';
  if(['md','markdown'].includes(ext)) return 'markdown';
  if(ext==='dockerfile') return 'docker';
  return null;
}
// Delegates to Prism.highlight(), which both tokenizes AND HTML-escapes the source as it goes —
// this is the only place raw file content becomes markup, so the escaping is Prism's own, not
// ours; falls back to plain escHtml() when there's no langKey or Prism has no grammar for it
// (e.g. the vendored scripts failed to load), matching the previous "no lang matched" behavior.
function filesHighlight(src,langKey){
  if(langKey && window.Prism && Prism.languages && Prism.languages[langKey]){
    return Prism.highlight(src, Prism.languages[langKey], langKey);
  }
  return escHtml(src);
}
// A textarea can't render colored text itself, so this overlays one, transparent, on top of a
// highlighted <pre><code> "backdrop" showing through it (the standard technique for a highlighted
// plain-text editor without a full editor component) — same font metrics on both, scroll positions
// kept in lockstep, backdrop re-rendered on every keystroke.
function filesCodeEditor(content,langKey,onInput){
  const wrap=el('div','files-code-wrap');
  const pre=document.createElement('pre'); pre.className='files-code-backdrop'; pre.setAttribute('aria-hidden','true');
  const code=document.createElement('code'); pre.append(code);
  const ta=el('textarea','files-editor files-code-input'); ta.spellcheck=false; ta.value=content;
  const paint=()=>{ code.innerHTML=filesHighlight(ta.value,langKey)+'\n'; }; // trailing \n: a final blank line still gets backdrop height
  const syncScroll=()=>{ pre.scrollTop=ta.scrollTop; pre.scrollLeft=ta.scrollLeft; };
  ta.addEventListener('input',()=>{ paint(); if(onInput) onInput(ta.value); });
  ta.addEventListener('scroll',syncScroll);
  paint();
  wrap.append(pre,ta);
  return { wrap, textarea:ta };
}
async function openFilesFile(relPath){
  // no native confirm() dialog (it blocks the whole tab, including our own SSE/automation) — a
  // dirty editor just refuses to switch until the user explicitly saves or discards.
  if(filesOpenDirty){
    const actions=$('#filesContent .files-actions');
    if(actions && !actions.querySelector('.files-error-tip')){
      const tip=el('span','files-error-tip',t('files.discardConfirm')); actions.append(tip);
    }
    return;
  }
  filesOpenPath=relPath; filesOpenDirty=false;
  renderFilesTree();
  const box=$('#filesContent'); box.innerHTML='';
  box.append(el('div','files-empty',t('drawer.loading')));
  let data;
  try{ const r=await fetch(withProject('/api/files/read?'+new URLSearchParams({path:relPath}))); data=await r.json().catch(()=>({})); if(!r.ok) throw new Error(data.error||'error'); }
  catch(err){ box.innerHTML=''; box.append(el('div','files-empty',err.message||t('files.loadError'))); return; }
  box.innerHTML='';
  const bar=el('div','files-toolbar-row');
  bar.append(el('div','files-path',relPath));
  const actions=el('div','files-actions'); bar.append(actions);
  box.append(bar);
  if(data.binary){ box.append(el('div','files-binary',t('files.binary'))); return; }
  const ext=filesExt(relPath);
  const content=data.content||'';
  if(ext==='md'||ext==='markdown'){ renderFilesMd(box,actions,relPath,content); }
  else if(ext==='html'||ext==='htm'){ renderFilesHtml(box,actions,relPath,content); }
  else { renderFilesText(box,actions,relPath,content); }
}
function filesSavedTip(actions){
  const tip=el('span','files-saved-tip',t('files.saved')); actions.append(tip);
  setTimeout(()=>tip.remove(),1500);
}
// Explicit, non-blocking way to abandon local edits (no confirm() dialog) — re-fetches the file
// fresh from disk and clears the dirty flag so switching tree files is unblocked again.
function filesDiscardBtn(relPath){
  const btn=el('button',null,t('files.discard')); btn.type='button';
  btn.addEventListener('click',()=>{ filesOpenDirty=false; openFilesFile(relPath); });
  return btn;
}
async function filesSave(relPath,content,actions){
  try{
    const r=await fetch(withProject('/api/files/write'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:relPath,content})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    filesOpenDirty=false; filesSavedTip(actions);
  }catch(err){
    const tip=el('span','files-error-tip',err.message||t('files.saveError')); actions.append(tip);
  }
}
// Markdown: rendered preview by default (via the same mdLite renderer the Agents & Skills drawer
// uses), with an Edit toggle that swaps in a plain-text editor plus a tiny insert-at-cursor toolbar.
function renderFilesMd(box,actions,relPath,content){
  let editing=false;
  const editBtn=el('button','btn',t('files.edit'));
  actions.append(editBtn);
  const body=el('div','files-body-col');
  box.append(body);
  const showPreview=()=>{ body.innerHTML=''; const md=el('div','files-view md-body'); md.innerHTML=mdLite(content); body.append(md); editBtn.textContent=t('files.edit'); };
  const showEditor=()=>{
    body.innerHTML='';
    const tb=el('div','files-md-toolbar');
    const {wrap,textarea:ta}=filesCodeEditor(content,null,(v)=>{ content=v; filesOpenDirty=true; });
    const wrapSel=(before,after)=>{
      const s=ta.selectionStart,e=ta.selectionEnd; const v=ta.value;
      ta.value=v.slice(0,s)+before+v.slice(s,e)+after+v.slice(e);
      ta.dispatchEvent(new Event('input')); // repaints the backdrop and marks dirty via the same path as typing
      ta.focus(); ta.selectionStart=s+before.length; ta.selectionEnd=e+before.length;
    };
    [['B','**','**'],['I','_','_'],['H','## ',''],['Link','[','](url)']].forEach(([label,a,b])=>{
      const bt=el('button',null,label); bt.type='button'; bt.addEventListener('click',()=>wrapSel(a,b)); tb.append(bt);
    });
    const saveBtn=el('button',null,t('files.save')); saveBtn.type='button'; saveBtn.addEventListener('click',()=>{ content=ta.value; filesSave(relPath,content,actions); });
    tb.append(saveBtn,filesDiscardBtn(relPath));
    body.append(tb,wrap); ta.focus(); editBtn.textContent=t('files.preview');
  };
  editBtn.addEventListener('click',()=>{ editing=!editing; if(editing) showEditor(); else showPreview(); });
  showPreview();
}
// HTML: sandboxed iframe preview by default, plain-text editor on toggle (no WYSIWYG — the
// dashboard stays zero-dependency, no editor library is loaded).
function renderFilesHtml(box,actions,relPath,content){
  let editing=false;
  const editBtn=el('button','btn',t('files.edit'));
  actions.append(editBtn);
  const body=el('div','files-body-col');
  box.append(body);
  const showPreview=()=>{
    body.innerHTML='';
    const frame=document.createElement('iframe');
    frame.className='files-iframe'; frame.setAttribute('sandbox',''); frame.srcdoc=content;
    body.append(frame); editBtn.textContent=t('files.edit');
  };
  const showEditor=()=>{
    body.innerHTML='';
    const {wrap,textarea:ta}=filesCodeEditor(content,'html',(v)=>{ content=v; filesOpenDirty=true; });
    const saveBtn=el('button','btn primary',t('files.save')); saveBtn.type='button'; saveBtn.addEventListener('click',()=>filesSave(relPath,content,actions));
    const tb=el('div','files-md-toolbar'); tb.append(saveBtn,filesDiscardBtn(relPath));
    body.append(tb,wrap); ta.focus(); editBtn.textContent=t('files.preview');
  };
  editBtn.addEventListener('click',()=>{ editing=!editing; if(editing) showEditor(); else showPreview(); });
  showPreview();
}
// Anything else that reads as text: a plain monospace editor, editable straight away.
function renderFilesText(box,actions,relPath,content){
  const {wrap,textarea:ta}=filesCodeEditor(content,filesHlLang(filesExt(relPath)),()=>{ filesOpenDirty=true; });
  const saveBtn=el('button','btn primary',t('files.save')); saveBtn.type='button';
  saveBtn.addEventListener('click',()=>filesSave(relPath,ta.value,actions));
  actions.append(saveBtn,filesDiscardBtn(relPath));
  box.append(wrap); ta.focus();
}
// "+ File"/"+ Folder" open the same inline form (never a native prompt()/alert() — those block the
// whole tab, including our own SSE connection, until dismissed).
let filesCreateKind='file';
function openFilesCreateForm(kind){
  filesCreateKind=kind;
  const form=$('#filesCreateForm'); if(!form) return;
  const input=$('#filesCreateInput');
  input.placeholder = kind==='dir' ? t('files.newFolderPrompt') : t('files.newFilePrompt');
  input.value='';
  const target=$('#filesCreateTarget'); if(target) target.textContent=t('files.creatingIn',{path:filesSelectedDir||t('files.projectRoot')});
  const err=$('#filesCreateError'); if(err) err.hidden=true;
  form.hidden=false; form.classList.add('is-open');
  input.focus();
}
function closeFilesCreateForm(){
  const form=$('#filesCreateForm'); if(!form) return;
  form.hidden=true; form.classList.remove('is-open');
}
async function submitFilesCreate(){
  const input=$('#filesCreateInput'); const err=$('#filesCreateError');
  const name=(input.value||'').trim();
  if(!name){ if(err){ err.textContent=t('backlog.addTitleRequired'); err.hidden=false; } return; }
  const rel=(filesSelectedDir?filesSelectedDir+'/':'')+name.replace(/^\/+/,'');
  const kind=filesCreateKind;
  const endpoint = kind==='dir' ? '/api/files/mkdir' : '/api/files/write';
  const payload = kind==='dir' ? {path:rel} : {path:rel,content:''};
  const r=await fetch(withProject(endpoint),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){ if(err){ err.textContent=d.error||t('files.saveError'); err.hidden=false; } return; }
  closeFilesCreateForm();
  await loadFilesTree();
  if(kind!=='dir') openFilesFile(rel);
}

// ---- Bloc note (Sous-projet C, Task 2) ----------------------------------------------------------
// One freeform Markdown scratchpad per project, stored at .spectoflow/notes.md — reuses the exact
// same files.read/files.write ops (and their /api/files/read|write routes) the File Explorer already
// drives, and the exact same filesCodeEditor() backdrop+textarea component the Markdown file editor
// there uses (langKey:'markdown', matching renderFilesMd's own call). No parallel persistence path.
// The path is relative to the PROJECT ROOT (same convention as every other /api/files/* call — see
// files.js's safePath()), so '.spectoflow/notes.md' is what actually lands inside .spectoflow/.
const NOTES_PATH = '.spectoflow/notes.md';
let notesLoaded = false, notesSaveTimer = null;
// Only the FIRST activation fetches (mirrors renderFiles()'s own "fetch once" guard) — a full SSE
// reload must never yank a note out from under an in-progress, not-yet-saved edit.
function renderNotes(){
  if(activeTab!=='notes' || notesLoaded) return;
  notesLoaded = true;
  loadNotes();
}
async function loadNotes(){
  const box=$('#notesEditor'); if(!box) return;
  box.innerHTML=''; box.append(el('div','files-empty',t('drawer.loading')));
  let content='';
  try{
    const r=await fetch(withProject('/api/files/read?'+new URLSearchParams({path:NOTES_PATH})));
    const d=await r.json().catch(()=>({}));
    // "Not found." just means no note has ever been saved yet — an empty scratchpad, not an error.
    if(r.ok) content=d.content||'';
    else if(d.error && d.error!=='Not found.') throw new Error(d.error);
  }catch(err){ notesSetStatus('error'); }
  box.innerHTML='';
  const {wrap}=filesCodeEditor(content,'markdown',(v)=>notesScheduleSave(v));
  box.append(wrap);
}
// A scratchpad should feel like it's always saved, not like a form to submit — every keystroke
// (debounced) writes straight through files.write, no explicit Save button. 700ms: a bit longer than
// the 400ms generic settings debounce (saveSetting()), since this carries larger free text on every
// keystroke rather than one small settings patch, but still short enough that a reload moments after
// typing never loses more than a fraction of a second of work.
function notesScheduleSave(content){
  notesSetStatus('saving');
  clearTimeout(notesSaveTimer);
  notesSaveTimer=setTimeout(()=>notesSave(content),700);
}
async function notesSave(content){
  try{
    const r=await fetch(withProject('/api/files/write'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:NOTES_PATH,content})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    notesSetStatus('saved');
  }catch(err){ notesSetStatus('error'); }
}
// Small, unobtrusive status label next to the note — mirrors the Files tab's own tip pattern
// (files.saved/files.saveError) rather than inventing a new toast/notification system.
function notesSetStatus(state){
  const tip=$('#notesStatus'); if(!tip) return;
  if(state==='saving'){ tip.textContent=t('notes.saving'); tip.className='note-status is-saving'; }
  else if(state==='saved'){
    tip.textContent=t('files.saved'); tip.className='note-status is-saved';
    setTimeout(()=>{ if(tip.classList.contains('is-saved')) tip.textContent=''; },1500);
  } else { tip.textContent=t('files.saveError'); tip.className='note-status is-error'; }
}

// ---- Second brain ------------------------------------------------------------------------------
// Two memories on one page, one renderer. "user": what spectoflow has learned about the user —
// ~/.spectoflow/brain.md, shared by all their projects, NOT this project's, so it is fetched on its own
// (/api/brain) and hidden online; the hub pushes a 'brain' SSE event whenever that file changes, whoever
// wrote it (this page, an agent through `spectoflow mcp`, a `::spectoflow learn` run line). "project":
// facts about this project — .spectoflow/memory.md, committed; a write to it (page, agent, git) is an
// ordinary 'change' event, and load() refetches it.
const BRAIN_SOFT_LIMIT=60;
const MEMORIES={
  user:{ api:'/api/brain', cats:['profile','preferences','workflow','avoid'], other:'project', empty:'brain.empty', dup:'brain.duplicate',
    path:(d)=>t('brain.path',{path:d.path||'~/.spectoflow/brain.md'}),
    setAuto:(v)=>memCall('POST','/api/brain/settings',{autoAdd:v}) },
  project:{ api:'/api/memory', cats:['project','conventions','pitfalls','glossary','constraints'], other:'user', empty:'brain.projectEmpty', dup:'brain.projectDuplicate',
    path:(d)=>t('brain.projectPath',{path:d.path||'.spectoflow/memory.md'}),
    setAuto:(v)=>{ if(P&&P.config) P.config.memoryAutoAdd=v; return memCall('POST','/api/settings',{memoryAutoAdd:v}); } },
};
Object.values(MEMORIES).forEach(m=>{ m.data=null; m.error=null; m.actionError=null; });
const memSection=(key)=>document.querySelector(`[data-memory="${key}"]`);
const memUrl=(key,id,suffix)=>`${MEMORIES[key].api}/${encodeURIComponent(id)}${suffix||''}`;
async function loadMemory(key){
  const m=MEMORIES[key];
  if(key==='user' && REMOTE) return;
  try{
    const r=await fetch(withProject(m.api));
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    m.data=d; m.error=null;
  }catch(err){ m.error=err.message||'error'; }
  renderBrain();
}
function loadBrain(){ return loadMemory('user'); }
async function memCall(method,url,body){
  flash();
  const r=await fetch(withProject(url),{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||t('brain.error'));
  return d;
}
// A re-render (SSE tick, another tab's write) must never wipe what the user is typing or picking.
function brainIsEditing(){
  const a=document.activeElement;
  return !!(a && ['INPUT','TEXTAREA','SELECT'].includes(a.tagName) && a.closest('.mem-grid, .mem-pending'));
}
function renderBrain(){
  const badge=$('#brainBadge');
  const pendingN=Object.entries(MEMORIES).reduce((n,[k,m])=> n+((m.data && !(k==='user'&&REMOTE)) ? m.data.pending.length : 0),0);
  if(badge){ if(badge.textContent!==String(pendingN)) badge.textContent=pendingN; badge.hidden=pendingN===0; }
  if(activeTab!=='brain' || brainIsEditing()) return;
  Object.keys(MEMORIES).forEach(renderMemory);
}
function renderMemory(key){
  const m=MEMORIES[key], sec=memSection(key); if(!sec) return;
  sec.hidden = key==='user' && REMOTE;
  if(sec.hidden) return;
  const grid=sec.querySelector('.mem-grid');
  if(m.error && !m.data){ grid.innerHTML=''; grid.append(el('div','empty',t('brain.error'))); return; }
  if(!m.data){ grid.innerHTML=''; grid.append(el('div','empty',t('drawer.loading'))); return; }
  const d=m.data;
  sec.querySelector('.mem-count').textContent=d.entries.length;
  sec.querySelector('.mem-auto').checked=!!d.autoAdd;
  sec.querySelector('.mem-auto-hint').textContent=d.autoAdd ? t('brain.autoAddOn') : t('brain.autoAddOff');
  const agents=sec.querySelector('.mem-agents'); if(agents) renderBrainAgents(agents, d.agents||[]);
  const notice=sec.querySelector('.mem-notice');
  const noticeText=m.actionError || (d.entries.length>BRAIN_SOFT_LIMIT ? t('brain.tooMany',{n:d.entries.length}) : '');
  notice.hidden=!noticeText; notice.textContent=noticeText;
  notice.classList.toggle('is-error',!!m.actionError);
  renderMemoryPending(key, sec.querySelector('.mem-pending'), d.pending);
  grid.innerHTML='';
  if(!d.entries.length && !d.pending.length) grid.append(el('div','brain-empty',t(m.empty)));
  moveHelpDone=false;
  m.cats.forEach(cat=> grid.append(memoryCard(key, cat, d.entries.filter(e=>e.category===cat))));
  sec.querySelector('.mem-path').textContent=m.path(d);
}
function renderBrainAgents(box, agents){
  box.innerHTML='';
  if(!agents.length){ box.append(el('span','brain-agents-none',t('brain.noAgents'))); return; }
  box.append(el('span','brain-agents-label',t('brain.agents')));
  agents.forEach(a=>{
    const chip=el('span','brain-agent'+(a.wired?' is-wired':''), (a.wired?'● ':'○ ')+a.label);
    chip.title=a.wired?t('brain.agentWired'):t('brain.agentNotWired');
    box.append(chip);
  });
  if(agents.some(a=>!a.wired)){
    const hint=el('span','brain-agents-hint'); const parts=t('brain.setupHint').split('{cmd}');
    hint.append(parts[0]||'', el('code',null,'spectoflow brain setup'), parts[1]||'');
    box.append(hint);
  }
}
function brainMeta(e){
  const who=e.by==='agent' ? t('brain.byAgent') : e.by==='code' ? t('brain.byCode') : t('brain.byYou');
  return e.at ? `${who} · ${e.at}` : who;
}
// "Move to…": the agent picked the wrong memory. Lists the other memory's categories; local only (one of the
// two files is the user's personal brain), so never offered online.
function memoryMoveSelect(key, e){
  if(REMOTE) return null;
  const target=MEMORIES[key].other;
  const sel=el('select','brain-move'); sel.title=t('brain.moveHint');
  const ph=el('option',null,t('brain.moveTo')); ph.value=''; ph.selected=true; ph.disabled=true; sel.append(ph);
  const group=document.createElement('optgroup'); group.label=t(target==='user'?'brain.you':'brain.project');
  MEMORIES[target].cats.filter(c=>c!=='project').forEach(c=>{ const o=el('option',null,t('brain.cat.'+c)); o.value=c; group.append(o); });
  sel.append(group);
  sel.addEventListener('change',()=>{ const category=sel.value; sel.blur(); memAct(key,()=>memCall('POST','/api/memory/move',{from:key,id:e.id,category}),true); });
  return sel;
}
function renderMemoryPending(key, box, pending){
  box.innerHTML='';
  box.hidden=!pending.length; if(!pending.length) return;
  const head=el('div','brain-pending-head');
  head.append(helpAdd(el('h3','brain-pending-title',t('brain.toConfirm')),'brain.pending'));
  const all=el('button','btn primary',t('brain.confirmAll'));
  all.addEventListener('click',async()=>{ all.disabled=true; try{ for(const e of pending) await memCall('POST',memUrl(key,e.id,'/confirm'),{}); }catch(err){} loadMemory(key); });
  head.append(all); box.append(head);
  pending.forEach(e=>{
    const row=el('div','brain-row is-pending');
    row.append(el('span','brain-cat-chip',t('brain.cat.'+e.category)));
    const txt=el('div','brain-text',e.text); row.append(txt);
    row.append(el('div','brain-meta',brainMeta(e)));
    const acts=el('div','brain-actions');
    const ok=el('button','btn primary',t('brain.confirm')); ok.addEventListener('click',()=>memAct(key,()=>memCall('POST',memUrl(key,e.id,'/confirm'),{})));
    const ed=el('button','btn',t('action.edit')); ed.addEventListener('click',()=>memEdit(key,e,txt));
    const no=el('button','btn danger',t('brain.reject')); no.addEventListener('click',()=>memAct(key,()=>memCall('DELETE',memUrl(key,e.id))));
    acts.append(ok,ed,no);
    const mv=memoryMoveSelect(key,e); if(mv) acts.append(mv);
    row.append(acts);
    box.append(row);
  });
}
let moveHelpDone=false;
function memoryCard(key, cat, entries){
  const m=MEMORIES[key];
  const card=el('div','brain-card');
  const head=el('div','brain-card-head');
  head.append(helpAdd(el('h3','brain-card-title',t('brain.cat.'+cat)),'brain.cat.'+cat), el('span','count',String(entries.length)));
  card.append(head, el('p','brain-card-hint',t('brain.catHint.'+cat)));
  const list=el('div','brain-list');
  if(!entries.length) list.append(el('div','empty brain-card-empty',t('brain.catEmpty')));
  entries.forEach(e=>{
    const row=el('div','brain-row'+(e.by==='agent'?' from-agent':''));
    const txt=el('div','brain-text',e.text); row.append(txt);
    const foot=el('div','brain-row-foot');
    foot.append(el('span','brain-meta',brainMeta(e)));
    const acts=el('span','brain-actions');
    const ed=el('button','btn btn-xs',t('action.edit')); ed.addEventListener('click',()=>memEdit(key,e,txt));
    const del=el('button','btn btn-xs danger',t('action.delete')); del.addEventListener('click',()=>memAct(key,()=>memCall('DELETE',memUrl(key,e.id))));
    acts.append(ed,del);
    const mv=memoryMoveSelect(key,e); if(mv){ acts.append(mv); if(!moveHelpDone){ moveHelpDone=true; helpAdd(acts,'brain.move'); } } // one "?" for all the Move to… menus of a memory
    foot.append(acts); row.append(foot);
    list.append(row);
  });
  card.append(list);
  const add=el('form','brain-add');
  const input=el('input','brain-add-input'); input.type='text'; input.maxLength=500; input.placeholder=t('brain.addPlaceholder');
  const btn=el('button','btn',t('action.add')); btn.type='submit';
  const err=el('div','brain-add-error'); err.hidden=true;
  add.append(input,btn,err);
  add.addEventListener('submit',async(ev)=>{
    ev.preventDefault();
    const text=input.value.trim(); if(!text){ input.focus(); return; }
    btn.disabled=true; err.hidden=true;
    try{
      const r=await memCall('POST',m.api,{category:cat,text});
      input.value=''; input.blur();
      if(r.duplicate){ err.textContent=t(m.dup); err.hidden=false; }
    }catch(e){ err.textContent=e.message; err.hidden=false; }
    btn.disabled=false; loadMemory(key);
  });
  card.append(add);
  return card;
}
async function memAct(key, fn, both){
  try{ await fn(); MEMORIES[key].actionError=null; }catch(err){ MEMORIES[key].actionError=err.message; }
  loadMemory(key); if(both) loadMemory(MEMORIES[key].other);
}
// Inline edit, same interaction as the Attention tab: blur or Ctrl/Cmd+Enter saves, Escape cancels.
function memEdit(key, e, txtNode){
  const ta=el('textarea','brain-edit'); ta.value=e.text; ta.maxLength=500; txtNode.replaceWith(ta); ta.focus();
  let done=false;
  const finish=async(save)=>{
    if(done) return; done=true;
    const v=ta.value.trim();
    ta.blur();
    if(save && v && v!==e.text) await memAct(key,()=>memCall('PATCH',memUrl(key,e.id),{text:v}));
    else renderBrain();
  };
  ta.addEventListener('blur',()=>finish(true));
  ta.addEventListener('keydown',ev=>{
    if((ev.metaKey||ev.ctrlKey)&&ev.key==='Enter'){ ev.preventDefault(); finish(true); }
    if(ev.key==='Escape'){ ev.preventDefault(); finish(false); }
  });
}

// ---- Daily meeting (Sous-projet C, Task 3) ------------------------------------------------------
// One dated Markdown note per day, .spectoflow/meetings/<date>.md. MANUAL editing reuses the exact
// same files.read/files.write ops + filesCodeEditor() component as Bloc note above (700ms debounced
// autosave, "Not found." treated as an empty editor). GENERATE is the new half: POST
// /api/meeting/generate spawns the active agent (same run-start/run-end/change SSE shape as
// chat.summarize — see updateChatBusyUI() above, which already disables #meetingGenBtn and drives
// #meetingRunStatus for free) and writes straight into the SAME file this tab already reads/writes,
// so a generated note lands in the editor exactly like a manual edit would.
// "Today" is always the SERVER's local date (P.todayDate, from GET /api/project — see meeting.js's
// todayLocal()), never the browser's: this is a single-writer local tool and the filename itself must
// be unambiguous, so a viewer's own time zone must never decide which file "today" resolves to.
let meetingHistoryLoaded=false, meetingSelectedDate=null, meetingEditorDate=null, meetingAwaitingGen=false, meetingSaveTimer=null;
function meetingFilePath(date){ return '.spectoflow/meetings/'+date+'.md'; }
function meetingToday(){ return (P && P.todayDate) || new Date().toISOString().slice(0,10); } // fallback only until the first /api/project response lands
// Reuses files.tree (already fetched by the Files tab for the same project) rather than a new
// meeting.list op — the .spectoflow/meetings/<date>.md files are already ordinary nodes in that tree
// (files.js's buildTree() only denies .git/node_modules), so the dated history is derived client-side
// from data this tab needs to fetch anyway.
function meetingDatesFromTree(tree){
  const dot=(tree||[]).find(n=>n.name==='.spectoflow'&&n.type==='dir');
  const mtg=dot && (dot.children||[]).find(n=>n.name==='meetings'&&n.type==='dir');
  const kids=mtg ? (mtg.children||[]) : [];
  return kids.filter(n=>n.type==='file'&&/^\d{4}-\d{2}-\d{2}\.md$/.test(n.name)).map(n=>n.name.slice(0,-3)).sort().reverse(); // newest first
}
// Only the FIRST activation fetches the tree (mirrors renderNotes()'s own "fetch once" guard) — an
// unrelated SSE reload must never re-walk the tree out from under the viewer mid-browse. The editor
// itself is reloaded separately, keyed off the selected date (see renderMeeting() below).
function renderMeeting(){
  if(activeTab!=='meeting') return;
  if(!meetingSelectedDate) meetingSelectedDate=meetingToday();
  if(!meetingHistoryLoaded){ meetingHistoryLoaded=true; loadMeetingHistory(); }
  if(meetingEditorDate!==meetingSelectedDate) loadMeetingEditor(meetingSelectedDate);
  // A generate run just finished (run-end already flipped sseBusy off, by the time the debounced
  // 'change' reload that follows it reaches render()) — force a refetch even though the date itself
  // didn't change, so the generated content actually appears.
  if(meetingAwaitingGen && !sseBusy){ meetingAwaitingGen=false; loadMeetingEditor(meetingSelectedDate,true); loadMeetingHistory(); }
  meetingSyncHistoryHighlight(); // cheap DOM-only sync — must run every tick, not just after a (network) history refetch
  meetingRenderToolbar();
}
async function loadMeetingHistory(){
  const box=$('#meetingHistory'); if(!box) return;
  let dates=[];
  try{
    const r=await fetch(withProject('/api/files/tree'));
    const d=await r.json().catch(()=>({}));
    if(r.ok) dates=meetingDatesFromTree(d.tree);
  }catch(err){ /* history is best-effort — an empty list still leaves today selectable/creatable */ }
  const today=meetingToday();
  const all=[today,...dates.filter(x=>x!==today)]; // today is always selectable/creatable, even with zero history yet
  box.innerHTML='';
  all.forEach(date=>{
    const li=el('li',date===meetingSelectedDate?'is-active':'', date===today?(date+' · '+t('meeting.today')):date);
    li.dataset.date=date;
    li.addEventListener('click',()=>{ if(date===meetingSelectedDate) return; meetingSelectedDate=date; renderMeeting(); });
    box.append(li);
  });
}
// Just clicking a different history row changes meetingSelectedDate without re-fetching the tree (no
// network round-trip needed to know which row is now selected) — so the "is-active" class has to be
// re-synced from existing DOM rows on every renderMeeting() tick, not only when loadMeetingHistory()
// itself (re)builds the list.
function meetingSyncHistoryHighlight(){
  const box=$('#meetingHistory'); if(!box) return;
  box.querySelectorAll('li').forEach(li=>li.classList.toggle('is-active',li.dataset.date===meetingSelectedDate));
}
async function loadMeetingEditor(date,force){
  if(!force && meetingEditorDate===date) return;
  const box=$('#meetingEditor'); if(!box) return;
  meetingEditorDate=date;
  box.innerHTML=''; box.append(el('div','files-empty',t('drawer.loading')));
  let content='';
  try{
    const r=await fetch(withProject('/api/files/read?'+new URLSearchParams({path:meetingFilePath(date)})));
    const d=await r.json().catch(()=>({}));
    // "Not found." just means no entry has been written for this date yet — an empty editor, not an error.
    if(r.ok) content=d.content||'';
    else if(d.error && d.error!=='Not found.') throw new Error(d.error);
  }catch(err){ meetingSetStatus('error'); }
  if(meetingSelectedDate!==date) return; // the viewer switched dates while this fetch was in flight
  box.innerHTML='';
  const {wrap}=filesCodeEditor(content,'markdown',(v)=>meetingScheduleSave(date,v));
  box.append(wrap);
  meetingRenderToolbar();
}
function meetingScheduleSave(date,content){
  meetingSetStatus('saving');
  clearTimeout(meetingSaveTimer);
  meetingSaveTimer=setTimeout(()=>meetingSave(date,content),700);
}
async function meetingSave(date,content){
  try{
    const r=await fetch(withProject('/api/files/write'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:meetingFilePath(date),content})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.error||'error');
    meetingSetStatus('saved');
  }catch(err){ meetingSetStatus('error'); }
}
// Reuses the Files tab's own neutral tip classes/copy (files.saved/files.saveError) — this panel is a
// journal/report, not a post-it, so Notes' own themed .note-status treatment doesn't belong here.
function meetingSetStatus(state){
  const tip=$('#meetingStatus'); if(!tip) return;
  if(state==='saving'){ tip.textContent=t('notes.saving'); tip.className='files-saved-tip'; }
  else if(state==='saved'){
    tip.textContent=t('files.saved'); tip.className='files-saved-tip';
    setTimeout(()=>{ if(tip.textContent===t('files.saved')) tip.textContent=''; },1500);
  } else { tip.textContent=t('files.saveError'); tip.className='files-error-tip'; }
}
function meetingRenderToolbar(){
  const dateEl=$('#meetingDate'); if(dateEl) dateEl.textContent=meetingSelectedDate||'';
  const isToday=meetingSelectedDate===meetingToday();
  const genBtn=$('#meetingGenBtn'); if(genBtn) genBtn.hidden=!isToday; // Generate is offered for TODAY only — see report
  if(!isToday) meetingHideConfirm();
}
function meetingHasContent(){
  const ta=$('#meetingEditor .files-code-input');
  return !!(ta && ta.value.trim());
}
function meetingHideConfirm(){ const box=$('#meetingConfirm'); if(box) box.hidden=true; }
// Overwrite safety, no native confirm()/alert() (blocks the whole tab, including SSE): reuses this
// codebase's existing non-blocking "explicit second action" shape (see filesDiscardBtn's own comment
// above) — an inline bar with its own Cancel/Generate-anyway buttons, shown only when the date being
// generated already has non-empty content, instead of a native dialog.
function meetingGenerateClick(){
  if(isChatBusy()) return;
  if(meetingHasContent()){ const box=$('#meetingConfirm'); if(box) box.hidden=false; return; }
  doMeetingGenerate();
}
async function doMeetingGenerate(){
  meetingAwaitingGen=true;
  const agentEl=$('#tabRunAgent')||$('#runAgent');
  try{
    const r=await fetch(withProject('/api/meeting/generate'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({agent:agentEl?agentEl.value:undefined,date:meetingSelectedDate})});
    if(!r.ok){
      // The op threw before ever spawning (e.g. "No runner configured…") — no run-start/run-end SSE
      // pair will ever arrive to clear this, so surface the error and reset the flag right here.
      meetingAwaitingGen=false;
      const d=await r.json().catch(()=>({}));
      const tip=$('#meetingStatus'); if(tip){ tip.textContent=d.error||t('files.saveError'); tip.className='files-error-tip'; }
    }
  }catch(err){ meetingAwaitingGen=false; meetingSetStatus('error'); }
}

// ---- "Your turn" (D95b): what a person needs to validate a task the agent finished ---------------------------------
// project.read carries `validation[id]` for every task in "to validate" (lib/validate.js): why it waits, what was done, what to check
// (the REQ ids of the title resolved to the spec), how. Two answers: Validate (-> done) or Send back (-> to do, with a comment the agent reads).
const valErr={}, valDraft={}; let valBusy=null;
const valInfo=(id)=> ((P&&P.validation)||{})[id]||null;
async function valCall(id,decision,comment){
  flash();
  const r=await fetch(withProject('/api/task/'+encodeURIComponent(id)+'/validate'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision,comment})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||t('val.error'));
  return d;
}
function valAnswer(id,decision,comment){
  valBusy=id; delete valErr[id];
  if(openTaskId===id) openDrawer(id,true);
  return valCall(id,decision,comment).then(()=>{ valBusy=null; delete valDraft[id]; if(openTaskId===id) closeDrawer(); },(err)=>{ valBusy=null; valErr[id]=err.message; if(openTaskId===id) openDrawer(id,true); });
}
function valBlock(label,node){ const b=el('div','val-block'); b.append(el('div','val-label',label),node); return b; }
function yourTurn(task){
  const id=task.id, info=valInfo(id)||{};
  const sec=el('div','d-section val-turn'); sec.append(helpAdd(el('div','d-label',t('val.title')),'board.validate'));
  const mode=(P&&P.config&&P.config.mode)||(info.why&&info.why.mode)||'semi';
  sec.append(valBlock(t('val.why'),el('p','val-text',t('val.why.mode',{mode}))));
  // what was done: the agent's own note when it moved the task to "to validate"
  const doneBox=el('div','val-done');
  if(info.done&&info.done.note){ doneBox.append(el('p','val-text',info.done.note)); if(info.done.by) doneBox.append(el('span','val-by',t('val.done.by',{who:fvAgentLabel(info.done.by)}))); }
  else doneBox.append(el('p','val-text val-none',t('val.done.none')));
  sec.append(valBlock(t('val.done'),doneBox));
  // what to check: the requirements the title names, with their scenarios - else the title itself
  const chk=el('div','val-check');
  const reqs=info.check||[];
  if(reqs.length){
    reqs.forEach(r=>{
      const row=el('div','val-req'); row.append(el('span','val-reqid',r.id),el('span','val-text',r.requirement));
      chk.append(row);
      if((r.scenarios||[]).length){ const ul=el('ul','val-scen'); r.scenarios.forEach(x=>ul.append(el('li',null,x))); chk.append(ul); }
    });
    if(info.spec) chk.append(el('span','val-by',t('val.check.spec',{spec:info.spec})));
  } else chk.append(el('p','val-text',t('val.check.fallback',{title:task.title})));
  sec.append(valBlock(t('val.check'),chk));
  // how: the project card's Run / Test lines
  const how=el('div','val-how');
  const h=info.how||{};
  if(h.run) how.append(el('p','val-text',t('val.how.run',{cmd:h.run})));
  if(h.test) how.append(el('p','val-text',t('val.how.test',{cmd:h.test})));
  if(!h.run&&!h.test) how.append(el('p','val-text',t('val.how.generic')));
  sec.append(valBlock(t('val.how'),how));
  if(valErr[id]) sec.append(el('div','iso-error',valErr[id]));
  const busy=valBusy===id;
  const box=el('div','c-box val-reject');
  const ta=el('textarea'); ta.placeholder=t('val.reject.placeholder'); ta.value=valDraft[id]||''; ta.disabled=busy;
  ta.addEventListener('input',()=>{ valDraft[id]=ta.value; });
  // The two answers live in the panel's sticky footer (always in reach, however long the page above is); the comment box stays here.
  const row=el('div','c-actions val-actions');
  const ok=el('button','btn primary',t('val.validate')); ok.type='button'; ok.title=t('val.validate.hint'); ok.disabled=busy;
  ok.addEventListener('click',()=>valAnswer(id,'validate',(valDraft[id]||'').trim()));
  const back=el('button','btn danger',t('val.reject')); back.type='button'; back.title=t('val.reject.hint'); back.disabled=busy;
  back.addEventListener('click',()=>{ const v=(valDraft[id]||'').trim(); if(!v){ valErr[id]=t('val.reject.need'); if(openTaskId===id) openDrawer(id,true); const x=document.querySelector('.val-reject textarea'); if(x) x.focus(); return; } valAnswer(id,'reject',v); });
  row.append(ok,back); box.append(ta);
  box.append(el('div','empty',t('val.reject.hint')));
  sec.append(box);
  return {sec,foot:row};
}
// The Board's banner: tasks wait for the user, here is where and what to do.
let filterByBar=false; // the "To validate" filter was set by the banner's button: cleared with the last task to validate
function renderValidateBar(){
  const slot=document.getElementById('validateBar'); if(!slot||!P) return;
  const wait=allTasks().filter(x=>x.status==='to_validate');
  if(!wait.length&&filterByBar){ filterByBar=false; if(filter.status==='to_validate'){ filter.status='all'; renderBoard(); } }
  const twin=document.createElement('div');
  if(wait.length){
    const box=el('div','validate-bar'); box.setAttribute('role','status');
    box.append(el('span','validate-ic','✓'),helpAdd(el('p','validate-text',wait.length===1?t('val.banner.one'):t('val.banner',{n:wait.length})),'board.validate'));
    const go=el('button','btn primary validate-go',t(wait.length===1?'val.banner.goOne':'val.banner.go')); go.type='button';
    go.addEventListener('click',()=>{
      // the list as it is NOW: patchKids keeps this button across refreshes, a list captured at render time would reopen a task already validated
      const now=allTasks().filter(x=>x.status==='to_validate'); if(!now.length) return;
      filter.status='to_validate'; filter.q=''; filterByBar=true; const q=$('#search'); if(q) q.value=''; renderBoard(); openDrawer(now[0].id);
    });
    box.append(go); twin.append(box);
  }
  patchKids(slot,twin);
  const show=wait.length>0;
  if(slot.hidden===show) slot.hidden=!show;
}

// A task's history (D94): one entry per change of status, kept in the plan as `- log:` lines — when, from → to, who, the one-line comment
// ("what was done" / "what to check"). Oldest first, the last one marked.
function taskHistory(task){
  const sec=el('div','d-section'); sec.append(el('div','d-label',t('task.history')));
  const hist=task.history||[];
  if(!hist.length){ sec.append(el('div','empty',t('task.history.empty'))); return sec; }
  const ol=el('ol','tl');
  hist.forEach((h,i)=>{
    const li=el('li','tl-item'+(i===hist.length-1?' is-last':''));
    li.append(el('span','tl-dot'));
    const body=el('div','tl-body');
    const top=el('div','tl-top');
    const d=new Date(String(h.at).replace(' ','T'));
    top.append(el('span','tl-when',isNaN(d)?h.at:d.toLocaleString(currentLang,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})));
    const mv=el('span','tl-move');
    mv.append(el('span','chip s-'+normalizeStatusId(h.from),STATUS[normalizeStatusId(h.from)]||h.from),document.createTextNode(' → '),el('span','chip s-'+normalizeStatusId(h.to),STATUS[normalizeStatusId(h.to)]||h.to));
    top.append(mv);
    if(h.by) top.append(el('span','tl-by',t('task.history.by',{who:fvAgentLabel(h.by)})));
    body.append(top);
    if(h.note) body.append(el('p','tl-note',h.note));
    li.append(body); ol.append(li);
  });
  sec.append(ol); return sec;
}
const normalizeStatusId=(v)=>SpectoStats.normalizeStatus(v);

let lastTaskSig='';
function openDrawer(id,keep){
  // named `task`, not `t` — `t` is the global translation function (see i18n.js) and this whole
  // function calls it repeatedly below; shadowing it with a task variable would break every call.
  const task=allTasks().find(x=>x.id===id); if(!task) return;
  // A live refresh that changes nothing this drawer shows must not rebuild it (scroll, focus, a half-typed comment, a hover).
  const sig=JSON.stringify([task,runtimeTests(id),isoState(id),isoDiffs[id]||null,isoErrors[id]||null,isoDraft[id]||null,valInfo(id),valErr[id]||null,valDraft[id]||null,valBusy===id,P&&P.config&&P.config.mode]);
  if(keep&&openTaskId===id&&sig===lastTaskSig&&SpectoDrawer.isOpen()) return;
  lastTaskSig=sig;
  openTaskId=id; if(!keep){ openStepId=null; wfPopStep=null; }
  if(!keep && taskFromPath()!==id) history.pushState(null,'',projectPath('/'+activeTab+'/'+encodeURIComponent(id)));
  const b=SpectoDrawer.body(); const prev=keep?SpectoDrawer.scrollTop():0;
  // A re-render (any SSE tick) must not steal the feedback being typed: remember focus and caret.
  const focusBox=document.activeElement&&document.activeElement.closest&&document.activeElement.closest('.iso-feedback, .val-reject');
  const focused=focusBox ? document.activeElement : null; const focusCls=focusBox&&focusBox.classList.contains('val-reject') ? '.val-reject' : '.iso-feedback';
  const caret=focused?[focused.selectionStart,focused.selectionEnd]:null;
  b.innerHTML='';
  const st=normalizeStatusId(task.status);
  SpectoDrawer.header({eyebrow:task.id+' · '+(task.level||'standard')+' · '+task.file,title:task.title,chips:[el('span','chip s-'+st,STATUS[st]||task.status)]});
  let foot=null;
  if(task.status==='to_validate'){ const yt=yourTurn(task); b.append(yt.sec); foot=yt.foot; } // why it waits, what was done, what to check, how - and the two answers (D95b)
  const sSec=el('div','d-section'); sSec.append(el('div','d-label',t('task.status')));
  const sr=el('div','status-row');
  Object.keys(STATUS).forEach(k=>{
    const btn=el('button','status-btn'+(task.status===k?' active':''),STATUS[k]);
    btn.type='button';
    if(task.status===k) btn.style.background=cssv('--s-'+k);
    btn.addEventListener('click',()=>patchTask(id,{status:k}));
    sr.append(btn);
  });
  sSec.append(sr); b.append(sSec);
  // Who is on it right now (the agent, its model, the persona and skill of the step) while a run works on this task.
  if(task.status==='in_progress'){
    const a=fvActivity();
    if(a&&a.active&&a.current&&(!a.task||a.task===task.id)){
      const w=fvWho(a.current.by||a.by,a.current.id,'who'); if(w){ const sec=el('div','d-section'); sec.append(el('div','d-label',t('task.working')),w); b.append(sec); }
    }
  }
  renderIsolation(b,task);

  const tr=runtimeTests(id);
  if(tr){ const ts=el('div','d-section'); ts.append(el('div','d-label',t('task.tests')));
    ts.append(el('div','d-text', tr.failed?t('task.failingPassing',{f:tr.failed,p:tr.passed||0}):t('task.passing',{n:tr.passed||0}))); b.append(ts); }

  b.append(taskHistory(task));
  const cSec=el('div','d-section'); cSec.append(el('div','d-label',t('task.comments')));
  const list=el('div','comments');
  (task.comments||[]).forEach(cm=> list.append(el('div','comment',cm)));
  if(!(task.comments||[]).length) list.append(el('div','empty',t('task.noComments')));
  cSec.append(list);
  const box=el('div','c-box'); const ta=el('textarea'); ta.placeholder=t('task.addCommentPlaceholder'); ta.setAttribute('aria-label',t('task.comments'));
  const actions=el('div','c-actions');
  const add=el('button','btn',t('action.add')); const an=el('button','btn primary',t('action.addToAnalyze'));
  add.addEventListener('click',()=>{ if(ta.value.trim())addComment(id,ta.value.trim(),'note'); });
  an.addEventListener('click',()=>{ if(ta.value.trim())addComment(id,ta.value.trim(),'analyze'); });
  actions.append(add,an); box.append(ta,actions);
  box.append(el('div','empty',t('task.toAnalyzeHint')));
  cSec.append(box); b.append(cSec);
  SpectoDrawer.footer(foot);
  SpectoDrawer.open();
  if(keep) SpectoDrawer.scrollTop(prev);
  if(caret){ const ta=b.querySelector(focusCls+' textarea'); if(ta){ ta.focus(); ta.setSelectionRange(caret[0],caret[1]); } }
}
// ---- Isolated work (D79) -------------------------------------------------------------------------
// A task worked on in its own git worktree: the agent's change stays off the user's working tree until
// they review the diff and merge it, open a pull request, send feedback, or discard it. State comes from
// runtime.worktrees (P.runtime); the diff is fetched on demand and kept until the run changes. Merge and pull
// request are local only (the relay refuses them), so they aren't offered online.
const isoDiffs={}, isoDraft={}, isoErrors={};
let isoOpenPatch=null, isoArmed=null;
const isoState=(id)=> (P&&P.runtime&&P.runtime.worktrees||{})[id]||null;
const isoKey=(w)=> w ? `${w.runId}|${w.status}|${w.endedAt||''}` : '';
async function isoCall(id,action,body,method){
  flash();
  const r=await fetch(withProject('/api/task/'+encodeURIComponent(id)+'/isolate'+(action?'/'+action:'')),{method:method||'POST',headers:{'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body||{})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.error||t('iso.error'));
  return d;
}
// The outcome of an action shows after the next render: success arrives as a 'change' event; a refusal
// (a merge conflict, gh missing…) is kept per task until the next action.
function isoAct(id,btn,fn){
  btn.disabled=true; delete isoErrors[id];
  return fn().then(()=>{ delete isoDiffs[id]; },(err)=>{ isoErrors[id]=err.message; delete isoDiffs[id]; if(openTaskId===id) openDrawer(id,true); });
}
async function loadIsoDiff(id){
  const w=isoState(id), key=isoKey(w);
  try{ isoDiffs[id]={key, data:await isoCall(id,'diff',null,'GET')}; }
  catch(err){ isoDiffs[id]={key, error:err.message}; }
  if(openTaskId===id) openDrawer(id,true);
}
function renderIsoDiff(sec,id){
  const cached=isoDiffs[id];
  if(!cached){ sec.append(el('div','empty',t('drawer.loading'))); return null; }
  if(cached.error){ sec.append(el('div','iso-error',cached.error)); return null; }
  const d=cached.data;
  if(!d.files.length){ sec.append(el('div','empty',t('iso.noChanges'))); return d; }
  const files=el('div','iso-files');
  d.files.forEach(f=>{
    const row=el('div','iso-file');
    row.append(el('span','iso-path',f.path));
    const n=el('span','iso-count');
    if(f.added===null) n.textContent=t('iso.binary');
    else n.append(el('span','iso-plus','+'+f.added),' ',el('span','iso-minus','−'+f.removed));
    row.append(n); files.append(row);
  });
  sec.append(files);
  const open=isoOpenPatch===id;
  const toggle=el('button','btn btn-xs',open?t('iso.hideDiff'):t('iso.showDiff'));
  toggle.addEventListener('click',()=>{ isoOpenPatch=open?null:id; openDrawer(id,true); });
  sec.append(toggle);
  if(open){
    const wrap=el('div','iso-patch'), pre=el('pre');
    d.patch.split('\n').forEach(line=>{
      const cls=/^(\+\+\+|---)/.test(line)?'iso-l-meta':line[0]==='+'?'iso-l-add':line[0]==='-'?'iso-l-del':/^@@/.test(line)?'iso-l-hunk':/^diff --git/.test(line)?'iso-l-file':'';
      pre.append(el('span',cls,line+'\n'));
    });
    wrap.append(pre); sec.append(wrap);
    if(d.truncated) sec.append(el('div','empty',t('iso.truncated')));
  }
  return d;
}
function renderIsolation(b,task){
  if(!P.git) return;
  const id=task.id, w=isoState(id);
  const sec=el('div','d-section iso'); sec.append(el('div','d-label',t('iso.title')));
  b.append(sec);
  if(!w){
    sec.append(el('p','iso-hint',t('iso.hint')));
    if(isoErrors[id]) sec.append(el('div','iso-error',isoErrors[id]));
    const go=el('button','btn primary',t('iso.start'));
    go.addEventListener('click',()=>isoAct(id,go,()=>isoCall(id,'')));
    sec.append(go);
    return;
  }
  const head=el('div','iso-head');
  head.append(el('span','iso-status is-'+w.status,t('iso.status.'+w.status)), el('code','iso-branch',w.branch));
  sec.append(head);
  if(w.status==='running'){
    const recent=((P.runtime.messages)||[]).filter(m=>m.runId&&m.runId===w.runId&&m.kind!=='status'&&isJournalMessage(m)).slice(-4);
    if(recent.length){ const log=el('div','iso-log'); recent.forEach(m=>log.append(el('div','iso-log-line',m.text))); sec.append(log); }
    if(isoErrors[id]) sec.append(el('div','iso-error',isoErrors[id]));
    const stop=el('button','btn danger',t('chat.stop'));
    stop.addEventListener('click',()=>isoAct(id,stop,()=>isoCall(id,'stop')));
    sec.append(stop);
    return;
  }
  if(w.uncommitted) sec.append(el('p','iso-hint',t('iso.uncommitted',{n:w.uncommitted})));
  if(w.error) sec.append(el('div','iso-error',w.error));
  if(w.output){ const said=el('div','iso-said'); said.append(el('div','iso-said-label',t('iso.said')), el('div','iso-said-text',w.output)); sec.append(said); }
  if(w.prUrl){ const a=el('a','iso-pr',t('iso.prOpened')); a.href=w.prUrl; a.target='_blank'; a.rel='noopener noreferrer'; sec.append(a); }
  if(!isoDiffs[id] || isoDiffs[id].key!==isoKey(w)){ if(!isoDiffs[id] || !isoDiffs[id].loading){ isoDiffs[id]={key:isoKey(w),loading:true}; loadIsoDiff(id); } }
  const d=isoDiffs[id]&&!isoDiffs[id].loading ? renderIsoDiff(sec,id) : (sec.append(el('div','empty',t('drawer.loading'))), null);
  const acts=el('div','iso-actions');
  const hasChanges=!!(d&&d.files.length);
  if(!REMOTE && hasChanges){
    const merge=el('button','btn primary',t('iso.merge')); merge.title=t('iso.mergeHint');
    merge.addEventListener('click',()=>isoAct(id,merge,()=>isoCall(id,'merge')));
    acts.append(merge);
    if(d.pr&&d.pr.ok&&w.status!=='pr'){
      const pr=el('button','btn',t('iso.pr'));
      pr.addEventListener('click',()=>isoAct(id,pr,()=>isoCall(id,'pr').then(r=>{ if(r.url) window.open(r.url,'_blank','noopener'); })));
      acts.append(pr);
    }
  }
  // Online (D86): the team server opens the pull request itself, with the repository linked to this project.
  if(REMOTE && hasChanges && P && P.repo && P.repo.canPr && w.status!=='pr'){
    const pr=el('button','btn primary',t('iso.pr'));
    pr.addEventListener('click',()=>isoAct(id,pr,async()=>{
      flash();
      const r=await fetch(withProject('/api/repo/pull-request'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
      const d2=await r.json().catch(()=>({}));
      if(!r.ok) throw new Error(d2.error||t('iso.error'));
      if(d2.url) window.open(d2.url,'_blank','noopener');
    }));
    acts.append(pr);
  }
  // Discard asks for a second click within 4s; the armed state outlives re-renders.
  const armed=isoArmed&&isoArmed.id===id&&Date.now()<isoArmed.until;
  const discard=el('button','btn danger',armed?t('iso.discardConfirm'):t('iso.discard')); discard.title=t('iso.discardHint');
  discard.addEventListener('click',()=>{
    if(isoArmed&&isoArmed.id===id&&Date.now()<isoArmed.until){ isoArmed=null; isoAct(id,discard,()=>isoCall(id,'discard')); return; }
    isoArmed={id,until:Date.now()+4000}; discard.textContent=t('iso.discardConfirm');
    setTimeout(()=>{ if(isoArmed&&isoArmed.id===id&&Date.now()>=isoArmed.until){ isoArmed=null; if(openTaskId===id) openDrawer(id,true); } },4100);
  });
  acts.append(discard);
  sec.append(acts);
  if(!REMOTE && hasChanges && d.pr && !d.pr.ok && w.status!=='pr') sec.append(el('p','iso-hint',t('iso.prUnavailable',{reason:d.pr.reason})));
  if(isoErrors[id]) sec.append(el('div','iso-error',isoErrors[id]));
  const fb=el('div','c-box iso-feedback');
  const ta=el('textarea'); ta.placeholder=t('iso.feedbackPlaceholder'); ta.value=isoDraft[id]||'';
  ta.addEventListener('input',()=>{ isoDraft[id]=ta.value; });
  const send=el('button','btn',t('iso.feedback'));
  send.addEventListener('click',()=>{ const v=ta.value.trim(); if(!v){ ta.focus(); return; } isoAct(id,send,()=>isoCall(id,'feedback',{text:v}).then(()=>{ delete isoDraft[id]; })); });
  const row=el('div','c-actions'); row.append(send);
  fb.append(ta,row); sec.append(fb);
}
// The expand button carries both of its labels (the one shown depends on the mode); keep them in the viewer's language.
function drawerRelabel(){
  const ex=document.getElementById('drawerExpand'); if(!ex) return;
  ex.setAttribute('data-label-expand',t('drawer.expand')); ex.setAttribute('data-label-collapse',t('drawer.collapse'));
  SpectoDrawer.apply();
}
function closeDrawer(){ if(taskFromPath()) history.pushState(null,'',projectPath('/'+activeTab)); openTaskId=null; closeStepDrawer(); SpectoDrawer.close(); }
const cssv=(v)=> getComputedStyle(document.documentElement).getPropertyValue(v).trim()||'#888';

// tabs — activeTab is the single source of truth (persisted), so a click sets it and applies it,
// and render()'s SSE-driven re-render (triggered by the snapshot write / polling) re-applies it
// too instead of ever resetting to Board; this is what keeps a tab selected across a race with a
// 'change'/'message' event that lands right after a click.
// initial tab: the URL path wins (deep-link / refresh), else board — the persisted tab (config.json
// -> activeTab) is reconciled in once P.config is available, see syncSettingsFromServer().
let activeTab = tabFromPath() || 'board';
openTaskId = taskFromPath(); // deep-link straight to a task drawer
function applyActiveTab(){
  if(document.body.dataset.tab!==activeTab) document.body.dataset.tab=activeTab; // lets CSS adapt to the tab (the live bar hides on Workflow)
  $$('#tabs .tab').forEach(t=>{ const on=t.dataset.tab===activeTab; t.classList.toggle('is-active', on); if(on) t.setAttribute('aria-current','page'); else t.removeAttribute('aria-current'); });
  $$('.panel').forEach(p=> p.classList.toggle('is-active', p.dataset.panel===activeTab));
  cmdTick(activeTab==='connections'); // the Connections tab loads when it shows (cmd-ui.js, D98c)
  repoTick(activeTab); // the repository blocks (Connections) and the Info line load when they show (repo-ui.js, D100a)
  fitTabs();
}
// Horizontal top-nav designs (Console's vertical rail and Orbit's hidden/radial nav manage their own
// layout independently) can run out of room as tabs are added over time — a single px breakpoint
// tuned for whatever tab count existed back then goes stale the moment a tab is added or removed
// (exactly what happened when the Files tab pushed the row from 10 to 11 items: some tabs, including
// Personalize, silently overflowed with no visible way to reach them). Measure the row's REAL
// overflow instead of guessing from viewport width alone, so it's correct at any tab count.
function fitTabs(){
  const tabsEl=$('#tabs'); if(!tabsEl) return;
  const design=document.documentElement.getAttribute('data-design');
  if(design==='console'||design==='orbit'){ tabsEl.classList.remove('tabs-compact'); return; }
  tabsEl.classList.remove('tabs-compact'); // measure at full (labelled) size first
  if(tabsEl.scrollWidth>tabsEl.clientWidth+1) tabsEl.classList.add('tabs-compact');
}
window.addEventListener('resize', (()=>{ let t=null; return ()=>{ clearTimeout(t); t=setTimeout(fitTabs,120); }; })());
$$('#tabs .tab').forEach(tab=> tab.addEventListener('click',()=> navigateTab(tab.dataset.tab)));
// mobile hamburger — toggles the tab dropdown (body.nav-open); closes on tab pick / outside / Esc
const navToggle=$('#navToggle');
if(navToggle) navToggle.addEventListener('click',e=>{ e.stopPropagation(); leaveChatFull(); const open=!document.body.classList.contains('nav-open'); document.body.classList.toggle('nav-open',open); navToggle.setAttribute('aria-expanded',String(open)); });
document.addEventListener('click',e=>{ if(!document.body.classList.contains('nav-open')) return; if(e.target.closest('#tabs')||e.target.closest('#navToggle')) return; closeNav(); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeNav(); });
// keep the URL and the path in sync when the user uses the browser back/forward buttons
window.addEventListener('popstate',()=>{
  activeTab = tabFromPath() || 'board'; if(activeTab!=='chat') leaveChatFull(); applyActiveTab();
  const id=taskFromPath(); if(id) openDrawer(id); else closeDrawer();
});
// brand logo → Board (SPA nav, no full reload)
const brandLogo=$('.brand-logo'); if(brandLogo) brandLogo.addEventListener('click',e=>{ e.preventDefault(); navigateTab('board'); });
applyActiveTab(); // sync to the resolved tab before the first render
// an old bookmark/share to the pre-rename "/settings" URL: swap the address bar to the real
// route once resolved, so the visible URL matches the "Personalize" tab it landed on.
if(pathSegments()[0]==='settings') history.replaceState(null,'',projectPath('/personalize'));
// filters (status chips + search) — client-side only, does not write anything
$$('#statusChips .fchip').forEach(b=> b.addEventListener('click', ()=>{ filter.status=b.dataset.status; filterByBar=false; renderBoard(); }));
$('#search').addEventListener('input', e=>{ filter.q=e.target.value; kanbanExpanded.clear(); renderBoard(); });
// board view switch — List (phase-grouped) vs Kanban (columns by status), persisted per viewer
$$('#boardViewToggle .vt-btn').forEach(b=> b.addEventListener('click', ()=>{ boardView=b.dataset.view; saveSetting({boardView}); renderBoard(); }));

// ---- Kanban column visibility + page size (Sous-projet B, Task 2) ----
// A small anchored popover (same interaction shape as the Workflow step popover: opens on click,
// closes on outside click/Esc, keyboard-accessible) lets the viewer toggle any status column off
// except the last one still visible — mirroring the server's own "never persist an empty
// kanbanColumns" rule (writeConfig() in ops.js) so the UI never lets you attempt what the server
// would silently refuse anyway.
let kanbanColsOpen=false;
function toggleKanbanColsPop(){ kanbanColsOpen?closeKanbanColsPop():openKanbanColsPop(); }
function openKanbanColsPop(){
  kanbanColsOpen=true;
  renderKanbanColsPop();
  const btn=$('#kanbanColsBtn'); if(btn) btn.setAttribute('aria-expanded','true');
}
function closeKanbanColsPop(){
  kanbanColsOpen=false;
  const p=$('#kanbanColsPop'); if(p) p.hidden=true;
  const btn=$('#kanbanColsBtn'); if(btn) btn.setAttribute('aria-expanded','false');
}
function renderKanbanColsPop(){
  const pop=$('#kanbanColsPop'); const btn=$('#kanbanColsBtn'); if(!pop||!btn) return;
  pop.innerHTML='';
  Object.keys(STATUS).forEach(st=>{
    const checked=kanbanColumns.includes(st);
    const isLastOne=checked&&kanbanColumns.length<=1;
    const row=document.createElement('label'); row.className='kcp-row'+(isLastOne?' is-locked':'');
    const cb=document.createElement('input'); cb.type='checkbox'; cb.checked=checked; cb.disabled=isLastOne;
    cb.addEventListener('change',()=> toggleKanbanColumn(st));
    row.append(cb, el('span',null,STATUS[st]));
    pop.append(row);
  });
  pop.append(el('div','kcp-note',t('board.kanbanColumnsHint')));
  positionKanbanColsPop(btn,pop);
}
// Real bug found in QA: with no clamping, a popover taller than the room below its anchor simply
// overflowed off the bottom of the viewport with no way to scroll to it (it's position:fixed, so it
// never grows the document's own scrollable height). Cap its height to whatever room is actually
// available (flipping above the button when that has more room, same idea as the old step popover) and
// let it scroll internally past that.
function positionKanbanColsPop(anchorEl,pop){
  pop.style.visibility='hidden'; pop.hidden=false; pop.style.maxHeight='';
  const r=anchorEl.getBoundingClientRect();
  const vpH=window.innerHeight, m=8, edge=10;
  const below=vpH-r.bottom-m-edge, above=r.top-m-edge;
  const useAbove=below<160&&above>below;
  pop.style.maxHeight=Math.max(120,(useAbove?above:below))+'px';
  pop.style.overflowY='auto';
  const pw=pop.offsetWidth||200;
  const left=Math.max(10,Math.min(r.left,window.innerWidth-pw-10));
  pop.style.left=left+'px';
  if(useAbove) pop.style.top=(r.top-m-pop.offsetHeight)+'px';
  else pop.style.top=(r.bottom+6)+'px';
  pop.style.visibility='';
}
function toggleKanbanColumn(st){
  let next;
  if(kanbanColumns.includes(st)){
    if(kanbanColumns.length<=1) return; // the last visible column can't be disabled — same rule the server enforces
    next=kanbanColumns.filter(x=>x!==st);
  } else {
    next=[...kanbanColumns,st];
  }
  kanbanColumns=next;
  saveSetting({kanbanColumns});
  renderBoard();
  if(kanbanColsOpen) renderKanbanColsPop(); // keep the open popover's checkbox/lock state in sync
}
const kanbanColsBtn=$('#kanbanColsBtn');
if(kanbanColsBtn) kanbanColsBtn.addEventListener('click',e=>{ e.stopPropagation(); toggleKanbanColsPop(); });
document.addEventListener('click',e=>{ if(kanbanColsOpen && !e.target.closest('#kanbanColsPop') && !e.target.closest('#kanbanColsBtn')) closeKanbanColsPop(); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape' && kanbanColsOpen) closeKanbanColsPop(); });
window.addEventListener('resize',()=>{ if(kanbanColsOpen) closeKanbanColsPop(); });
// Kanban page size (10/20) — same view-toggle visual pattern as List/Kanban itself. Changing it
// resets every column's "show more" reveal state (kanbanExpanded) since the new cap applies fresh.
$$('#kanbanPageSize .vt-btn').forEach(b=> b.addEventListener('click',()=>{
  const size=Number(b.dataset.size); if(size!==10&&size!==20) return;
  kanbanPageSize=size; kanbanExpanded.clear(); saveSetting({kanbanPageSize}); renderBoard();
}));
// right sidebar hide/show — Kanban's own-width columns need the room, and the toggle stays
// persisted per viewer like every other layout preference here
function applySideHidden(){
  const panel=$('.panel[data-panel="board"]');
  if(panel) panel.classList.toggle('side-hidden', sideHidden);
  // two entry points (topbar + inline on the sidebar itself) drive the same state — keep both in sync
  for(const btn of $$('#sideToggle, #sideToggleInline')){
    btn.setAttribute('aria-pressed', String(sideHidden));
    btn.title=t(sideHidden?'board.showSidebar':'board.hideSidebar');
  }
}
function toggleSideHidden(){
  sideHidden=!sideHidden;
  saveSetting({sideHidden});
  applySideHidden();
}
for(const btn of $$('#sideToggle, #sideToggleInline')) btn.addEventListener('click', toggleSideHidden);
applySideHidden();
// expand / collapse all phases (List view) — keeps a big board compact by default
const phaseToggleAllBtn=$('#phaseToggleAll');
if(phaseToggleAllBtn) phaseToggleAllBtn.addEventListener('click', ()=>{
  const titles=allPhaseTitles();
  const allOpen = titles.length>0 && titles.every(t=> expandedPhases.has(t));
  if(allOpen) expandedPhases.clear(); else titles.forEach(t=> expandedPhases.add(t));
  saveExpanded(expandedPhases); renderBoard();
});
// backlog: independent filters + sortable column headers — client-side only (reset to page 1 on change)
$$('#backlogStatusChips .fchip').forEach(b=> b.addEventListener('click', ()=>{ backlogFilter.status=b.dataset.status; backlogPage=1; renderBacklog(); }));
$('#backlogSearch').addEventListener('input', e=>{ backlogFilter.q=e.target.value; backlogPage=1; renderBacklog(); });
$$('#backlogTable thead th').forEach(th=> th.addEventListener('click', ()=>{
  const col=th.dataset.col;
  if(backlogSort.col===col) backlogSort.dir = backlogSort.dir==='asc'?'desc':'asc';
  else { backlogSort.col=col; backlogSort.dir='asc'; }
  backlogPage=1; renderBacklog();
}));
// files tab: create a new file/folder (path relative to the project root, e.g. "notes/todo.md")
const filesNewFileBtn=$('#filesNewFile'); if(filesNewFileBtn) filesNewFileBtn.addEventListener('click',()=>openFilesCreateForm('file'));
const filesNewFolderBtn=$('#filesNewFolder'); if(filesNewFolderBtn) filesNewFolderBtn.addEventListener('click',()=>openFilesCreateForm('dir'));
const filesRefreshBtn=$('#filesRefresh'); if(filesRefreshBtn) filesRefreshBtn.addEventListener('click',loadFilesTree);
const filesRootRowBtn=$('#filesRootRow');
if(filesRootRowBtn) filesRootRowBtn.addEventListener('click',()=>{
  filesSelectedDir='';
  $$('#filesTree .f-row.is-target').forEach(r=> r.classList.remove('is-target'));
  filesRootRowBtn.classList.add('is-target');
});
const filesCreateGoBtn=$('#filesCreateGo'); if(filesCreateGoBtn) filesCreateGoBtn.addEventListener('click',submitFilesCreate);
const filesCreateCancelBtn=$('#filesCreateCancel'); if(filesCreateCancelBtn) filesCreateCancelBtn.addEventListener('click',closeFilesCreateForm);
const filesCreateInputEl=$('#filesCreateInput'); if(filesCreateInputEl) filesCreateInputEl.addEventListener('keydown',e=>{ if(e.key==='Enter') submitFilesCreate(); });
// backlog: manual "+ Add task" form (title required, phase/owner/level optional)
$('#backlogAddBtn').addEventListener('click', ()=>{ const form=$('#backlogAddForm'); (form&&!form.hidden)?closeBacklogAddForm():openBacklogAddForm(); });
$('#blAddCancel').addEventListener('click', closeBacklogAddForm);
$('#blAddSubmit').addEventListener('click', submitBacklogAdd);
$('#blAddTitle').addEventListener('keydown', e=>{ if(e.key==='Enter') submitBacklogAdd(); });
// attention tab: add a note + filter chips
$$('.chat-stop').forEach(b=>b.addEventListener('click',async()=>{ b.disabled=true; flash(); try{ await fetch(withProject('/api/run/stop'),{method:'POST'}); }finally{ setTimeout(()=>{ b.disabled=false; },800); } }));
$('#wfAnalyzeBtn').addEventListener('click',analyzeWorkflow);
$('#updateBtn').addEventListener('click',updateProject);
$('#setMaxParallel').addEventListener('change',(e)=>{ const n=Math.max(1,Math.min(50,Math.round(Number(e.target.value))||1)); e.target.value=n; if(P&&P.config) P.config.maxParallelTasks=n; saveSetting({maxParallelTasks:n}); });
$('#setWorkflowAuto').addEventListener('change',(e)=>{ if(P&&P.config) P.config.workflowAutoEnable=e.target.checked; saveSetting({workflowAutoEnable:e.target.checked}); });
$$('[data-memory]').forEach(sec=>{ const key=sec.dataset.memory; sec.querySelector('.mem-auto').addEventListener('change',(e)=>memAct(key,()=>MEMORIES[key].setAuto(e.target.checked))); });
$('#attnAddBtn').addEventListener('click',()=>{ const t=$('#attnInput'); const v=t.value.trim(); if(v){ addAttn(v); t.value=''; } });
$('#attnInput').addEventListener('keydown',e=>{ if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){ const v=e.target.value.trim(); if(v){ addAttn(v); e.target.value=''; } } });
$$('.attn-filters .fchip').forEach(b=> b.addEventListener('click',()=>{ attnFilter=b.dataset.attn; renderAttention(); }));
// settings — the footer link opens the Settings tab; selects save on change
const navTabsResetBtn=$('#navTabsReset'); if(navTabsResetBtn) navTabsResetBtn.addEventListener('click',resetNavTabs);
const footerSettingsBtn=$('#footerSettings'); if(footerSettingsBtn) footerSettingsBtn.addEventListener('click',()=>navigateTab('personalize'));
const footerLogo=$('.footer-logo'); if(footerLogo) footerLogo.addEventListener('click',e=>{ e.preventDefault(); navigateTab('board'); });
// YOLO means the agent asks nothing once launched: switching to it needs an explicit yes, asked inline (a native
// confirm() would block the whole tab, including the live event stream). The selects keep showing the current
// mode until the user confirms.
function currentMode(){ return (P&&P.config&&P.config.mode)||'semi'; }
function hideYoloConfirm(){ const b=$('#yoloConfirm'); if(b) b.hidden=true; }
function onModeSelectChange(e){
  const mode=e.target.value;
  if(mode==='yolo' && currentMode()!=='yolo'){
    setModeSelects(currentMode());
    const b=$('#yoloConfirm'); if(b){ b.hidden=false; const ok=$('#yoloConfirmOk'); if(ok) ok.focus(); }
    return;
  }
  hideYoloConfirm(); setModeSelects(mode); saveSettings();
}
const yoloOk=$('#yoloConfirmOk'); if(yoloOk) yoloOk.addEventListener('click',()=>{ hideYoloConfirm(); setModeSelects('yolo'); if(P&&P.config) P.config.mode='yolo'; saveSettings(); });
const yoloNo=$('#yoloConfirmCancel'); if(yoloNo) yoloNo.addEventListener('click',()=>{ hideYoloConfirm(); setModeSelects(currentMode()); });
function onLangSelectChange(e){ setLangSelect(e.target.value); saveSettings(); }
$('#setMode').addEventListener('change',onModeSelectChange);
$('#setLang').addEventListener('change',onLangSelectChange);
const topModeSel=$('#topMode'); if(topModeSel) topModeSel.addEventListener('change',onModeSelectChange);
const topLangSel=$('#topLang'); if(topLangSel) topLangSel.addEventListener('change',onLangSelectChange);
const setDesignSel=$('#setDesign'); if(setDesignSel) setDesignSel.addEventListener('change',()=>saveDesign(setDesignSel.value));
const topAgentSel=$('#topAgent'); if(topAgentSel) topAgentSel.addEventListener('change',(e)=>saveAgent(e.target.value));
const setAgentSel=$('#setAgent'); if(setAgentSel) setAgentSel.addEventListener('change',(e)=>saveAgent(e.target.value));
// hub-mode pill — only ever shown when this tab is actually served via the multi-project hub
(function(){ const p=$('#hubPill'); if(p && PROJECT_ID) p.hidden=false; })();
// theme — a real project setting now (config.json -> theme), reconciled onto <html data-theme> once
// P.config is available (syncSettingsFromServer()); defaults to dark (CSS's own default) until then.
(function(){
  $('#themeToggle').addEventListener('click',()=>{ const c=document.documentElement.getAttribute('data-theme'); const n=c==='dark'?'light':'dark'; document.documentElement.setAttribute('data-theme',n); saveSetting({theme:n}); });
})();
// chart tooltip — a single floating layer, shown on hover over any [data-tip]
// element (area-hit rects, future hit targets) and positioned near the cursor.
(function(){
  const tip=$('#tooltip'); if(!tip) return;
  let current=null;
  document.addEventListener('mousemove',e=>{
    const target=e.target.closest && e.target.closest('[data-tip],.hit,.area-hit');
    if(!target){ if(current){ tip.hidden=true; current=null; } return; }
    if(target!==current){ tip.innerHTML=target.dataset.tip||''; current=target; }
    tip.hidden=false;
    tip.style.left=(e.clientX+14)+'px';
    tip.style.top=(e.clientY+14)+'px';
  });
  document.addEventListener('mouseleave',()=>{ tip.hidden=true; current=null; });
})();
// icons — fill every [data-icon] placeholder from the ICON map (icons.js), once at startup
(function applyIcons(){
  if(typeof ICON==='undefined') return;
  $$('[data-icon]').forEach(node=>{ const svg=ICON[node.dataset.icon]; if(svg) node.innerHTML=svg; });
})();
// chat widget
// user-driven chat toggles persist (debounced) — see setChat()'s own comment for why the DOM change
// and the save are split apart.
function toggleChat(open){ setChat(open); saveSetting({chatOpen:open}); }
$('#runQuickBtn').addEventListener('click',()=> toggleChat(true));
$('#chatFab').addEventListener('click',()=> toggleChat($('#chat').getAttribute('aria-hidden')==='true'));
$('#chatClose').addEventListener('click',()=> toggleChat(false));
// initial chatOpen state (if saved server-side) is applied by syncSettingsFromServer(), called from
// load() once P.config is available — nothing to do here at parse time.
$('#runBtn').addEventListener('click',()=>doRun());
$('#orchBtn').addEventListener('click',()=>doOrchestrate());
$('#widgetSummarizeBtn').addEventListener('click',()=>summarizeChat($('#runAgent')));
$('#runAgent').addEventListener('change',()=>mdRender()); $('#tabRunAgent').addEventListener('change',()=>mdRender()); // the model chip follows the agent picked for the message
$('#widgetClearBtn').addEventListener('click',clearChat);
// Chat tab — same doRun/doOrchestrate/approve, its own textarea/select (#tabRunPrompt/#tabRunAgent)
$('#tabRunBtn').addEventListener('click',()=>doRun($('#tabRunPrompt'),$('#tabRunAgent')));
$('#tabOrchBtn').addEventListener('click',()=>doOrchestrate($('#tabRunPrompt')));
$('#tabSummarizeBtn').addEventListener('click',()=>summarizeChat($('#tabRunAgent')));
$('#tabClearBtn').addEventListener('click',clearChat);
// Daily meeting (Sous-projet C, Task 3) — Generate + its inline, non-blocking overwrite confirm.
$('#meetingGenBtn').addEventListener('click',meetingGenerateClick);
$('#meetingConfirmBtn').addEventListener('click',()=>{ meetingHideConfirm(); doMeetingGenerate(); });
$('#meetingCancelBtn').addEventListener('click',meetingHideConfirm);
// Slash-command autocomplete — wired on both chat textareas (floating widget + Chat tab).
['#runPrompt','#tabRunPrompt'].forEach((sel)=>{
  const inp=$(sel); if(!inp) return;
  inp.addEventListener('input',()=>openCmdMenu(inp));
  inp.addEventListener('keydown',(e)=>{ if(cmdMenuKey(e)){ e.preventDefault(); e.stopPropagation(); } }, true); // intercept menu navigation keys only while the menu is open
  inp.addEventListener('blur',()=>setTimeout(hideCmdMenu,120)); // let a menu mousedown win first
});
document.addEventListener('click',(e)=>{ const m=cmdMenuEl(); if(m&&!m.hidden&&!m.contains(e.target)&&!/^(runPrompt|tabRunPrompt)$/.test(e.target.id)) hideCmdMenu(); });
window.addEventListener('resize',()=>{ if(_cmdMenuInput) positionCmdMenu(_cmdMenuInput); });
// the detail panel (drawer.js): close, scrim, Esc, focus trap and resize live there; the width is a per-viewer preference.
SpectoDrawer.init({ onClose:closeDrawer, onWidth:(w)=>{ if(P&&P.config) P.config.drawerWidth=w; saveSetting({drawerWidth:w}); } });
drawerRelabel();
// entry animations play only during the initial boot window; after that, live SSE re-renders
// don't replay them (kills the flicker). CSS scopes @keyframes to body.booting.
document.body.classList.add('booting');
setTimeout(()=>document.body.classList.remove('booting'),1400);
chatInit();
load(); connect();
