'use strict';
/*
 * The flow run, seen from the dashboard (D92). Three things the owner could not see while Claude Code drove the whole run from
 * its own terminal (`spectoflow next` / `done`, driver:'agent'):
 *   - that work was going on at all → the "work in progress" bar on the Board, the sync indicator, a notification at the end;
 *   - what the run really did → the Workflow tab shows the RUN'S plan (each step planned / running / done / skipped, with the
 *     real reason and the hand-off note) when a run exists, and the workflow.md view otherwise;
 *   - what a step is → one side drawer, in plain words (what it does, who, how, its rules, and what happened in this run).
 * It reads project.read → `flow.run` (lib/flow/index.js overview) through SpectoStats.flowActivity (a tested pure function).
 *
 * A classic script loaded BEFORE app.js: it only defines functions, and uses app.js's globals (P, el, t, navigateTab, …) when
 * they are called, never while this file is being evaluated.
 */

let wfView = null; // 'run' | 'file' | null (= the run's plan when a run exists, else the file) — which of the two the Workflow tab shows
let openStepId = null; // the step whose drawer is open (its workflow id), null = none
let lastStepSig = '';

const fvRun = () => (typeof P !== 'undefined' && P && P.flow && P.flow.run) || null;
const fvActivity = () => SpectoStats.flowActivity(fvRun(), Date.now());
// Which of the two views the Workflow tab shows right now.
function wfShowRun() { return !!fvRun() && wfView !== 'file'; }

// ---- time, in the viewer's language, without a re-render: a span carrying data-fv-* is refreshed by fvTick() every 20 s ----
function fvRel(iso) {
  const ms = Date.parse(iso); if (!ms) return '';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  try {
    const rtf = new Intl.RelativeTimeFormat(typeof currentLang === 'string' ? currentLang : 'en', { numeric: 'auto' });
    if (sec < 45) return rtf.format(0, 'second');
    if (sec < 3600) return rtf.format(-Math.round(sec / 60), 'minute');
    if (sec < 86400) return rtf.format(-Math.round(sec / 3600), 'hour');
    return rtf.format(-Math.round(sec / 86400), 'day');
  } catch (_) { return fmtDur(sec * 1000); }
}
function fvTimeSpan(key, iso, cls) {
  const s = el('span', cls || null, t(key, { when: fvRel(iso) }));
  s.dataset.fvKey = key; s.dataset.fvIso = iso;
  return s;
}
function fvTick() {
  document.querySelectorAll('[data-fv-iso]').forEach((n) => { const v = t(n.dataset.fvKey, { when: fvRel(n.dataset.fvIso) }); if (n.textContent !== v) n.textContent = v; });
}
setInterval(fvTick, 20000);

const fvDuration = (a, b) => { const x = Date.parse(a), y = Date.parse(b); return x && y && y >= x ? fmtDur(y - x) : ''; };

