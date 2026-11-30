'use strict';
/*
 * The one detail panel (D98b): a task, a workflow step, an agent or skill file all open in it.
 *
 *   side    a panel on the right, as wide as the viewer dragged it (left edge; the arrow keys do it too), remembered per viewer
 *           (prefs `drawerWidth`, through the dashboard's saveSetting).
 *   modal   the same content in a large centred window (the "expand" button): at most 1100 px wide and 88% of the height,
 *           over a darker backdrop.
 *   sheet   under 720 px: a full-screen sheet; no resizing, no expand.
 *
 * Anatomy: a header (eyebrow, title, chips, expand, close), a body that scrolls on its own, and a sticky footer for the actions
 * (Validate / Send back, Enable step...). Esc closes it, Tab stays inside it, and focus goes back to what opened it.
 *
 * The width / mode arithmetic is pure and tested (test/dashboard-nav-drawer.test.js); the DOM part is the controller below, which
 * app.js and flow-view.js drive: header() / body() / footer() / open() / close().
 */
(function (root) {
  const MIN_W = 360, DEFAULT_W = 480, MAX_FRAC = 0.9, SHEET_BELOW = 720, MODAL_MAX_W = 1100, MODAL_H = 0.88;

  // ---- pure helpers ----
  function clampWidth(w, vw) {
    const view = Number.isFinite(vw) && vw > 0 ? vw : 1280;
    const max = Math.max(MIN_W, Math.floor(view * MAX_FRAC));
    let n = Number(w);
    if (w === null || w === undefined || w === '' || !Number.isFinite(n)) n = DEFAULT_W;
    return Math.round(Math.min(max, Math.max(MIN_W, n)));
  }
  const isSheet = (vw) => vw < SHEET_BELOW;
  // `mode` is what the viewer asked for ('side' | 'modal'); a narrow screen always gets the sheet.
  const effectiveMode = (mode, vw) => (isSheet(vw) ? 'sheet' : mode === 'modal' ? 'modal' : 'side');
  const toggleMode = (mode) => (mode === 'modal' ? 'side' : 'modal');
  // The panel hugs the right edge, so its width is what is left of the viewport at the pointer.
  const widthFromPointer = (clientX, vw) => clampWidth(vw - clientX, vw);
  const stepWidth = (w, dir, big, vw) => clampWidth((Number.isFinite(Number(w)) ? Number(w) : DEFAULT_W) + (dir < 0 ? -1 : 1) * (big ? 96 : 24), vw);
  const modalSize = (vw, vh) => ({ width: Math.min(MODAL_MAX_W, Math.floor(vw * 0.96)), height: Math.floor(vh * MODAL_H) });
  // Focus trap: given the focusable elements in order and the active one, who gets the focus on Tab / Shift+Tab? null = let the browser move on.
  function trapTarget(list, active, shift) {
    if (!list || !list.length) return null;
    const i = list.indexOf(active);
    if (shift) return i <= 0 ? list[list.length - 1] : null;
    return i === list.length - 1 || i < 0 ? list[0] : null;
  }

  const helpers = { MIN_W, DEFAULT_W, MAX_FRAC, SHEET_BELOW, MODAL_MAX_W, MODAL_H, clampWidth, isSheet, effectiveMode, toggleMode, widthFromPointer, stepWidth, modalSize, trapTarget };

  // ---- the controller ----
  const FOCUSABLE = 'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const st = { open: false, mode: 'side', width: DEFAULT_W, opener: null, onClose: null, onWidth: null, ready: false };
  const $id = (id) => document.getElementById(id);
  const vw = () => window.innerWidth || document.documentElement.clientWidth || 1280;

  function apply() {
    const d = $id('drawer'); if (!d) return;
    const eff = effectiveMode(st.mode, vw());
    d.dataset.mode = eff;
    const p = $id('drawerPanel');
    if (p) p.style.setProperty('--drawer-w', clampWidth(st.width, vw()) + 'px');
    const sep = $id('drawerResize');
    if (sep) {
      sep.setAttribute('aria-valuemin', String(MIN_W));
      sep.setAttribute('aria-valuemax', String(Math.max(MIN_W, Math.floor(vw() * MAX_FRAC))));
      sep.setAttribute('aria-valuenow', String(clampWidth(st.width, vw())));
    }
    const ex = $id('drawerExpand');
    if (ex) { ex.setAttribute('aria-pressed', String(eff === 'modal')); ex.dataset.state = eff === 'modal' ? 'modal' : 'side'; ex.title = ex.getAttribute(eff === 'modal' ? 'data-label-collapse' : 'data-label-expand') || ''; ex.setAttribute('aria-label', ex.title); }
  }

  function setWidth(w, save) {
    st.width = clampWidth(w, vw());
    apply();
    if (save && st.onWidth) st.onWidth(st.width);
  }
  function setMode(m) { st.mode = m === 'modal' ? 'modal' : 'side'; apply(); }

  function focusables() {
    const p = $id('drawerPanel'); if (!p) return [];
    return Array.from(p.querySelectorAll(FOCUSABLE)).filter((e) => !e.closest('[hidden]') && (e.offsetParent !== null || e === document.activeElement));
  }

  function open() {
    const d = $id('drawer'); if (!d) return;
    if (!st.open) {
      st.open = true;
      st.opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      d.removeAttribute('inert');
      d.setAttribute('aria-hidden', 'false');
      apply();
      const p = $id('drawerPanel'); if (p) p.focus({ preventScroll: true });
    }
  }
  function close() {
    const d = $id('drawer'); if (!d || !st.open) return;
    st.open = false;
    d.setAttribute('aria-hidden', 'true');
    d.setAttribute('inert', '');
    const o = st.opener; st.opener = null;
    if (o && document.contains(o) && typeof o.focus === 'function') { try { o.focus({ preventScroll: true }); } catch (e) { /* element gone */ } }
  }

  // header({ eyebrow, title, chips: [Node] })
  function header(h) {
    const e = $id('drawerEyebrow'), t = $id('drawerTitle'), c = $id('drawerChips');
    if (e) e.textContent = h.eyebrow || '';
    if (t) t.textContent = h.title || '';
    if (c) { c.replaceChildren(...(h.chips || []).filter(Boolean)); c.hidden = !c.childNodes.length; }
  }
  function footer(node) {
    const f = $id('drawerFoot'); if (!f) return;
    if (node) { f.replaceChildren(node); f.hidden = false; } else { f.replaceChildren(); f.hidden = true; }
  }
  const body = () => $id('drawerBody');
  const scrollTop = (n) => { const b = $id('drawerBody'); if (!b) return 0; if (typeof n === 'number') b.scrollTop = n; return b.scrollTop; };

  function init(opts) {
    Object.assign(st, { onClose: opts && opts.onClose, onWidth: opts && opts.onWidth });
    if (st.ready || typeof document === 'undefined') return;
    st.ready = true;
    const d = $id('drawer'); if (!d) return;
    d.setAttribute('inert', '');
    const requestClose = () => { if (st.onClose) st.onClose(); else close(); };
    $id('drawerClose').addEventListener('click', requestClose);
    $id('drawerScrim').addEventListener('click', requestClose);
    $id('drawerExpand').addEventListener('click', () => { setMode(toggleMode(st.mode)); });
    // Esc closes; Tab stays inside.
    document.addEventListener('keydown', (e) => {
      if (!st.open) return;
      if (e.key === 'Escape') {
        if (e.defaultPrevented || document.querySelector('.cx-cmdk, .ob-ov')) return; // the palette / radial menu on top takes its own Esc
        e.preventDefault(); requestClose(); return;
      }
      if (e.key === 'Tab') {
        const list = focusables();
        const target = trapTarget(list, document.activeElement, e.shiftKey);
        if (target) { e.preventDefault(); target.focus(); }
        else if (!$id('drawerPanel').contains(document.activeElement) && list.length) { e.preventDefault(); list[0].focus(); }
      }
    });
    // Resize by dragging the left edge.
    const sep = $id('drawerResize');
    let dragging = false;
    sep.addEventListener('pointerdown', (e) => {
      if (effectiveMode(st.mode, vw()) !== 'side') return;
      dragging = true; sep.setPointerCapture(e.pointerId); d.classList.add('is-resizing'); e.preventDefault();
    });
    sep.addEventListener('pointermove', (e) => { if (dragging) { st.width = widthFromPointer(e.clientX, vw()); apply(); } });
    const stop = (e) => {
      if (!dragging) return;
      dragging = false; d.classList.remove('is-resizing');
      try { sep.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
      setWidth(st.width, true);
    };
    sep.addEventListener('pointerup', stop); sep.addEventListener('pointercancel', stop);
    sep.addEventListener('dblclick', () => setWidth(DEFAULT_W, true));
    sep.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); setWidth(stepWidth(st.width, k === 'ArrowLeft' ? 1 : -1, e.shiftKey, vw()), true); }
      else if (k === 'Home') { e.preventDefault(); setWidth(MIN_W, true); }
      else if (k === 'End') { e.preventDefault(); setWidth(vw(), true); }
    });
    window.addEventListener('resize', apply);
    apply();
  }

  const Drawer = Object.assign({ init, open, close, header, footer, body, scrollTop, setWidth, setMode, apply, isOpen: () => st.open, getWidth: () => st.width, getMode: () => st.mode }, helpers);
  if (typeof module !== 'undefined' && module.exports) module.exports = helpers;
  else root.SpectoDrawer = Drawer;
})(typeof window !== 'undefined' ? window : globalThis);
