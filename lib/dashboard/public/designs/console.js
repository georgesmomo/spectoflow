/* Spectral Console — command palette (Ctrl/Cmd+K). Only active while
   document.documentElement.dataset.design === 'console'; watches for live design switches. */
(function () {
  'use strict';
  var active = false;
  var searchBtn = null;
  var overlay = null;
  var items = [];
  var filtered = [];
  var selIdx = 0;

  function buildItems() {
    var out = [];
    document.querySelectorAll('#tabs .tab').forEach(function (tab) {
      var label = tab.querySelector('.tab-label');
      var text = label ? label.textContent.trim() : (tab.dataset.tab || 'tab');
      out.push({ text: 'Go to ' + text, tag: 'nav', run: function () { tab.click(); } });
    });
    var runBtn = document.getElementById('runQuickBtn');
    if (runBtn) out.push({ text: 'Run · open chat', tag: 'action', run: function () { runBtn.click(); } });
    var themeBtn = document.getElementById('themeToggle');
    if (themeBtn) out.push({ text: 'Toggle theme', tag: 'action', run: function () { themeBtn.click(); } });
    return out;
  }

  function renderList(q) {
    var list = overlay.querySelector('.cx-list');
    filtered = !q ? items : items.filter(function (it) { return it.text.toLowerCase().indexOf(q.toLowerCase()) !== -1; });
    selIdx = 0;
    list.innerHTML = '';
    if (!filtered.length) {
      var empty = document.createElement('div');
      empty.className = 'cx-empty';
      empty.textContent = 'No matches';
      list.appendChild(empty);
      return;
    }
    filtered.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'cx-item' + (i === 0 ? ' is-sel' : '');
      row.innerHTML = '<span>' + it.text.replace(/</g, '&lt;') + '</span><span class="cx-tag">' + it.tag + '</span>';
      row.addEventListener('click', function () { runItem(i); });
      list.appendChild(row);
    });
  }

  function highlight() {
    overlay.querySelectorAll('.cx-item').forEach(function (row, i) {
      row.classList.toggle('is-sel', i === selIdx);
    });
    var sel = overlay.querySelector('.cx-item.is-sel');
    if (sel) sel.scrollIntoView({ block: 'nearest' });
  }

  function runItem(i) {
    var it = filtered[i];
    if (!it) return;
    close();
    try { it.run(); } catch (e) { /* no-op: target control may not exist in this view */ }
  }

  function open() {
    if (overlay || !active) return;
    items = buildItems();
    overlay = document.createElement('div');
    overlay.className = 'cx-cmdk';
    overlay.innerHTML =
      '<div class="cx-panel">' +
      '<input type="text" placeholder="Go to a tab, run, toggle theme…" autocomplete="off" spellcheck="false" />' +
      '<div class="cx-list"></div>' +
      '<div class="cx-foot"><span>↑↓ navigate</span><span>↵ select</span><span>esc close</span></div>' +
      '</div>';
    document.body.appendChild(overlay);
    renderList('');
    var input = overlay.querySelector('input');
    input.focus();
    input.addEventListener('input', function () { renderList(input.value); });
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); selIdx = Math.min(selIdx + 1, filtered.length - 1); highlight(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selIdx = Math.max(selIdx - 1, 0); highlight(); }
      else if (e.key === 'Enter') { e.preventDefault(); runItem(selIdx); }
    });
  }

  function close() {
    if (overlay) { overlay.remove(); overlay = null; }
  }

  function onKeydown(e) {
    if (!active) return;
    var k = e.key === 'k' || e.key === 'K';
    if (k && (e.metaKey || e.ctrlKey)) { e.preventDefault(); overlay ? close() : open(); }
  }

  function injectButton() {
    if (searchBtn || document.getElementById('cxSearchBtn')) return;
    var host = document.querySelector('.top-right');
    if (!host) return;
    searchBtn = document.createElement('button');
    searchBtn.id = 'cxSearchBtn';
    searchBtn.className = 'cx-search-btn';
    searchBtn.type = 'button';
    searchBtn.title = 'Command palette';
    searchBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
      '<span>Search…</span><kbd>⌘K</kbd>';
    searchBtn.addEventListener('click', open);
    host.insertBefore(searchBtn, host.firstChild);
  }

  function removeButton() {
    if (searchBtn) { searchBtn.remove(); searchBtn = null; }
  }

  // The topbar has a backdrop-filter, which makes it the containing block of any position:fixed
  // descendant — so a "fixed" rail inside it would be clipped to the header's height and scroll
  // away. Dock the tab nav directly under <body> while this design is on; put it back on leave.
  var tabsHome = null;
  function dockRail() {
    var t = document.getElementById('tabs');
    if (!t || t.parentElement === document.body) return;
    tabsHome = { parent: t.parentElement, next: t.nextSibling };
    document.body.appendChild(t);
  }
  function undockRail() {
    var t = document.getElementById('tabs');
    if (!t || !tabsHome) return;
    tabsHome.parent.insertBefore(t, tabsHome.next);
    tabsHome = null;
  }

  // ---- rail expand/collapse (D98b) — the menu names are shown by default on a wide screen (>= 1280 px) and hidden below
  // (icon-only, with an instant name on hover / focus). A viewer's own choice, once made, wins and is kept per browser. ----
  var railToggle = null;
  var wideQuery = window.matchMedia ? window.matchMedia('(min-width:1280px)') : null;
  function say(key, fallback) { try { if (typeof t === 'function') { var v = t(key); if (v && v !== key) return v; } } catch (e) {} return fallback; }
  function railChoice() { try { return localStorage.getItem('spf-console-rail'); } catch (e) { return null; } }
  function railExpanded() {
    var c = railChoice();
    if (c === 'expanded') return true;
    if (c === 'collapsed') return false;
    return !!(wideQuery && wideQuery.matches);
  }
  function applyRailState() {
    var expanded = railExpanded();
    document.documentElement.setAttribute('data-rail', expanded ? 'expanded' : 'collapsed');
    if (railToggle) {
      railToggle.setAttribute('aria-label', expanded ? say('nav.rail.collapse', 'Collapse sidebar') : say('nav.rail.expand', 'Expand sidebar'));
      railToggle.setAttribute('aria-expanded', String(expanded));
    }
    var label = railToggle && railToggle.querySelector('.cx-rail-toggle-label');
    if (label) label.textContent = expanded ? say('nav.rail.collapseShort', 'Collapse') : say('nav.rail.expandShort', 'Expand');
  }
  function toggleRail() {
    var expanded = !railExpanded();
    try { localStorage.setItem('spf-console-rail', expanded ? 'expanded' : 'collapsed'); } catch (e) {}
    applyRailState();
  }
  if (wideQuery && wideQuery.addEventListener) wideQuery.addEventListener('change', function () { if (active && !railChoice()) applyRailState(); });

  // ---- sections: Work / Project / Help & settings. Only the tabs that are on; CSS `order` clusters them by section and keeps the
  // viewer's own order inside each (nav-groups.js). The headings are not .tab elements, so the radial menu and the palette never see them. ----
  var groupObserver = null;
  var GROUP_LABEL = { work: ['nav.group.work', 'Work'], project: ['nav.group.project', 'Project'], help: ['nav.group.help', 'Help & settings'] };
  function applyGroups() {
    var nav = document.getElementById('tabs');
    var G = window.SpectoNavGroups;
    if (!nav || !G) return;
    if (groupObserver) groupObserver.disconnect();
    var tabs = Array.prototype.slice.call(nav.querySelectorAll('.tab')).filter(function (b) { return !b.hidden; });
    var lay = G.layout(tabs.map(function (b) { return b.dataset.tab; }));
    var byId = {}; tabs.forEach(function (b) { byId[b.dataset.tab] = b; });
    var keep = {};
    lay.forEach(function (g, gi) {
      var head = nav.querySelector('.cx-group[data-group="' + g.group + '"]');
      if (!head) {
        head = document.createElement('div');
        head.className = 'cx-group'; head.dataset.group = g.group; head.setAttribute('role', 'presentation');
        head.appendChild(document.createElement('span'));
        nav.insertBefore(head, nav.firstChild);
      }
      var text = say(GROUP_LABEL[g.group][0], GROUP_LABEL[g.group][1]);
      var span = head.firstChild; if (span.textContent !== text) span.textContent = text;
      var ord = String(gi * 100); if (head.style.order !== ord) head.style.order = ord;
      head.classList.toggle('is-first', gi === 0);
      keep[g.group] = true;
      g.ids.forEach(function (id, i) { var o = String(gi * 100 + 1 + i); if (byId[id].style.order !== o) byId[id].style.order = o; });
    });
    Array.prototype.slice.call(nav.querySelectorAll('.cx-group')).forEach(function (h) { if (!keep[h.dataset.group]) h.remove(); });
    watchTabs();
  }
  function watchTabs() {
    var nav = document.getElementById('tabs');
    if (!nav || !window.MutationObserver) return;
    if (!groupObserver) groupObserver = new MutationObserver(function (muts) {
      // our own heading nodes also change the child list: only a .tab appearing / going / being hidden is worth a re-layout
      var relevant = muts.some(function (m) {
        if (m.type === 'attributes') return m.target.classList && m.target.classList.contains('tab');
        return Array.prototype.some.call(m.addedNodes, function (n) { return n.classList && n.classList.contains('tab'); }) ||
               Array.prototype.some.call(m.removedNodes, function (n) { return n.classList && n.classList.contains('tab'); });
      });
      if (relevant) applyGroups();
    });
    groupObserver.observe(nav, { childList: true, attributes: true, attributeFilter: ['hidden'], subtree: true });
  }
  function clearGroups() {
    if (groupObserver) { groupObserver.disconnect(); groupObserver = null; }
    var nav = document.getElementById('tabs');
    if (!nav) return;
    Array.prototype.slice.call(nav.querySelectorAll('.cx-group')).forEach(function (h) { h.remove(); });
    Array.prototype.slice.call(nav.querySelectorAll('.tab')).forEach(function (b) { b.style.order = ''; });
  }
  // app.js calls this after every render: the headings follow the language, and the layout follows the tabs.
  window.SpectoRail = { refresh: function () { if (active) { applyGroups(); applyRailState(); } } };
  function injectRailToggle() {
    if (railToggle || document.getElementById('cxRailToggle')) return;
    railToggle = document.createElement('button');
    railToggle.id = 'cxRailToggle';
    railToggle.type = 'button';
    railToggle.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 18l6-6-6-6"/></svg>' +
      '<span class="cx-rail-toggle-label"></span>';
    railToggle.addEventListener('click', toggleRail);
    document.body.appendChild(railToggle);
    applyRailState();
  }
  function removeRailToggle() {
    if (railToggle) { railToggle.remove(); railToggle = null; }
    document.documentElement.removeAttribute('data-rail');
  }

  function activate() {
    if (active) return;
    active = true;
    dockRail();
    injectButton();
    injectRailToggle();
    applyGroups();
    document.addEventListener('keydown', onKeydown);
  }

  function deactivate() {
    if (!active) return;
    active = false;
    close();
    removeButton();
    removeRailToggle();
    clearGroups();
    undockRail();
    document.removeEventListener('keydown', onKeydown);
  }

  function sync() {
    if (document.documentElement.dataset.design === 'console') activate();
    else deactivate();
  }

  sync();
  var mo = new MutationObserver(sync);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-design'] });
  // .top-right may not exist yet on first paint in some load orders — retry once shortly after.
  if (document.documentElement.dataset.design === 'console' && !document.getElementById('cxSearchBtn')) {
    setTimeout(injectButton, 300);
  }
})();