// ---- who is working (D94): the agent, its model, the persona and the skill of the step ----
// `by` is what the agent said with `next --by --model` (run.by, or the step's own); the persona and the skill come from the workflow and the
// installed agents. Whatever is not known is left out — never a guess.
function fvWhoParts(by, stepId) {
  const parts = [];
  if (by && (by.label || by.agent)) parts.push(by.label || by.agent);
  if (by && by.model) parts.push(by.model);
  const step = stepId && (P.workflow || []).find((x) => x.id === stepId);
  if (step) {
    const persona = step.cap && (P.agents || []).find((a) => a.capability === step.cap);
    if (persona) parts.push(t('who.persona', { persona: persona.title || persona.name }));
    if (step.skill) parts.push(t('who.skill', { skill: step.skill }));
  }
  return parts;
}
// "claude-code" → "Claude Code", "me" → "you": how a history entry names who did it (the ids are those of lib/flow/who.js).
const FV_AGENTS = { 'claude-code': 'Claude Code', claude: 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', gemini: 'Gemini CLI', cursor: 'Cursor', opencode: 'OpenCode', copilot: 'GitHub Copilot', kiro: 'Kiro', goose: 'Goose', droid: 'Factory Droid', auggie: 'Auggie', antigravity: 'Antigravity', kimi: 'Kimi' };
function fvAgentLabel(id) { return id === 'me' ? t('task.history.me') : id === 'spectoflow' ? 'spectoflow' : (FV_AGENTS[id] || id); }
function fvWho(by, stepId, cls) {
  const parts = fvWhoParts(by, stepId);
  if (!parts.length) return null;
  const box = el('span', cls || 'who');
  box.append(el('span', 'who-k', t('who.label')), el('span', 'who-v', parts.join(' · ')));
  return box;
}

// ---- the agent works in a git worktree of its own and the dashboard shows THAT work (lib/follow.js, D94) ----
let followBusy = false, followError = '', followDone = null;
async function fvBring() {
  const f = P && P.followed; if (!f || followBusy) return;
  followBusy = true; followError = ''; renderFollow();
  try {
    const r = await fetch(withProject('/api/follow/bring'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branch: f.branch }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || t('follow.error'));
    followDone = d.branch || f.branch;
    setTimeout(() => { followDone = null; renderFollow(); }, 9000);
  } catch (e) { followError = e.message; }
  followBusy = false; renderFollow();
}
function fvFollowBar() {
  const f = P && P.followed;
  if (!f && followDone) {
    const ok = el('div', 'follow-bar is-done'); ok.setAttribute('role', 'status');
    ok.append(el('span', 'follow-ic', '✓'), el('div', 'follow-body', t('follow.done', { branch: followDone })));
    return ok;
  }
  if (!f) return null;
  const run = P.flow && P.flow.run;
  const agent = (run && run.by && (run.by.label || run.by.agent)) || t('follow.agent');
  const box = el('div', 'follow-bar' + (f.working ? ' is-working' : '')); box.setAttribute('role', 'status');
  box.append(el('span', 'follow-ic', '⎇'));
  const body = el('div', 'follow-body');
  const lead = el('p', 'follow-lead');
  lead.append(el('b', null, t(f.working ? 'follow.lead.working' : 'follow.lead.idle', { agent, branch: f.branch || '?' })), document.createTextNode(' ' + t('follow.rest')));
  helpAdd(lead, 'board.follow');
  body.append(lead);
  const meta = el('div', 'follow-meta');
  if (f.working) meta.append(el('span', 'follow-live', t('follow.working')));
  if (f.ahead) meta.append(el('span', null, t('follow.ahead', { n: f.ahead })));
  meta.append(el('span', null, t('follow.safe')));
  body.append(meta);
  if (followError) body.append(el('p', 'follow-err', followError));
  box.append(body);
  if (REMOTE) box.append(el('p', 'follow-remote', t('follow.remote')));
  else {
    const b = el('button', 'btn primary follow-go', t(followBusy ? 'follow.bringing' : 'follow.bring')); b.type = 'button';
    b.disabled = followBusy || !!f.working; if (f.working) b.title = t('follow.wait');
    b.addEventListener('click', fvBring);
    box.append(b);
  }
  return box;
}
function renderFollow() {
  const slot = document.getElementById('followBar'); if (!slot) return;
  const b = fvFollowBar();
  const twin = document.createElement('div'); if (b) twin.append(b);
  patchKids(slot, twin);
  if (slot.hidden === !!b) slot.hidden = !b;
}

// ---- the "work in progress" bar (Board) ----
function fvTitle(a) {
  const w = a.waiting;
  if (w && a.waitingFor === 'approval') return t('live.waitingApproval', { step: w.name });
  if (w && a.waitingFor === 'answer') return t('live.waitingAnswer', { step: w.name });
  if (a.current) return t('live.working', { step: a.current.name, n: Math.min(a.total, a.done + 1), total: a.total });
  if (a.next) return t('live.between', { step: a.next.name });
  return t('live.generic');
}
// The question card in the chat (the Chat tab), focused.
function fvGoToQuestion() {
  navigateTab('chat');
  setTimeout(() => { const card = document.querySelector('#chatTabLog .ask-card, #chatTabLog .approval'); if (card) { card.scrollIntoView({ block: 'center' }); const f = card.querySelector('input,textarea,button'); if (f) f.focus(); } }, 120);
}
function fvBanner() {
  const a = fvActivity(); if (!a || !a.active) return null;
  const box = el('div', 'live-bar st-' + a.status + (a.stale ? ' is-stale' : '') + (a.waiting ? ' is-waiting' : ''));
  box.setAttribute('role', 'status');
  const head = el('div', 'live-head');
  head.append(el('span', 'live-dot'), el('span', 'live-title', fvTitle(a)));
  helpAdd(head, 'board.live');
  const go = el('button', 'btn live-go', t('live.viewSteps')); go.type = 'button';
  go.addEventListener('click', () => { wfView = null; navigateTab('workflow'); });
  head.append(go);
  box.append(head);
  if (a.request) box.append(el('div', 'live-req', wfShort(a.request, 200)));
  const meta = el('div', 'live-meta');
  meta.append(el('span', 'live-by', t(a.driver === 'agent' ? 'live.byAgent' : 'live.byDashboard')));
  const who = fvWho((a.current && a.current.by) || a.by, a.current && a.current.id, 'who live-who'); if (who) meta.append(who);
  if (a.startedAt) meta.append(fvTimeSpan('live.started', a.startedAt));
  if (a.updatedAt) meta.append(fvTimeSpan('live.lastActivity', a.updatedAt));
  box.append(meta);
  if (a.stale) box.append(el('div', 'live-stale', t('live.stale')));
  // A step waiting for the person: the same buttons as the chat card and the run bar (agentGate / flowGateButtons, D90).
  const ag = typeof agentGate === 'function' ? agentGate() : null;
  if (ag && ag.run === a.id) {
    const row = el('div', 'live-ask');
    row.append(el('span', 'live-ask-txt', t('approval.flowNote')));
    row.append(flowGateButtons(ag));
    box.append(row);
  } else if (typeof terminalAskNow === 'function' && terminalAskNow()) {
    // A question the agent put in its terminal (`spectoflow ask`, D93): the card in the chat has the options.
    const ta = terminalAskNow();
    const row = el('div', 'live-ask');
    row.append(el('span', 'live-ask-txt', t(ta.kind === 'approval' ? 'ask.terminalValidate' : 'ask.terminalAsks', { agent: agentName(ta.agent) }) + ' — ' + wfShort(ta.question, 140)));
    box.append(row);
  } else if (a.waitingFor === 'approval' && typeof gateQuestionPending === 'function' && gateQuestionPending()) {
    // The agent asked "do you approve?" itself: its question in the chat is the one thing to answer, not a second Approve here (D101).
    const row = el('div', 'live-ask');
    row.append(el('span', 'live-ask-txt', t('live.answerBelow')));
    const b = el('button', 'btn', t('wf.run.answer')); b.type = 'button'; b.addEventListener('click', () => fvGoToQuestion());
    row.append(b);
    box.append(row);
  } else if (a.waitingFor === 'answer') {
    const row = el('div', 'live-ask');
    row.append(el('span', 'live-ask-txt', a.driver === 'agent' ? t('live.askTerminal') : (a.waiting.question || t('live.askChat'))));
    if (a.driver !== 'agent') { const b = el('button', 'btn', t('wf.run.answer')); b.type = 'button'; b.addEventListener('click', () => navigateTab('chat')); row.append(b); }
    box.append(row);
  }
  const track = el('div', 'wf-runtrack'); track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', String(a.total)); track.setAttribute('aria-valuenow', String(a.done));
  const fill = el('div', 'wf-runfill'); fill.style.width = (a.total ? Math.round(a.done / a.total * 100) : 0) + '%'; track.append(fill);
  const prog = el('div', 'live-prog'); prog.append(track, el('span', 'live-prog-n', t('wf.run.progress', { done: a.done, total: a.total })));
  box.append(prog);
  if ('Notification' in window && Notification.permission === 'default') {
    const n = el('button', 'btn btn-xs live-notify', t('live.notifyMe')); n.type = 'button';
    n.addEventListener('click', () => { try { Notification.requestPermission().then(() => { if (P) renderLive(); }); } catch (_) {} });
    box.append(n);
  }
  return box;
}
function renderLive() {
  const slot = document.getElementById('liveBar'); if (!slot) return;
  const b = fvBanner();
  // patched, not replaced: the pulsing dot must not restart at every refresh
  const twin = document.createElement('div'); if (b) twin.append(b);
  patchKids(slot, twin);
  if (slot.hidden === !!b) slot.hidden = !b;
  updateSyncLabel();
}
// "live" / "working · Develop" / "offline" for the dot next to the project name.
function updateSyncLabel() {
  const s = document.getElementById('sync'), l = document.getElementById('syncLabel'); if (!s || !l) return;
  const off = s.classList.contains('offline');
  const a = P ? fvActivity() : null;
  const working = !off && a && a.active;
  s.classList.toggle('is-working', !!working);
  const text = off ? 'offline' : working ? (a.waiting ? t('live.syncWaiting') : t('live.syncWorking', { step: (a.current || a.next || {}).name || '…' })) : 'live';
  if (l.textContent !== text) l.textContent = text;
  s.title = working ? fvTitle(a) : '';
}
// A notification when a run that was going on ends (only while this tab is in the background — notify() decides).
let fvPrev = null;
function fvNotifyEnd() {
  const a = P ? fvActivity() : null;
  const cur = a ? { id: a.id, status: a.status } : null;
  if (fvPrev && a && fvPrev.id === a.id && SpectoStats.LIVE.includes(fvPrev.status) && !a.active) {
    const name = P.projectName || 'spectoflow';
    notify(t(a.status === 'done' ? 'notify.flowDone' : 'notify.flowStopped', { project: name }), wfShort(a.request || '', 120));
  }
  fvPrev = cur;
}

// ---- Workflow tab: the run's plan ----
const FV_STATE_ICON = { done: '✓', running: '●', awaiting_approval: '!', awaiting_answer: '?', skipped: '–', failed: '✕', blocked: '✕', pending: '', interrupted: '‖', paused: '‖', cancelled: '–' };
function fvStateLabel(s) { return s === 'pending' ? t('rv.planned') : t('wf.state.' + s); }
function fvStepNote(a, n) {
  if (n.state === 'done') return n.summary ? { text: n.summary, kind: 'note' } : { text: t('rv.noNote'), kind: 'muted' };
  if (n.state === 'skipped') return { text: fvWhy(n), kind: 'why' };
  if (n.state === 'running') return { text: n.startedAt ? t('rv.runningSince', { when: fvRel(n.startedAt) }) : t('rv.running'), kind: 'live', since: n.startedAt };
  if (n.state === 'awaiting_approval') return { text: t(n.stage === 'signoff' ? 'rv.waitSignoff' : 'rv.waitApproval'), kind: 'ask' };
  if (n.state === 'awaiting_answer') return { text: n.question || t('rv.waitAnswer'), kind: 'ask' };
  if (n.state === 'pending') return { text: a.next && a.next.id === n.id ? t('rv.upNext') : t('rv.notYet'), kind: 'muted' };
  return { text: n.reason || '', kind: 'muted' };
}
// Steps switched on after their place in the run had passed (D97d): a catch-up that runs now, a step that waits for the next request, a step that
// will run at the agent's next turn (the run is finished).
function fvLateChips(n) {
  const out = [];
  const chip = (label, tip) => { const c = el('span', 'wf-opt is-added', t(label)); c.title = t(tip); out.push(c); };
  if (n.catchUp) chip('wf.catchUp', 'wf.catchUpTip');
  if (n.state === 'skipped' && n.whyCode === 'enabled-late') chip('wf.appliesNext', 'wf.appliesNextTip');
  if (n.state === 'skipped' && n.whyCode === 'catch-up-pending') chip('wf.appliesTurn', 'wf.appliesTurnTip');
  return out;
}
function fvRunPlan(run) {
  const a = SpectoStats.flowActivity(run, Date.now());
  const list = el('ol', 'rv-steps');
  a.steps.forEach((n, i) => {
    const li = el('li', 'rv-step st-' + n.state + (openStepId === n.id ? ' is-selected' : ''));
    li.dataset.step = n.id; li.tabIndex = 0; li.setAttribute('role', 'button');
    const dot = el('span', 'rv-dot', FV_STATE_ICON[n.state] || String(i + 1)); dot.setAttribute('aria-hidden', 'true');
    li.append(dot);
    const main = el('div', 'rv-main');
    const top = el('div', 'rv-top');
    top.append(el('span', 'rv-name', n.name), el('span', 'wf-state st-' + n.state, fvStateLabel(n.state) + (n.loops ? ` ↺ ${n.loops}/${n.max || 3}` : '')));
    if (n.added) { const ad = el('span', 'wf-opt is-added', t('wf.added')); ad.title = t('wf.addedTip'); top.append(ad); }
    fvLateChips(n).forEach((c) => top.append(c));
    if (n.state === 'running') top.append(el('span', 'rv-now', t('wf.inProgress')));
    const dur = n.endedAt ? fvDuration(n.startedAt, n.endedAt) : '';
    if (dur) top.append(el('span', 'rv-dur', dur));
    if (n.check) top.append(el('span', 'rv-check ' + (n.check.ok ? 'ok' : 'bad'), (n.check.ok ? '✓ ' : '✕ ') + t('rv.check.' + n.check.kind)));
    main.append(top);
    const note = fvStepNote(a, n);
    if (note.text) {
      const e = el('div', 'rv-note k-' + note.kind, wfShort(note.text, 320));
      if (note.since) { e.dataset.fvIso = note.since; e.dataset.fvKey = 'rv.runningSince'; }
      main.append(e);
    }
    if (n.added && n.added.reason) main.append(el('div', 'rv-note k-muted rv-added-why', wfShort(n.added.reason, 200)));
    if (n.staleAfter && n.staleAfter.length) main.append(el('div', 'rv-note k-muted rv-stale', wfShort(t('sd.staleAfter', { steps: n.staleAfter.join(', ') }), 200)));
    if (n.state === 'running') { const w = fvWho(n.by || run.by, n.id, 'who rv-who'); if (w) main.append(w); }
    if (n.state === 'done' && n.artifacts && n.artifacts.length) {
      const arts = el('div', 'rv-arts'); n.artifacts.slice(0, 4).forEach((p) => arts.append(el('span', 'rv-art', p)));
      if (n.artifacts.length > 4) arts.append(el('span', 'rv-art more', '+' + (n.artifacts.length - 4)));
      main.append(arts);
    }
    li.append(main, el('span', 'rv-go', '›'));
    const open = () => openStepDrawer(n.id);
    li.addEventListener('click', open);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    list.append(li);
  });
  return list;
}
// What the viewer is looking at, said out loud — the run's plan or the workflow file.
function fvViewHeader(run) {
  const box = el('div', 'wf-viewbar');
  if (!run) {
    const k = el('div', 'wf-viewkind'); k.append(el('span', 'wf-kind is-file', t('wf.view.fileTag')), el('span', 'wf-kindtxt', t('wf.view.noRun')));
    box.append(k); helpAdd(k, 'workflow.view'); return box;
  }
  const sw = el('div', 'wf-viewswitch'); sw.setAttribute('role', 'tablist');
  [['run', t('wf.view.run')], ['file', t('wf.view.file')]].forEach(([id, label]) => {
    const on = (id === 'run') === wfShowRun();
    const b = el('button', 'wf-viewbtn' + (on ? ' is-on' : ''), label); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(on));
    b.addEventListener('click', () => { if (wfView === id) return; wfView = id; renderWorkflowNow(); });
    sw.append(b);
  });
  box.append(sw);
  helpAdd(box, 'workflow.view');
  const k = el('div', 'wf-viewkind');
  if (wfShowRun()) {
    const act = SpectoStats.flowActivity(run, Date.now());
    k.append(el('span', 'wf-kind is-run', t(act.active ? 'wf.view.runTag' : 'wf.view.lastRunTag')));
    k.append(el('span', 'wf-kindtxt', t('wf.view.runExplain', { request: wfShort(run.request || '', 120) })));
    box.append(k);
    const meta = el('div', 'wf-viewmeta');
    meta.append(el('span', null, t(act.driver === 'agent' ? 'live.byAgent' : 'live.byDashboard')));
    if (act.startedAt) meta.append(fvTimeSpan('live.started', act.startedAt));
    if (act.updatedAt) meta.append(fvTimeSpan(act.active ? 'live.lastActivity' : 'live.finished', act.updatedAt));
    box.append(meta);
    return box;
  } else {
    k.append(el('span', 'wf-kind is-file', t('wf.view.fileTag')), el('span', 'wf-kindtxt', t('wf.view.fileExplain')));
  }
  box.append(k);
  return box;
}

