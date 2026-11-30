'use strict';
/*
 * Contextual help (D99b). ONE small component: a "?" button next to a title or a label opens a popover that says what the thing is, why it
 * matters, one to three concrete examples and, when it applies, what to do. The words live in `help-text.js` (six languages, keyed
 * `help.<id>.t|what|why|ex|do`), so a button is just `<button class="help-btn" data-help="<id>">?</button>`.
 *
 *   - markup that is written by hand (index.html): the button, with `data-help`; `helpHydrate()` gives it its accessible name.
 *   - markup built by app.js: `helpButton(id)` returns the button (no listener on it — one delegated listener serves them all, so a
 *     smart re-render that merges the DOM never loses a click handler).
 *
 * The popover is a single element on <body> (position: fixed, never clipped by a card or a scroller), placed by `helpPlace` below or above
 * the button, clamped to the viewport (a 390 px phone included), and re-placed on scroll / resize / when a re-render swaps the button for a
 * new copy. It is a real dialog for the keyboard: the button toggles it, focus goes into it, Esc closes and gives the focus back to the
 * button, a click outside closes it. No native alert / confirm (they would block the live updates).
 *
 * A classic script loaded after i18n.js and help-text.js, before app.js. The pure part (placement, content lookup) is exported for the tests.
 */
