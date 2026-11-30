'use strict';
// Inline-SVG line icons for the navigation, the quick actions and the workflow steps. stroke=currentColor, so an icon takes the colour of its tab.
(function (root) {
  // Small 18-unit icons (quick actions, workflow steps).
  const wrap = (inner, extra) => `<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra ? ' ' + extra : ''}>${inner}</svg>`;

  // The navigation set (D98b): ONE 24-unit grid, stroke 2, round caps and joins, no fill but the odd dot. Each icon is the thing the
  // page is about (a kanban, a speech bubble, an inbox, a folder...) and is keyed by the TAB id (`agents` / `settings` stay as aliases:
  // a custom dashboard names its icon with them). test/dashboard-nav-drawer.test.js holds the set to that.
  const nav = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
  const NAV = {
    // a kanban: a frame with three columns of different heights
    board: nav('<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 7.5v8"/><path d="M12 7.5v4"/><path d="M16 7.5v6"/>'),
    // a speech bubble with its three dots
    chat: nav('<path d="M20.5 11.5a8 8 0 0 1-11.7 7.1L3.8 20l1.3-4.4A8 8 0 1 1 20.5 11.5z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/>'),
    // an inbox tray: what is waiting for you
    requests: nav('<path d="M3 13.5 5.6 6a2 2 0 0 1 1.9-1.4h9a2 2 0 0 1 1.9 1.4L21 13.5"/><path d="M3 13.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4.5"/><path d="M3 13.5h5.2l1.3 2.5h5l1.3-2.5H21"/>'),
    // a warning triangle: something needs a look
    attention: nav('<path d="M10.3 4.2 2.5 17.6A2 2 0 0 0 4.2 20.6h15.6a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>'),
    // a list: bullets and lines
    backlog: nav('<path d="M9 6h12"/><path d="M9 12h12"/><path d="M9 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>'),
    // boxes joined by a path: the steps of a flow
    workflow: nav('<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><path d="M6.5 10v3.5a2.5 2.5 0 0 0 2.5 2.5h5"/>'),
    // a robot head: the agents (and their skills)
    team: nav('<rect x="4" y="8" width="16" height="12" rx="3.5"/><path d="M12 8V4.8"/><path d="M12 3.6h.01"/><path d="M2 13v3M22 13v3"/><path d="M9 13.5h.01M15 13.5h.01"/><path d="M9.5 17h5"/>'),
    // a folder: the project files
    connections: nav('<path d="M9 3v4M15 3v4"/><path d="M6 7h12v3a6 6 0 0 1-12 0z"/><path d="M12 16v5"/>'),
    files: nav('<path d="M3 7a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.6.8l1 1.2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
    // a coin: what the agents cost
    costs: nav('<circle cx="12" cy="12" r="9"/><path d="M14.7 9.3c-.4-1-1.4-1.6-2.7-1.6-1.6 0-2.7.9-2.7 2.1 0 2.9 5.4 1.4 5.4 4.4 0 1.3-1.1 2.2-2.7 2.2-1.4 0-2.4-.7-2.8-1.7"/><path d="M12 6v1.7M12 16.3V18"/>'),
    // a sticky note with a folded corner
    notes: nav('<path d="M5 3h14a2 2 0 0 1 2 2v9l-7 7H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 21v-5a2 2 0 0 1 2-2h5"/><path d="M7 8h10M7 12h5"/>'),
    // a calendar: the day's meeting
    meeting: nav('<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18"/><path d="M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>'),
    // a circled i
    info: nav('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.6h.01"/>'),
    // an open book: the documentation
    docs: nav('<path d="M12 6.5C10 4.9 6.6 4.4 2.5 5v13c4.1-.6 7.5-.1 9.5 1.5 2-1.6 5.4-2.1 9.5-1.5V5c-4.1-.6-7.5-.1-9.5 1.5z"/><path d="M12 6.5v13"/>'),
    // a brain: what spectoflow remembers
    brain: nav('<path d="M12 18V5"/><path d="M15 13a4.2 4.2 0 0 1-3-4 4.2 4.2 0 0 1-3 4"/><path d="M17.6 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.6 1.5"/><path d="M18 5.1a4 4 0 0 1 2.5 5.8"/><path d="M18 18a4 4 0 0 0 2-7.5"/><path d="M20 17.5A4 4 0 1 1 12 18a4 4 0 1 1-8-.5"/><path d="M6 18a4 4 0 0 1-2-7.5"/><path d="M6 5.1a4 4 0 0 0-2.5 5.8"/>'),
    // sliders: your preferences
    personalize: nav('<path d="M4 7h9M17 7h3"/><path d="M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  };

  const ICON = Object.assign({}, NAV, {
    agents: NAV.team, settings: NAV.personalize,
    // play triangle — run
    run: wrap('<path d="M5.4 3.6v10.8l9-5.4z" fill="currentColor" stroke="none"/>'),
    // crescent moon — theme toggle
    theme: wrap('<path d="M14.6 10.8A5.6 5.6 0 0 1 7.2 3.4 5.7 5.7 0 1 0 14.6 10.8z"/>'),
  });
  ICON.NAV_IDS = Object.keys(NAV);

  // Representative icons for workflow pipeline steps, resolved from the step name.
  const WF = {
    brainstorm: wrap('<path d="M6.4 12.2a4.3 4.3 0 1 1 5.2 0c-.5.4-.8.9-.9 1.5H7.3c-.1-.6-.4-1.1-.9-1.5z"/><line x1="7.2" y1="15.4" x2="10.8" y2="15.4"/>'),
    analysis:   wrap('<circle cx="7.8" cy="7.8" r="4"/><line x1="10.8" y1="10.8" x2="15" y2="15"/>'),
    spec:       wrap('<path d="M5 2.5h5l3 3v10H5z"/><path d="M10 2.5v3h3"/><line x1="6.8" y1="9" x2="11" y2="9"/><line x1="6.8" y1="11.5" x2="11" y2="11.5"/>'),
    plan:       wrap('<rect x="4" y="3.4" width="10" height="12" rx="1.4"/><path d="M6.8 3.4V3a1.1 1.1 0 0 1 1.1-1.1h2.2A1.1 1.1 0 0 1 11.2 3v.4"/><path d="M6.4 8.2 7.3 9 9 7"/><line x1="10.4" y1="8" x2="11.7" y2="8"/><line x1="6.4" y1="11.6" x2="11.7" y2="11.6"/>'),
    develop:    wrap('<path d="M6.4 5.6 3 9l3.4 3.4"/><path d="M11.6 5.6 15 9l-3.4 3.4"/>'),
    unit:       wrap('<circle cx="9" cy="9" r="6.2"/><path d="M6.2 9.2 8 11l3.9-4.1"/>'),
    integration:wrap('<path d="M7.2 12.1 5.9 13.4a2.4 2.4 0 0 1-3.3-3.3L4 8.7"/><path d="M10.8 5.9 12.1 4.6a2.4 2.4 0 0 1 3.3 3.3L14 9.3"/><line x1="7.4" y1="10.6" x2="10.6" y2="7.4"/>'),
    e2e:        wrap('<rect x="2.8" y="3.6" width="12.4" height="8.2" rx="1.2"/><line x1="7" y1="15" x2="11" y2="15"/><line x1="9" y1="11.8" x2="9" y2="15"/><line x1="2.8" y1="6.4" x2="15.2" y2="6.4"/>'),
    review:     wrap('<path d="M2.4 9S5 4.6 9 4.6 15.6 9 15.6 9 13 13.4 9 13.4 2.4 9 2.4 9z"/><circle cx="9" cy="9" r="2.1"/>'),
    security:   wrap('<path d="M9 2.4 3.6 4.6v4.2c0 3.2 2.2 5.5 5.4 6.8 3.2-1.3 5.4-3.6 5.4-6.8V4.6z"/><path d="M6.6 9l1.8 1.8 3-3.4"/>'),
    deploy:     wrap('<path d="M15.6 2.4 8.2 9.2"/><path d="M15.6 2.4 11.1 15.6 8.2 9.2 2.4 6.6z"/>'),
    fallback:   wrap('<circle cx="9" cy="9" r="3.4"/>'),
  };
  ICON.wf = function (name) {
    const n = String(name || '').toLowerCase();
    if (/brainstorm|idea/.test(n)) return WF.brainstorm;
    if (/analy/.test(n)) return WF.analysis;
    if (/spec/.test(n)) return WF.spec;
    if (/plan/.test(n)) return WF.plan;
    if (/develop|implement|\bcode\b|build/.test(n)) return WF.develop;
    if (/integration/.test(n)) return WF.integration;
    if (/end.?to.?end|e2e/.test(n)) return WF.e2e;
    if (/unit/.test(n) || /\btest/.test(n)) return WF.unit;
    if (/secur/.test(n)) return WF.security;
    if (/review/.test(n)) return WF.review;
    if (/deploy|deliver|ship|release|publish/.test(n)) return WF.deploy;
    return WF.fallback;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = ICON;
  else root.ICON = ICON;
})(typeof window !== 'undefined' ? window : globalThis);