// The steps of the Board's strip: the workflow file's, and — while a run exists — the steps added to THAT run (D96b), each right after the step before it in the run.
function fvStripSteps(run) {
  const file = (typeof P !== 'undefined' && P && P.workflow) || [];
  if (!run || !run.nodes || !Array.isArray(run.order)) return file;
  const out = file.slice();
  run.order.forEach((id, i) => {
    const rn = run.nodes[id];
    if (!rn || !rn.added || out.some((x) => x.id === id)) return;
    let at = -1;
    for (let k = i - 1; k >= 0 && at < 0; k--) at = out.findIndex((x) => x.id === run.order[k]);
    out.splice(at + 1, 0, { id, name: rn.name, enabled: true, optional: true, added: true });
  });
  return out;
}

// ---- the step drawer ----
const fvEnc = (s) => encodeURIComponent(s);
// `when:` → a sentence, in the viewer's language ("the change is standard or bigger and the request is not a bug fix").
const FV_OPS = { '>=': 'ge', '<=': 'le', '>': 'gt', '<': 'lt', '=': 'eq', '!=': 'ne' };
function fvPlainCond(when, tr) {
  tr = tr || t;
  const has = (k) => tr(k) !== k;
  const part = (c) => {
    const m = String(c).match(/^\s*([a-z][a-z0-9_-]*)\s*(>=|<=|!=|=|>|<)\s*(.+?)\s*$/);
    if (!m) return String(c).trim();
    const [, fact, op, raw] = m;
    const list = raw.split('|').map((v) => v.trim()).filter(Boolean);
    if (fact === 'target' && list.length === 1 && list[0] === 'none' && (op === '=' || op === '!=')) return tr(op === '=' ? 'wf.cond.target.none' : 'wf.cond.target.some');
    const v = list.map((x) => (has(`wf.val.${fact}.${x}`) ? tr(`wf.val.${fact}.${x}`) : x)).join(tr('wf.cond.or'));
    const key = `wf.cond.${fact}.${FV_OPS[op]}`;
    return has(key) ? tr(key, { v }) : tr('wf.cond.generic', { fact, op, v });
  };
  return String(when).split('||').map((alt) => alt.split('&&').map(part).join(tr('wf.cond.and'))).join(tr('wf.cond.or'));
}
const fvPlainWhen = (when, tr) => (tr || t)('wf.cond.intro', { c: fvPlainCond(when, tr) });
// Why a step was skipped, in the viewer's language: from the code the run recorded, never from the English text of the server.
function fvWhy(n) {
  if (n.whyCode === 'disabled') return t('rv.why.disabled');
  if (n.whyCode === 'module-missing') return t('rv.why.moduleMissing');
  if (n.whyCode === 'declined') return t('rv.why.declined');
  if (n.whyCode === 'enabled-late') return t('rv.why.enabledLate');
  if (n.whyCode === 'catch-up-pending') return t('rv.why.catchUpPending');
  if (n.whyCode === 'when' && n.when) return t('rv.why.when', { c: fvPlainCond(n.when) });
  return n.why || n.reason || t('rv.skippedNoReason');
}
function sdHelp(sec, id) { if (typeof helpAdd === 'function' && sec.firstChild) helpAdd(sec.firstChild, id); return sec; }
function sdSection(label, ...kids) {
  const s = el('div', 'd-section'); s.append(el('div', 'd-label', label));
  kids.forEach((k) => { if (k) s.append(k); });
  return s;
}
function sdRules(s) {
  const rules = [];
  if (s.when) rules.push(fvPlainWhen(s.when));
  if (s.required) rules.push(t('wf.plain.required'));
  const gate = s.gate || (s.policy ? 'policy' : null);
  if (gate) rules.push(t('wf.plain.gate.' + gate));
  if (s.check) rules.push(t('wf.plain.check.' + s.check));
  if (s.onReject) rules.push(t('wf.plain.loop', { step: wfStepName(s.onReject), n: s.max || 3 }));
  if (s.profile) rules.push(t('wf.plain.profile.' + s.profile));
  rules.push(s.needs && s.needs.length ? t('wf.plain.after', { steps: s.needs.map(wfStepName).join(', ') }) : t('wf.plain.afterPrev'));
  const ul = el('ul', 'sd-rules'); rules.forEach((r) => ul.append(el('li', null, r)));
  return ul;
}
function sdFact(label, value) { const r = el('div', 'sd-fact'); r.append(el('span', 'sd-fact-k', label), el('span', 'sd-fact-v', value)); return r; }
function sdRunPart(n, run) {
  const box = el('div', 'sd-run');
  const head = el('div', 'sd-run-state st-' + n.state);
  head.append(el('span', 'wf-state st-' + n.state, fvStateLabel(n.state) + (n.loops ? ` ↺ ${n.loops}/${n.max || 3}` : '')));
  const why = n.state === 'skipped' ? fvWhy(n) : (n.state === 'pending' ? null : n.reason);
  box.append(head);
  if (why) box.append(el('p', 'sd-why', why));
  const facts = el('div', 'sd-facts');
  if (n.startedAt) facts.append(sdFact(t('sd.started'), new Date(n.startedAt).toLocaleString()));
  if (n.endedAt && n.startedAt) facts.append(sdFact(t('sd.took'), fvDuration(n.startedAt, n.endedAt)));
  else if (n.state === 'running' && n.startedAt) facts.append(sdFact(t('sd.runningFor'), fvDuration(n.startedAt, new Date().toISOString())));
  if (n.attempts) facts.append(sdFact(t('wf.row.attempts'), String(n.attempts)));
  { const by = n.by || run.by, parts = fvWhoParts(by, null); if (parts.length) facts.append(sdFact(t(n.state === 'running' ? 'sd.workingBy' : 'sd.workedBy'), parts.join(' · '))); }
  if (n.check) facts.append(sdFact(t('sd.checked'), (n.check.ok ? '✓ ' : '✕ ') + t('rv.check.' + n.check.kind)));
  if (n.models && (n.models.used || n.models.asked)) {
    const used = (n.models.used || []).join(', ');
    facts.append(sdFact(t('sd.model'), used ? (n.models.asked && n.models.asked !== used ? t('sd.modelAsked', { used, asked: n.models.asked }) : used) : t('sd.modelAskedOnly', { asked: n.models.asked })));
  }
  if (n.usage && n.usage.runs) facts.append(sdFact(t('wf.row.cost'), usageLine(n.usage)));
  if (facts.childNodes.length) box.append(facts);
  if (n.state === 'awaiting_answer' && n.question) box.append(el('p', 'sd-question', n.question));
  if (n.summary) { const note = el('div', 'sd-note'); note.append(el('div', 'sd-note-k', t('sd.handoff')), el('p', 'sd-note-v', n.summary)); box.append(note); }
  if (n.artifacts && n.artifacts.length) {
    const arts = el('div', 'sd-arts'); arts.append(el('div', 'sd-note-k', t('sd.artifacts')));
    n.artifacts.forEach((p) => {
      const b = el('button', 'sd-art', p); b.type = 'button'; b.title = t('sd.openInFiles');
      b.addEventListener('click', () => { closeDrawer(); navigateTab('files'); setTimeout(() => { if (typeof openFilesFile === 'function') openFilesFile(p); }, 60); });
      arts.append(b);
    });
    box.append(arts);
  }
  return box;
}
function fvStepSig(id) {
  const run = fvRun();
  return JSON.stringify([id, (P.workflow || []).find((x) => x.id === id) || null, run && run.nodes && run.nodes[id] || null, run && run.status, P.skills && P.skills.length, P.agents && P.agents.length]);
}
function renderStepDrawer(keep) {
  const id = openStepId; if (!id) return;
  const steps = P.workflow || [];
  const idx = steps.findIndex((x) => x.id === id);
  const s = idx >= 0 ? steps[idx] : null;
  const run = fvRun(), rn = run && run.nodes ? run.nodes[id] || null : null;
  if (!s && !rn) { closeDrawer(); return; }
  const sig = fvStepSig(id);
  if (keep && sig === lastStepSig) return; // nothing this drawer shows has changed: leave it alone
  lastStepSig = sig;
  const prev = keep ? SpectoDrawer.scrollTop() : 0;
  const b = SpectoDrawer.body(); b.innerHTML = '';
  const name = s ? s.name : rn.name;
  const skill = s && (P.skills || []).find((x) => x.name === s.skill);
  const agent = s && (P.agents || []).find((a) => a.capability === s.cap);
  const total = run && run.order ? run.order.length : steps.length;
  const pos = run && run.order && run.order.indexOf(id) >= 0 ? run.order.indexOf(id) + 1 : idx + 1;
  const chips = []; // shown in the panel's header, next to the title
  const live = !!(s && s.enabled && !s.moduleMissing); // ticked in workflow.md AND able to run: a step whose module is missing is not "enabled" (D95a)
  if (s) chips.push(el('span', 'wf-detail-status ' + (live ? 'on' : 'off'), live ? t('workflow.enabled') : t('workflow.disabled')));
  if (s && s.optional) chips.push(el('span', 'wf-opt', t('workflow.optional')));
  if (rn) chips.push(el('span', 'wf-state st-' + rn.state, fvStateLabel(rn.state)));
  if (rn && rn.added) { const ad = el('span', 'wf-opt is-added', t('wf.added')); ad.title = t('wf.addedTip'); chips.push(ad); }
  if (rn) fvLateChips(rn).forEach((c) => chips.push(c));
  SpectoDrawer.header({ eyebrow: t('sd.stepOf', { n: pos, total }), title: name, chips });
  // what it will do — in plain words
  const doing = [el('p', 'sd-text', s ? wfDesc(s) : t('wf.desc.fallback'))];
  b.append(sdSection(t('sd.does'), ...doing));
  // a step added during the run: why (the agent's reason), by whom, and that it lives in this run only
  if (rn && rn.added) {
    const box = el('div', 'sd-added');
    box.append(el('p', 'sd-text', rn.added.reason));
    const by = fvWhoParts(rn.added.by, null);
    if (by.length) box.append(el('p', 'sd-text muted', t('sd.addedBy', { who: by.join(' · ') })));
    const persona = rn.added.cap && (P.agents || []).find((a) => a.capability === rn.added.cap);
    if (persona) box.append(el('p', 'sd-text muted', t('who.persona', { persona: persona.title || persona.name }) + (rn.added.skill ? ' · ' + t('who.skill', { skill: rn.added.skill }) : '')));
    box.append(el('p', 'sd-text muted', t('sd.addedNote')));
    if (!rn.added.cap && !rn.added.skill) box.append(el('p', 'sd-text muted', t('sd.freeStep')));
    b.append(sdHelp(sdSection(t('sd.addedWhy'), box), 'workflow.added'));
  }
  // switched on late (D97d): why it runs now as a catch-up, and what already ran before it
  if (rn && (rn.catchUp || (rn.staleAfter && rn.staleAfter.length))) {
    const box = el('div', 'sd-added');
    if (rn.catchUp) box.append(el('p', 'sd-text', t('sd.catchUpNote')));
    if (rn.staleAfter && rn.staleAfter.length) box.append(el('p', 'sd-text muted', t('sd.staleAfter', { steps: rn.staleAfter.join(', ') })));
    b.append(sdHelp(sdSection(t('wf.catchUp'), box), 'workflow.catchup'));
  }
  // who
  if (s) {
    const who = el('div', 'sd-who');
    who.append(el('div', 'sd-who-name', agent ? (agent.title || agent.name) : t('sd.noAgent')));
    if (s.cap) { const k = el('p', 'sd-text sd-cap'); k.append(el('b', null, capLabel(s.cap)), document.createTextNode(capWhat(s.cap) ? ' — ' + capWhat(s.cap) : '')); who.append(k); }
    if (agent && agent.description) who.append(el('p', 'sd-text muted', agent.description));
    b.append(sdSection(t('sd.who'), who));
  }
  // how
  if (skill) {
    const how = el('div', 'sd-how');
    how.append(el('p', 'sd-text', skill.description || ''));
    const more = el('button', 'btn btn-xs', t('sd.readProcedure', { name: skill.name })); more.type = 'button';
    more.addEventListener('click', () => openFileDrawer('skill', skill));
    how.append(more);
    b.append(sdSection(t('sd.how'), how));
  }
  if (s) b.append(sdHelp(sdSection(t('sd.rules'), sdRules(s)), 'workflow.gates'));
  // what happened in this run
  if (rn) b.append(sdSection(t('sd.inRun'), sdRunPart(rn, run)));
  else if (run) b.append(sdSection(t('sd.inRun'), el('p', 'sd-text muted', t('sd.notInRun'))));
  // switch on / off (workflow.md)
  if (s) {
    const btn = el('button', 'btn ' + (live ? '' : 'primary') + ' wf-detail-btn', live ? t('workflow.disableStep') : s.moduleMissing ? t('workflow.enableStepInstall', { module: s.moduleLabel || s.moduleMissing }) : t('workflow.enableStep'));
    btn.type = 'button'; btn.addEventListener('click', () => toggleStep(s.name));
    const act = el('div', 'sd-actions'); act.append(btn, el('p', 'sd-hint', t(run ? 'sd.toggleHintRun' : 'sd.toggleHint')));
    SpectoDrawer.footer(act); // the switch is the panel's sticky footer: always in reach
  } else SpectoDrawer.footer(null);
  SpectoDrawer.open();
  if (keep) SpectoDrawer.scrollTop(prev);
}
function openStepDrawer(id) {
  openTaskId = null; openStepId = id; lastStepSig = '';
  const s = (P.workflow || []).find((x) => x.id === id); wfPopStep = s ? s.name : null;
  renderStepDrawer(false);
  fvMarkSelected();
}
function closeStepDrawer() { openStepId = null; wfPopStep = null; lastStepSig = ''; fvMarkSelected(); }
function fvMarkSelected() {
  const s = openStepId ? (P.workflow || []).find((x) => x.id === openStepId) : null;
  document.querySelectorAll('.wf-step2.is-selected, .wf-mini.is-selected, .rv-step.is-selected').forEach((n) => n.classList.remove('is-selected'));
  if (!openStepId) return;
  document.querySelectorAll('.wf-mini[data-id="' + CSS.escape(openStepId) + '"]').forEach((n) => n.classList.add('is-selected'));
  document.querySelectorAll('.rv-step[data-step="' + CSS.escape(openStepId) + '"]').forEach((n) => n.classList.add('is-selected'));
  if (s) document.querySelectorAll('.wf-mini[data-name="' + CSS.escape(s.name) + '"], #wfDiagram .wf-step2[data-id="' + CSS.escape(s.id) + '"]').forEach((n) => n.classList.add('is-selected'));
}

if (typeof module !== 'undefined' && module.exports) module.exports = { fvPlainWhen, fvPlainCond, fvStateLabel, fvWhy, fvStripSteps };
