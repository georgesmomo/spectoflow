'use strict';
(function (root) {
  const STATUSES = ['todo', 'in_progress', 'to_validate', 'to_analyze', 'done', 'blocked'];
  // The words an agent (or a person) really writes after `%` in a plan line — `%in-progress`, `%review`, `%doing` — mapped to the
  // six statuses the dashboard knows. Without this a task marked `%in-progress` counted for nothing: the KPI said 0 while the app was
  // being built (D92). Unknown words are kept as they are. store.js applies the same map when it reads a plan.
  const ALIASES = {
    in_progress: ['in_progress', 'inprogress', 'progress', 'doing', 'wip', 'started', 'active', 'ongoing', 'working', 'in_work', 'in_development', 'building'],
    to_validate: ['to_validate', 'tovalidate', 'validate', 'validation', 'review', 'in_review', 'to_review', 'needs_review', 'ready_for_review', 'awaiting_review', 'awaiting_validation', 'pending_review', 'pending_validation'],
    to_analyze: ['to_analyze', 'to_analyse', 'toanalyze', 'analyze', 'analyse', 'analysis', 'needs_analysis', 'to_clarify'],
    todo: ['todo', 'to_do', 'open', 'planned', 'backlog', 'pending', 'new', 'ready'],
    blocked: ['blocked', 'block', 'stuck', 'on_hold', 'hold', 'waiting'],
    done: ['done', 'complete', 'completed', 'closed', 'finished', 'resolved'],
  };
  const ALIAS_OF = {};
  Object.keys(ALIASES).forEach((k) => ALIASES[k].forEach((w) => { ALIAS_OF[w] = k; }));
  const normalizeStatus = (v) => { const w = String(v == null ? '' : v).trim().toLowerCase().replace(/[\s-]+/g, '_'); return ALIAS_OF[w] || (w || 'todo'); };

  // A flow run (project.read → flow.run) in the words of the "work in progress" bar: is it going on, which step is it on, is it waiting for
  // the person, how far along. Pure — `now` is passed in so a test (and the clock of a browser) decide what "stale" means.
  const LIVE = ['running', 'awaiting_approval', 'awaiting_answer'];
  const STALE_MS = 30 * 60 * 1000; // a run nobody has touched for this long is probably abandoned: still shown, said so
  function flowActivity(run, now) {
    if (!run || !run.nodes) return null;
    const order = Array.isArray(run.order) && run.order.length ? run.order : Object.keys(run.nodes);
    const steps = order.filter((id) => run.nodes[id]).map((id) => ({ id, name: id, ...run.nodes[id] }));
    const planned = steps.filter((n) => n.state !== 'skipped');
    const done = planned.filter((n) => n.state === 'done').length;
    const byState = (...st) => steps.find((n) => st.includes(n.state));
    const current = byState('running') || byState('awaiting_answer') || byState('awaiting_approval') || null;
    const waiting = byState('awaiting_answer', 'awaiting_approval') || null;
    const next = !current ? planned.find((n) => n.state === 'pending') || null : null;
    const updated = Date.parse(run.updatedAt) || 0;
    const active = LIVE.includes(run.status);
    const stale = active && now != null && updated && (now - updated) > STALE_MS;
    return {
      id: run.id, status: run.status, driver: run.driver, request: run.request, task: run.task || null, by: run.by || null, active, stale: !!stale,
      done, total: planned.length, current, next, waiting, waitingFor: waiting ? (waiting.state === 'awaiting_answer' ? 'answer' : 'approval') : null,
      startedAt: run.createdAt || null, updatedAt: run.updatedAt || null, steps,
      finished: ['done', 'cancelled', 'failed'].includes(run.status),
    };
  }

  const allTasks = (p) => (p.plans || []).flatMap((pl) => pl.phases.flatMap((ph) => ph.tasks.map((t) => ({ ...t, file: pl.file }))));
  function stats(p) {
    p = p || {};
    const tasks = allTasks(p);
    const total = tasks.length;
    const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    tasks.forEach((t) => { const st = normalizeStatus(t.status); t.status = st; if (byStatus[st] === undefined) byStatus[st] = 0; byStatus[st]++; });
    const done = byStatus.done || 0;
    const pct = total ? Math.round((done / total) * 100) : 0;
    // D96a: a finished task waits in to_validate until the person validates it. `done` / `pct` stay the VALIDATED share (custom dashboards bind them);
    // `built` / `builtPct` is what the agent has built (done + to_validate) — the headline of the dashboard.
    const built = done + (byStatus.to_validate || 0);
    const builtPct = total ? Math.round((built / total) * 100) : 0;
    const phases = (p.plans || []).flatMap((pl) => pl.phases.map((ph) => {
      const d = ph.tasks.filter((t) => t.status === 'done').length, tot = ph.tasks.length;
      const b = d + ph.tasks.filter((t) => t.status === 'to_validate').length;
      return { title: ph.title, file: pl.file, done: d, total: tot, pct: tot ? Math.round((d / tot) * 100) : 0, built: b, builtPct: tot ? Math.round((b / tot) * 100) : 0 };
    }));
    const toAsk = tasks.filter((t) => t.status === 'to_validate' || t.status === 'to_analyze')
      .map((t) => ({ id: t.id, title: t.title, status: t.status, file: t.file }));
    const now = (typeof Date !== 'undefined') ? Date.now() : null;
    const flow = flowActivity(p.flow && p.flow.run, now);
    const rt = p.runtime || {};
    const agents = (rt.agents || []);
    const last = agents.length ? agents[agents.length - 1] : null;
    const running = {
      agents: agents.filter((a) => a.status === 'running').length,
      lastRun: last ? { tool: last.tool, status: last.status } : null,
      orchestration: rt.orchestration || null,
      flow: flow && flow.active ? flow : null,
    };
    return { total, done, pct, built, builtPct, byStatus, phases, toAsk, running, flow, statuses: STATUSES };
  }
  // One page of a list, for the pagers (D99b: the Costs tab's run history). `page` is 1-based and clamped; the window is 0-based [offset, offset+size).
  // → { page, pages, size, offset, from, to, total }  (from/to are the 1-based numbers shown: "21–40 of 87"; both 0 for an empty list)
  function pageWindow(total, page, size) {
    const n = Math.max(0, Math.floor(Number(total)) || 0), sz = Math.max(1, Math.floor(Number(size)) || 20);
    const pages = Math.max(1, Math.ceil(n / sz));
    const pg = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
    const offset = (pg - 1) * sz;
    return { page: pg, pages, size: sz, offset, from: n ? offset + 1 : 0, to: Math.min(n, offset + sz), total: n };
  }
  const api = { stats, STATUSES, normalizeStatus, flowActivity, LIVE, STALE_MS, pageWindow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpectoStats = api;
})(typeof window !== 'undefined' ? window : globalThis);