(function (root) {
  const MARGIN = 8;        // the smallest gap kept between the popover and the viewport edge
  const GAP = 8;           // between the button and the popover
  const MAX_W = 360;

  // ---- pure -----------------------------------------------------------------------------------------------------------------------
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  /*
   * Where the popover goes. `a` = the button's rect {left, top, width, height}, `size` = {w, h} the popover's wanted size (h = its content's
   * height), `view` = the visible area {w, h} (and {x, y} when it does not start at 0, 0: a page zoomed or wider than the screen). Below the
   * button when it fits, else above when that fits better; when neither fits the popover takes the larger side and `maxH` makes its content
   * scroll. Horizontally it is centred on the button and clamped inside the visible area. → { left, top, width, maxH, side } (page coordinates).
   */
  function helpPlace(a, size, view, opts) {
    const margin = (opts && opts.margin) || MARGIN, gap = (opts && opts.gap) || GAP;
    const vx = view.x || 0, vy = view.y || 0;
    const ax = a.left - vx, ay = a.top - vy; // the button in the visible area's own coordinates
    const width = Math.max(120, Math.min(size.w, view.w - 2 * margin));
    const left = clamp(ax + a.width / 2 - width / 2, margin, view.w - width - margin);
    const below = view.h - (ay + a.height) - gap - margin;
    const above = ay - gap - margin;
    const h = size.h;
    let side = 'below';
    if (h > below) side = above > below ? 'above' : 'below';
    const room = side === 'below' ? below : above;
    const height = Math.min(h, Math.max(80, room));
    const top = side === 'below' ? ay + a.height + gap : ay - gap - height;
    return { left: Math.round(vx + left), top: Math.round(vy + clamp(top, margin, view.h - height - margin)), width: Math.round(width), maxH: Math.round(room < h ? Math.max(80, room) : h), side };
  }

  const tr = (key, vars) => (typeof root.t === 'function' ? root.t(key, vars) : key);
  const has = (key) => { const v = tr(key); return typeof v === 'string' && v !== key && v.length > 0; };

  // The words of one help id → { id, title, what, why, examples[], todo } or null when nothing is written for it (a button without words is never shown).
  function helpContent(id) {
    const k = (f) => 'help.' + id + '.' + f;
    if (!id || !(has(k('t')) || has(k('what')))) return null;
    const get = (f) => (has(k(f)) ? tr(k(f)) : '');
    return { id, title: get('t'), what: get('what'), why: get('why'), examples: get('ex').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 3), todo: get('do') };
  }

  /*
   * D100c: the Console design's left rail (fixed, z-index 30) is under the popover only in the sense that the popover (z-index 200) paints over it,
   * hiding the icons. The visible area the popover may use starts where the rail ends. `rail` = a rect {left, right, top, bottom, width, height} of a
   * vertical bar pinned to the left edge, or null. → the view, narrowed from its left side when the rail reaches into it.
   */
  function helpView(view, rail) {
    if (!rail || !(rail.height > rail.width) || rail.left > (view.x || 0) + 4) return view;
    const edge = Math.max(rail.right, view.x || 0), shift = edge - (view.x || 0);
    return shift > 0 && shift < view.w - 120 ? { x: edge, y: view.y || 0, w: view.w - shift, h: view.h } : view;
  }

  const api = { helpPlace, helpContent, helpView, MARGIN, GAP, MAX_W };

  // ---- DOM ------------------------------------------------------------------------------------------------------------------------
  if (typeof document !== 'undefined' && root.document === document) {
    let pop = null, current = null; // current = { btn, id, index }
    let observer = null;

    const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

    function label(id) {
      const c = helpContent(id);
      return c && c.title ? tr('help.about', { topic: c.title }) : tr('help.open');
    }
    // A button for an id (built by code). Nothing is returned for an id without words, so a missing text never leaves a dead "?".
    function helpButton(id, extraClass) {
      if (!helpContent(id)) return null;
      const b = mk('button', 'help-btn' + (extraClass ? ' ' + extraClass : ''), '?');
      b.type = 'button'; b.setAttribute('data-help', id); b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
      b.setAttribute('aria-label', label(id)); b.title = tr('help.open');
      return b;
    }
    // Gives every help button its accessible name in the current language (called after each render, like applyI18nStatic) — writes only what differs.
    function helpHydrate(scope) {
      (scope || document).querySelectorAll('.help-btn[data-help]').forEach((b) => {
        const id = b.getAttribute('data-help');
        if (!b.hasAttribute('aria-haspopup')) { b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', current && current.btn === b ? 'true' : 'false'); }
        const l = label(id); if (b.getAttribute('aria-label') !== l) b.setAttribute('aria-label', l);
        const ti = tr('help.open'); if (b.title !== ti) b.title = ti;
        const known = !!helpContent(id); if (b.hidden === known) b.hidden = !known; // no words, no button
      });
    }

    function build(c) {
      pop.textContent = '';
      const head = mk('div', 'help-head');
      const title = mk('h4', 'help-title', c.title || tr('help.open')); title.id = 'helpPopTitle';
      const x = mk('button', 'help-x', '×'); x.type = 'button'; x.setAttribute('aria-label', tr('help.close')); x.setAttribute('data-help-close', '');
      head.append(title, x);
      const body = mk('div', 'help-body');
      const sec = (name, text, cls) => { if (!text) return; const s = mk('div', 'help-sec' + (cls ? ' ' + cls : '')); s.append(mk('div', 'help-lbl', tr('help.' + name)), mk('p', 'help-txt', text)); body.append(s); };
      sec('what', c.what);
      sec('why', c.why);
      if (c.examples.length) {
        const s = mk('div', 'help-sec'); s.append(mk('div', 'help-lbl', tr('help.ex')));
        const ul = mk('ul', 'help-ex'); c.examples.forEach((e) => ul.append(mk('li', null, e))); s.append(ul); body.append(s);
      }
      sec('do', c.todo, 'help-do');
      pop.append(head, body);
      pop.setAttribute('aria-labelledby', 'helpPopTitle');
    }

    // The vertical bar pinned to the left (the Console rail: `#tabs` docked under <body>), only when it is one — a top bar or a bottom bar is not.
    function railRect() {
      const t = document.getElementById('tabs');
      if (!t || !t.isConnected) return null;
      try {
        if (window.getComputedStyle(t).position !== 'fixed') return null;
        const r = t.getBoundingClientRect();
        return r.width > 0 ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null;
      } catch { return null; }
    }

    function place() {
      if (!pop || !current) return;
      if (!current.btn.isConnected) { // a re-render swapped the button: find its twin (same id, same rank), else give up
        const twins = [...document.querySelectorAll('.help-btn[data-help="' + current.id.replace(/["\\]/g, '') + '"]')];
        const twin = twins[Math.min(current.index, twins.length - 1)];
        if (!twin) return close(false);
        current.btn = twin; twin.setAttribute('aria-expanded', 'true');
      }
      const r = current.btn.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return close(false); // its tab or section was hidden
      // the visible area: the visual viewport when the browser has one (a page that overflows sideways, a pinch-zoom), else the window
      const vv = window.visualViewport;
      let view = vv && vv.width ? { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width, h: vv.height } : { x: 0, y: 0, w: document.documentElement.clientWidth || window.innerWidth, h: window.innerHeight };
      view = helpView(view, railRect());
      pop.style.maxHeight = ''; pop.style.width = Math.min(MAX_W, view.w - 2 * MARGIN) + 'px';
      const natural = { w: pop.offsetWidth, h: pop.scrollHeight + (pop.offsetHeight - pop.clientHeight) };
      const p = helpPlace({ left: r.left, top: r.top, width: r.width, height: r.height }, natural, view);
      pop.style.width = p.width + 'px'; pop.style.left = p.left + 'px'; pop.style.top = p.top + 'px'; pop.style.maxHeight = p.maxH + 'px';
      pop.dataset.side = p.side;
    }

    function open(btn) {
      const id = btn.getAttribute('data-help'); const c = helpContent(id); if (!c) return;
      if (!pop) {
        pop = mk('div', 'help-pop'); pop.setAttribute('role', 'dialog'); pop.tabIndex = -1; pop.id = 'helpPop'; pop.hidden = true;
        document.body.append(pop);
      }
      if (current) current.btn.setAttribute('aria-expanded', 'false');
      const all = [...document.querySelectorAll('.help-btn[data-help="' + id.replace(/["\\]/g, '') + '"]')];
      current = { btn, id, index: Math.max(0, all.indexOf(btn)) };
      build(c); pop.hidden = false; pop.style.visibility = 'hidden'; pop.style.top = '0px'; pop.style.left = '0px';
      btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', 'helpPop');
      place(); pop.style.visibility = ''; pop.scrollTop = 0;
      try { pop.focus({ preventScroll: true }); } catch { /* an old browser */ }
      if (!observer && typeof MutationObserver !== 'undefined') observer = new MutationObserver(() => { if (!current) return; if (!current.btn.isConnected) place(); else if (current.btn.getAttribute('aria-expanded') !== 'true') current.btn.setAttribute('aria-expanded', 'true'); });
      if (observer) observer.observe(document.body, { childList: true, subtree: true });
    }
    function close(refocus) {
      if (!pop || !current) return;
      const b = current.btn; current = null; pop.hidden = true;
      b.setAttribute('aria-expanded', 'false');
      if (observer) observer.disconnect();
      if (refocus !== false && b.isConnected) { try { b.focus({ preventScroll: true }); } catch { /* ignore */ } }
    }

    document.addEventListener('click', (e) => {
      const tgt = e.target && e.target.closest ? e.target : null; if (!tgt) return;
      const btn = tgt.closest('.help-btn[data-help]');
      if (btn) {
        // Inside a label, a card or a link the click must not also toggle the checkbox or open the card.
        e.preventDefault(); e.stopPropagation();
        if (current && current.btn === btn) close(true); else open(btn);
        return;
      }
      if (!current) return;
      if (tgt.closest('[data-help-close]')) { close(true); return; }
      if (!pop.contains(tgt)) close(false); // outside: close, leave the focus where the click put it
    }, true);
    document.addEventListener('keydown', (e) => {
      if (!current) return;
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); e.stopPropagation(); close(true); return; }
      if (e.key === 'Tab' && pop && pop.contains(document.activeElement)) { // the popover holds one control (the ×): keep Tab on the dialog, then let it leave
        const x = pop.querySelector('[data-help-close]');
        if (x && !e.shiftKey && document.activeElement === x) { e.preventDefault(); close(true); }
      }
    }, true);
    let raf = 0; const again = () => { if (!current || raf) return; raf = requestAnimationFrame(() => { raf = 0; place(); }); };
    window.addEventListener('resize', again);
    window.addEventListener('scroll', again, true);
    if (window.visualViewport) { window.visualViewport.addEventListener('resize', again); window.visualViewport.addEventListener('scroll', again); }
    // Another tab or a drawer takes over: the popover belongs to what is on screen.
    window.addEventListener('popstate', () => close(false));

    Object.assign(api, { helpButton, helpHydrate, helpOpen: open, helpClose: close, helpIsOpen: () => !!current });
    root.helpButton = helpButton; root.helpHydrate = helpHydrate; root.helpClose = close;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpectoHelp = api;
})(typeof window !== 'undefined' ? window : globalThis);
