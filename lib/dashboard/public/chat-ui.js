'use strict';
/*
 * The chat, drawn (D98a): the log in the floating widget (#chatLog) and in the Chat tab (#chatTabLog) — the same messages, the same markup —
 * with the answer typed out live, the steps the agent takes (Thinking…, Reading src/x.js, Running npm test…), a Terminal view of the raw stream,
 * older messages loaded as you scroll up, Enter-to-send, voice dictation, and the widget's sizes.
 *
 * A classic script loaded before app.js; it uses app.js's globals (P, $, $$, el, t, agentName, saveSetting, doRun…) only inside functions that run
 * after the page has booted. What it decides without a page — keys, how an event folds into a turn, which messages show — is chat-logic.js.
 *
 * No blinking (D92): deltas never rebuild the log. A live answer is ONE element updated in place (only its changed parts, at most once per
 * animation frame); the kept answer replaces it when the run's `agent-text` message arrives; messages are appended, older ones prepended.
 */
const SC = window.SpectoChat;
const SURFACES = [
  { id: 'widget', log: '#chatLog', term: '#chatTerm', termWrap: '#chatTermWrap', jump: '#chatJump', prompt: '#runPrompt', agent: '#runAgent' },
  { id: 'tab', log: '#chatTabLog', term: '#chatTabTerm', termWrap: '#chatTabTermWrap', jump: '#chatTabJump', prompt: '#tabRunPrompt', agent: '#tabRunAgent' },
];
const surfaceOf = (container) => SURFACES.find((s) => document.querySelector(s.log) === container);

// ---- per-container state -----------------------------------------------------------------------------------------
const chatState = new Map(); // container element -> { rendered:Set<id>, epoch, stick, hasMore, loading, oldestId, older, io, ready }
function stateFor(container) {
  let st = chatState.get(container);
  if (!st) { st = { rendered: new Set(), epoch: null, stick: true, hasMore: false, loading: false, oldestId: '', older: null, io: null, ready: false }; chatState.set(container, st); watchScroll(container, st); }
  return st;
}
function chatContainers() { return [$('#chatLog'), $('#chatTabLog')].filter(Boolean); }
const NEAR_BOTTOM = 70;
function atBottom(node) { return node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM; }
function watchScroll(container, st) {
  container.addEventListener('scroll', () => { st.stick = atBottom(container); if (container.scrollTop > 0) st.moved = true; syncJump(); }, { passive: true });
}
// Keeps the view on the newest message — unless the person scrolled up to read (then a "jump to the latest" button waits for them).
function scrollChat(container, force) {
  if (!container) return;
  const st = stateFor(container);
  if (force) st.stick = true;
  if (st.stick) container.scrollTop = container.scrollHeight;
  syncJump();
}
function clearIdle(container) { const i = container.querySelector('.chat-idle'); if (i) i.remove(); }

// ---- messages ----------------------------------------------------------------------------------------------------------
const isShownMessage = (m) => SC.isShownMessage(m);
const isJournalMessage = (m) => SC.isJournalMessage(m);
function timeLabel(iso) { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
function timeEl(iso) { const e = el('time', 'msg-time', timeLabel(iso)); if (iso) { e.dateTime = iso; e.title = new Date(iso).toLocaleString(); } return e; }
const ICO = {
  copy: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
};
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* not a secure context, or refused */ }
  try { const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch (_) { return false; }
}
function copyButton(getText, cls) {
  const b = el('button', cls || 'msg-act'); b.type = 'button'; b.innerHTML = ICO.copy; b.title = t('chat.copy'); b.setAttribute('aria-label', t('chat.copy'));
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!(await copyText(getText()))) return;
    b.innerHTML = ICO.check; b.title = t('chat.copied'); b.classList.add('is-done');
    setTimeout(() => { b.innerHTML = ICO.copy; b.title = t('chat.copy'); b.classList.remove('is-done'); }, 1400);
  });
  return b;
}
function agentInitial(id) { const n = agentName(id); return (n && n[0] ? n[0] : 'A').toUpperCase(); }
// A message of the same run as the one before it continues it: no second label.
function markContinuation(container, node) {
  const prev = node.previousElementSibling;
  const run = node.dataset.run;
  // The label is dropped only under a message of the same run AND the same speaker (an answer after a status line keeps its own name).
  node.classList.toggle('cont', !!(run && prev && prev.classList.contains('msg') && !prev.classList.contains('you') && prev.dataset.run === run && prev.dataset.who === node.dataset.who));
}
function bubble(m) {
  if (m.kind === 'suggest' && typeof suggestBubble === 'function') { const sn = suggestBubble(m); if (sn) { sn.dataset.id = m.id; return sn; } } // a command card the agent suggested (cmd-ui.js, D98c)
  let node;
  if (m.role === 'user') {
    node = el('div', 'msg you');
    const wrap = el('div', 'you-wrap');
    wrap.append(el('div', 'bubble', m.text));
    const acts = el('div', 'msg-actions'); acts.append(timeEl(m.at), copyButton(() => m.text)); wrap.append(acts);
    node.append(wrap);
  } else if (m.kind === 'agent-text') {
    node = buildKeptTurn(m);
  } else {
    node = el('div', 'msg agentmsg k-' + (m.kind || 'message'));
    node.append(el('div', 'msg-role', m.role + (m.agent && m.agent !== m.role ? (' · ' + m.agent) : '')));
    node.append(el('div', 'bubble', m.text));
  }
  node.dataset.id = m.id; // lets renderChatLog tell a stale bubble from a genuinely new one
  if (m.runId || m.run) node.dataset.run = m.runId || m.run;
  node.dataset.who = (m.kind === 'agent-text' ? 'turn:' : '') + (m.role || '') + '/' + (m.agent || '');
  return node;
}

// ---- suggestions (the empty state) -------------------------------------------------------------------------------------
const SUGGESTIONS = ['where', 'next', 'tests', 'review'];
function idleBlock(container) {
  const d = el('div', 'chat-idle'); d.dataset.lang = currentLangKey();
  d.append(el('div', 'chat-idle-title', t('chat.sug.title')));
  const sub = el('div', 'chat-idle-sub'); sub.innerHTML = t('chat.idle'); d.append(sub);
  const row = el('div', 'chat-sug');
  const surf = surfaceOf(container);
  for (const k of SUGGESTIONS) {
    const b = el('button', 'chat-sug-btn', t('chat.sug.' + k)); b.type = 'button';
    b.addEventListener('click', () => {
      const p = surf ? $(surf.prompt) : null, a = surf ? $(surf.agent) : null;
      if (!p) return;
      p.value = t('chat.sug.' + k + '.p'); autoGrow(p);
      doRun(p, a);
    });
    row.append(b);
  }
  d.append(row);
  return d;
}
function syncIdle(container, st) {
  const empty = st.rendered.size === 0 && !container.querySelector('.turn') && !container.querySelector('.approval') && !container.querySelector('.chat-error');
  const idle = container.querySelector('.chat-idle');
  if (empty) { if (!idle || idle.dataset.lang !== currentLangKey()) { if (idle) idle.remove(); container.prepend(idleBlock(container)); } }
  else if (idle) idle.remove();
}

// ---- the log ---------------------------------------------------------------------------------------------------------
function renderChatLog(container) {
  if (!container || !P) return;
  const st = stateFor(container);
  const tail = (P.runtime && P.runtime.messages) || [];
  const epoch = P.chatEpoch || 0;
  const ids = new Set(tail.map((m) => m.id));
  const first = tail.length ? tail[0].id : '';
  // Summarize / Clear REPLACE the log on the server (the epoch moves): drop what this page showed and start again. A message of the window that
  // is no longer there says the same. (Older messages loaded by scrolling up are before the window: they are never "missing".)
  const reset = st.ready && (st.epoch !== epoch || (st.rendered.size && !tail.length) || [...st.rendered].some((id) => id >= first && !ids.has(id) && st.windowIds && st.windowIds.has(id)));
  if (reset) {
    container.innerHTML = ''; st.rendered = new Set(); st.ready = false; st.older = null; st.hasMore = false; st.oldestId = ''; st.moved = false;
    if (st.io) { st.io.disconnect(); st.io = null; }
  }
  st.epoch = epoch;
  if (!st.ready) { st.ready = true; st.hasMore = (P.messagesTotal || tail.length) > tail.length; st.oldestId = first; st.firstPaint = true; }
  st.windowIds = ids;
  const shown = tail.filter(isShownMessage);
  let added = false;
  for (const m of shown) {
    if (st.rendered.has(m.id)) continue;
    st.rendered.add(m.id); insertMessage(container, m); added = true;
  }
  syncOlder(container, st);
  syncIdle(container, st);
  chatRenderLive(container);
  if (added || reset || st.firstPaint) { scrollChat(container, st.firstPaint || reset); st.firstPaint = false; }
  renderApproval(container);
  syncJump();
}
function insertMessage(container, m) {
  const node = bubble(m);
  const run = m.runId || m.run;
  const live = run ? container.querySelector(`:scope > .turn[data-run="${CSS.escape(run)}"]`) : null;
  if (m.kind === 'agent-text' && live) { node.classList.remove('cont'); live.replaceWith(node); markContinuation(container, node); return; }
  // The person's own message belongs before the answer that is being typed to it, even if this page heard of the message a moment late.
  if (m.role === 'user' && live) container.insertBefore(node, live);
  else container.insertBefore(node, container.querySelector(':scope > .approval'));
  markContinuation(container, node);
}

// ---- older messages (progressive loading) --------------------------------------------------------------------------------
function syncOlder(container, st) {
  if (!st.hasMore) { if (st.older) { st.older.remove(); st.older = null; } if (st.io) { st.io.disconnect(); st.io = null; } return; }
  if (!st.older) {
    const b = el('button', 'chat-older', t('chat.older.load')); b.type = 'button';
    b.addEventListener('click', () => loadOlder(container));
    st.older = b; container.prepend(b);
    if (typeof IntersectionObserver === 'function') {
      // Only once the person has scrolled: a log that has just been shown (a hidden tab) sits at its top for a moment, and must not load everything.
      st.io = new IntersectionObserver((entries) => { if (st.moved && container.clientHeight > 0 && entries.some((e) => e.isIntersecting)) loadOlder(container); }, { root: container, rootMargin: '120px 0px 0px 0px' });
      st.io.observe(b);
    }
  } else if (container.firstElementChild !== st.older) container.prepend(st.older);
}
async function loadOlder(container) {
  const st = stateFor(container);
  if (st.loading || !st.hasMore || !st.oldestId) return;
  st.loading = true; if (st.older) { st.older.textContent = t('chat.older.loading'); st.older.disabled = true; }
  try {
    const r = await fetch(withProject('/api/chat/history?before=' + encodeURIComponent(st.oldestId) + '&limit=40'));
    if (!r.ok) throw new Error('history');
    const j = await r.json();
    if ((j.epoch || 0) !== st.epoch) { st.loading = false; return; } // the log was replaced meanwhile: the next render starts again
    const list = (j.messages || []).filter((m) => m && m.id && !st.rendered.has(m.id));
    const prevH = container.scrollHeight, prevTop = container.scrollTop;
    const anchor = st.older ? st.older.nextSibling : container.firstChild;
    const frag = document.createDocumentFragment();
    for (const m of list) { if (!isShownMessage(m)) continue; st.rendered.add(m.id); frag.append(bubble(m)); }
    container.insertBefore(frag, anchor);
    [...container.querySelectorAll(':scope > .msg')].forEach((n) => markContinuation(container, n));
    if (j.messages && j.messages.length) st.oldestId = j.messages[0].id;
    st.hasMore = !!j.hasMore;
    container.scrollTop = prevTop + (container.scrollHeight - prevH); // the message you were reading stays where it was
    st.stick = atBottom(container);
  } catch (_) { /* offline: the button stays, try again */ }
  st.loading = false;
  if (st.older) { st.older.textContent = t('chat.older.load'); st.older.disabled = false; }
  syncOlder(container, st);
  syncIdle(container, st);
}

// ---- markdown, code blocks ---------------------------------------------------------------------------------------------
function renderMarkdown(node, text) {
  node.innerHTML = window.SpectoMd.mdLite(text, { breaks: true });
  node.querySelectorAll('pre').forEach((pre) => {
    pre.classList.add('has-copy');
    pre.append(copyButton(() => (pre.querySelector('code') || pre).textContent.replace(/\n$/, ''), 'code-copy'));
  });
}

// ---- turns: the live answer and the kept one ---------------------------------------------------------------------------
function turnShell(agentId, runId, iso) {
  const node = el('div', 'msg agentmsg turn');
  if (runId) node.dataset.run = runId;
  node.append(el('div', 'turn-avatar', agentInitial(agentId)));
  const main = el('div', 'turn-main');
  const head = el('div', 'turn-head'); head.append(el('span', 'turn-name', agentName(agentId)), timeEl(iso || new Date().toISOString()));
  main.append(head, el('div', 'turn-body'));
  node.append(main);
  node.querySelector('.turn-avatar').setAttribute('aria-hidden', 'true');
  return node;
}
function segNode(seg) {
  if (seg.type === 'text') return el('div', 'turn-text md');
  if (seg.type === 'thinking') {
    const d = document.createElement('details'); d.className = 'turn-think';
    d.append(el('summary', 'think-sum'), el('div', 'think-text'));
    return d;
  }
  const d = document.createElement('details'); d.className = 'tool-step';
  const sum = el('summary', 'tool-sum'); sum.append(el('span', 'tool-ico'), el('span', 'tool-label'));
  d.append(sum, el('pre', 'tool-out'));
  return d;
}
function toolLabel(seg, label) {
  const kind = SC.toolKind(seg.name);
  const verb = t('chat.tool.' + kind + (seg.status === 'running' ? '.run' : '.done'), { name: seg.name });
  label.textContent = '';
  label.append(el('span', 'tool-verb', verb));
  if (seg.target) label.append(' ', el('code', 'tool-target', seg.target));
  return kind;
}
function updateSeg(node, seg, active) {
  if (seg.type === 'text') { renderMarkdown(node, seg.text); node.classList.toggle('is-typing', !!active); return; }
  if (seg.type === 'thinking') {
    node.classList.toggle('is-active', !!active);
    node.hidden = !active && !seg.text;
    node.querySelector('.think-sum').textContent = t(active ? 'chat.thinking' : 'chat.thought');
    node.querySelector('.think-text').textContent = seg.text;
    node.classList.toggle('no-out', !seg.text);
    return;
  }
  node.className = 'tool-step is-' + seg.status + (seg.output ? '' : ' no-out');
  const kind = toolLabel(seg, node.querySelector('.tool-label'));
  node.classList.add('k-' + kind);
  const ico = node.querySelector('.tool-ico');
  ico.textContent = seg.status === 'ok' ? '✓' : seg.status === 'error' ? '✗' : '';
  const out = node.querySelector('.tool-out'); if (out.textContent !== seg.output) out.textContent = seg.output;
}
// Brings an answer element in line with its turn: only the segments whose revision moved are touched.
function syncTurn(node, turn, live) {
  const body = node.querySelector('.turn-body');
  const lastIdx = turn.segments.length - 1;
  turn.segments.forEach((seg, i) => {
    let n = body.children[i];
    if (!n) { n = segNode(seg); n.__sig = ''; body.append(n); }
    const active = live && i === lastIdx;
    const sig = seg.rev + '|' + active + '|' + seg.status;
    if (n.__sig !== sig) { updateSeg(n, seg, active); n.__sig = sig; }
  });
  const last = turn.segments[lastIdx];
  const waiting = live && (!last || (last.type === 'tool' && last.status !== 'running'));
  let dots = node.querySelector('.turn-dots');
  if (waiting && !dots) { dots = el('div', 'turn-dots'); dots.setAttribute('aria-hidden', 'true'); dots.append(el('i'), el('i'), el('i')); node.querySelector('.turn-main').append(dots); }
  else if (!waiting && dots) dots.remove();
  node.classList.toggle('is-live', !!live);
}
function turnPlain(turn) { return turn.segments.filter((s) => s.type === 'text').map((s) => s.text).join('\n\n'); }
function addTurnActions(node, getText) {
  if (node.querySelector('.msg-actions')) return;
  const acts = el('div', 'msg-actions'); acts.append(copyButton(getText));
  node.querySelector('.turn-main').append(acts);
}
// The kept answer (a run's `agent-text` message): the steps folded into one line, then the words.
function buildKeptTurn(m) {
  const node = turnShell(m.agent || m.role, m.runId || m.run, m.at);
  node.classList.add('is-kept');
  const turn = SC.turnFromMessage(m);
  const body = node.querySelector('.turn-body');
  const tools = turn.segments.filter((s) => s.type === 'tool');
  if (tools.length) {
    const g = document.createElement('details'); g.className = 'steps-group';
    const total = turn.stepsTotal || tools.length;
    const sum = el('summary', 'steps-sum', t(total === 1 ? 'chat.steps1' : 'chat.steps', { n: total }));
    if (tools.some((s) => s.status === 'error')) sum.classList.add('has-err');
    g.append(sum);
    const list = el('div', 'steps-list');
    tools.forEach((seg) => { const n = segNode(seg); updateSeg(n, seg, false); list.append(n); });
    if (total > tools.length) list.append(el('div', 'steps-more', t('chat.stepsMore', { n: total - tools.length })));
    g.append(list); body.append(g);
  }
  for (const seg of turn.segments) if (seg.type === 'text') { const n = segNode(seg); updateSeg(n, seg, false); body.append(n); }
  addTurnActions(node, () => turnPlain(turn));
  return node;
}

// ---- the run in progress -------------------------------------------------------------------------------------------------
let liveRun = null; // { runId, agent, turn, stream, ended }
let liveFrame = 0;
function renderLiveSoon() { if (liveFrame) return; liveFrame = requestAnimationFrame(() => { liveFrame = 0; chatContainers().forEach(chatRenderLive); updatePhase(); }); }
function chatRenderLive(container) {
  if (!liveRun) return;
  const st = stateFor(container);
  let node = container.querySelector(`:scope > .turn[data-run="${CSS.escape(liveRun.runId)}"]`);
  if (!node) {
    // The kept answer of this run may already be there (a page that heard of the message first): nothing to draw.
    if (container.querySelector(`:scope > .turn.is-kept[data-run="${CSS.escape(liveRun.runId)}"]`)) return;
    node = turnShell(liveRun.agent, liveRun.runId); node.classList.add('is-live'); node.dataset.who = 'turn:' + liveRun.agent + '/' + liveRun.agent;
    clearIdle(container);
    container.insertBefore(node, container.querySelector(':scope > .approval'));
    markContinuation(container, node);
    addTurnActions(node, () => turnPlain(liveRun ? liveRun.turn : { segments: [] }));
  }
  syncTurn(node, liveRun.turn, !liveRun.ended);
  if (st.stick) container.scrollTop = container.scrollHeight;
}
function chatRunStart(m) {
  const run = m.run || {};
  liveRun = { runId: run.id || m.runId || '', agent: run.tool || (P && P.config && P.config.agent) || 'agent', turn: SC.newTurn(run.id), stream: !!m.stream, ended: false };
  termReset(run.tool);
  renderLiveSoon();
}
function ensureLive(runId) {
  if (!liveRun || liveRun.runId !== runId) { liveRun = { runId, agent: (P && P.config && P.config.agent) || 'agent', turn: SC.newTurn(runId), stream: true, ended: false }; }
  return liveRun;
}
function chatRunDelta(m) {
  if (!m || m.task) return;
  const run = ensureLive(m.runId);
  SC.applyDelta(run.turn, m);
  if (m.kind === 'tool' && (m.target || !run.termTools || !run.termTools.has(m.id))) termTool(run, m);
  else if (m.kind === 'tool-result') termTool(run, m, true);
  renderLiveSoon();
}
// One printed line of the agent. A run that streams (typed text and steps) already drew it in the chat; the others type it as it comes.
function chatRunLine(m) {
  if (!m || m.task) return;
  termAppend(SC.stripAnsi(m.chunk));
  if (m.stream) return;
  const run = ensureLive(m.runId);
  SC.applyDelta(run.turn, { kind: 'text', text: m.chunk });
  renderLiveSoon();
}
function chatRunEnd(m) {
  if (liveRun && (!m.runId || liveRun.runId === m.runId)) {
    liveRun.ended = true;
    const empty = !liveRun.turn.segments.length;
    termAppend(`── ${t(m.code === 0 ? 'chat.term.done' : m.code == null ? 'chat.term.stopped' : 'chat.term.failed', { code: m.code })} ──\n`);
    chatContainers().forEach((c) => {
      const node = c.querySelector(`:scope > .turn[data-run="${CSS.escape(liveRun.runId)}"]`);
      if (!node) return;
      if (empty) node.remove(); else { syncTurn(node, liveRun.turn, false); }
      syncIdle(c, stateFor(c));
    });
    liveRun = null;
  }
  updatePhase();
}
// What the agent is doing right now, in the status line next to Stop.
function updatePhase() {
  let txt = '';
  if (liveRun && !liveRun.ended) {
    const turn = liveRun.turn, last = turn.segments[turn.segments.length - 1];
    if (last && last.type === 'thinking') txt = t('chat.thinking');
    else if (last && last.type === 'tool' && last.status === 'running') { const k = SC.toolKind(last.name); txt = t('chat.tool.' + k + '.run', { name: last.name }) + (last.target ? ' ' + last.target : ''); }
    else if (last && last.type === 'text') txt = t('chat.phase.writing');
  }
  $$('.chat-phase').forEach((n) => { const v = txt ? ' · ' + txt : ''; if (n.textContent !== v) n.textContent = v; });
}

// ---- terminal view -----------------------------------------------------------------------------------------------------------
let termBuf = '';
function termNodes() { return SURFACES.map((s) => ({ pre: $(s.term), wrap: $(s.termWrap), s })).filter((x) => x.pre); }
function termPaint(piece, full) {
  for (const { pre } of termNodes()) {
    const stuck = atBottom(pre);
    let tn = pre.firstChild;
    if (full || !tn) { pre.textContent = ''; tn = document.createTextNode(termBuf || ''); pre.append(tn); }
    else if (piece) tn.nodeValue += piece;
    if (stuck) pre.scrollTop = pre.scrollHeight;
  }
  syncJump();
}
function termAppend(piece) {
  if (!piece) return;
  termBuf += piece;
  if (termBuf.length > SC.TERM_MAX) { termBuf = SC.trimTerminal(termBuf); termPaint('', true); } else termPaint(piece, false);
}
function termReset(agent) {
  termBuf = '';
  termPaint('', true);
  termAppend(`── ${agentName(agent || (P && P.config && P.config.agent))} · ${new Date().toLocaleTimeString()} ──\n`);
}
function termTool(run, ev, isResult) {
  run.termTools = run.termTools || new Set();
  if (isResult) {
    if (!run.termTools.has(ev.id)) { run.termTools.add(ev.id); const seg = run.turn.segments.find((s) => s.type === 'tool' && s.id === ev.id); termAppend(SC.terminalLine({ kind: 'tool', name: seg ? seg.name : 'tool', target: seg ? seg.target : '' })); }
    termAppend(SC.terminalLine(ev)); return;
  }
  if (run.termTools.has(ev.id)) return; // printed once, with its target (the first announcement has none)
  if (ev.target) { run.termTools.add(ev.id); termAppend(SC.terminalLine(ev)); }
}
// What a reloaded page can still show: the last kept answer, with its steps.
function termSeed() {
  if (termBuf || !P) return;
  const msgs = (P.runtime && P.runtime.messages) || [];
  const m = [...msgs].reverse().find((x) => x.kind === 'agent-text');
  if (!m) return;
  let s = `── ${t('chat.term.last')} ──\n`;
  for (const st of (m.steps || [])) s += `● ${st.name}${st.target ? ' ' + st.target : ''}${st.ok === false ? '  ✗' : ''}\n`;
  s += (m.text || '') + '\n';
  termBuf = s; termPaint('', true);
}
function setChatMode(mode) {
  chatMode = mode === 'terminal' ? 'terminal' : 'chat';
  for (const s of SURFACES) {
    const log = $(s.log), wrap = $(s.termWrap);
    if (!log || !wrap) continue;
    log.hidden = chatMode === 'terminal'; wrap.hidden = chatMode !== 'terminal';
  }
  $$('.chat-mode-btn').forEach((b) => { const on = b.dataset.chatMode === chatMode; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  if (chatMode === 'terminal') { termSeed(); termNodes().forEach(({ pre }) => { pre.scrollTop = pre.scrollHeight; }); }
  else chatContainers().forEach((c) => scrollChat(c));
  syncJump();
}
let chatMode = 'chat';
function syncJump() {
  for (const s of SURFACES) {
    const j = $(s.jump); if (!j) continue;
    const log = $(s.log), pre = $(s.term);
    const target = chatMode === 'terminal' ? pre : log;
    j.hidden = !target || (target.scrollHeight <= target.clientHeight + 4) || atBottom(target);
  }
}

// ---- composer: Enter sends, voice, history recall, auto-height -----------------------------------------------------------
let composerHist = [];
function autoGrow(ta) {
  if (!ta) return;
  ta.style.height = 'auto';
  const max = ta.id === 'tabRunPrompt' ? 220 : 150;
  ta.style.height = Math.min(ta.scrollHeight + 2, max) + 'px';
}
// Called by doRun() once a message went out: remember it for the up arrow, shrink the box, show the newest line.
function chatAfterSend(promptEl, raw) {
  composerHist = SC.pushHistory(composerHist, raw);
  autoGrow(promptEl);
  chatContainers().forEach((c) => scrollChat(c, true));
  termNodes().forEach(({ pre }) => { pre.scrollTop = pre.scrollHeight; });
}
function wireComposer(promptEl, send) {
  if (!promptEl) return;
  promptEl.addEventListener('input', () => autoGrow(promptEl));
  promptEl.addEventListener('keydown', (e) => {
    // The slash menu's own listener (capturing, in app.js) takes the keys it uses (Enter / Tab / arrows while it is open) and says so with preventDefault.
    if (e.defaultPrevented) return;
    const act = SC.composerKey(e, { value: promptEl.value, hasHistory: composerHist.length > 0 });
    if (act === 'send') { e.preventDefault(); send(); }
    else if (act === 'recall') { e.preventDefault(); promptEl.value = composerHist[composerHist.length - 1]; autoGrow(promptEl); promptEl.selectionStart = promptEl.selectionEnd = promptEl.value.length; }
  });
}
const SPEECH_LANG = { en: 'en-US', fr: 'fr-FR', es: 'es-ES', de: 'de-DE', pt: 'pt-PT', it: 'it-IT' };
function wireMic(btn, promptEl) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!btn || !promptEl || !SR) return; // no dictation in this browser (Firefox): the button stays hidden
  btn.hidden = false;
  let rec = null, base = '', finalText = '';
  const stop = () => { try { rec && rec.stop(); } catch (_) { /* already stopped */ } };
  const paint = (on) => { btn.classList.toggle('is-rec', on); btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.title = t(on ? 'chat.mic.stop' : 'chat.mic'); };
  paint(false);
  btn.addEventListener('click', () => {
    if (rec) { stop(); return; }
    rec = new SR();
    rec.lang = SPEECH_LANG[currentLangKey()] || 'en-US'; rec.interimResults = true; rec.continuous = true;
    base = promptEl.value; finalText = '';
    const join = (a, b) => (a && b && !/\s$/.test(a) ? a + ' ' : a) + b;
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) finalText = join(finalText, r[0].transcript.trim()); else interim += r[0].transcript; }
      promptEl.value = join(join(base, finalText), interim.trim()); autoGrow(promptEl);
    };
    rec.onerror = (ev) => { if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) showNote(t('chat.mic.denied'), true); else if (ev && ev.error === 'network') showNote(t('chat.mic.network'), true); };
    rec.onend = () => { promptEl.value = join(base, finalText); autoGrow(promptEl); rec = null; paint(false); promptEl.focus(); };
    try { rec.start(); paint(true); promptEl.focus(); } catch (_) { rec = null; paint(false); }
  });
}

// ---- the widget: open, sizes ----------------------------------------------------------------------------------------------
// DOM-only — does not persist (see toggleChat in app.js for what does).
function setChat(open) {
  $('#chat').setAttribute('aria-hidden', open ? 'false' : 'true');
  $('#chatFab').classList.toggle('is-open', open);
  // Land where you can actually type, not wherever the log happened to be scrolled last.
  if (open) setTimeout(() => { scrollChat($('#chatLog'), true); syncJump(); $('#runPrompt').focus(); }, 60);
}
let chatSizeBase = 'normal'; // the size fullscreen goes back to
// Fullscreen is the whole window MINUS what lets you leave it: the Console rail on the left (the panel used to slide under it —
// its z-index is the same and it comes later — and cut off the start of every line), the header where the pages are reached from
// the top (control room & co., Orbit's hub, the phone's menu button), Orbit's round button on a phone. Measured, because the rail
// widens and narrows, and each design puts its navigation somewhere else. The values go to CSS as custom properties.
function chatFullInsets() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const box = { left: 12, top: 12, bottom: 12 };
  const tabs = $('#tabs');
  if (tabs) {
    const cs = getComputedStyle(tabs);
    if (cs.position === 'fixed' && cs.display !== 'none' && cs.visibility !== 'hidden') {
      const r = tabs.getBoundingClientRect();
      if (r.height > r.width && r.right < vw * 0.6) box.left = Math.round(r.right) + 12; // a rail along the left edge
    }
  }
  if (box.left === 12) { // no rail: the way to the other pages is in the header
    const bar = document.querySelector('.topbar');
    if (bar) { const r = bar.getBoundingClientRect(); if (r.bottom > 0 && r.bottom < vh / 2) box.top = Math.round(r.bottom) + 8; }
  }
  const hub = document.querySelector('.ob-hub');
  if (hub && getComputedStyle(hub).position === 'fixed') { const r = hub.getBoundingClientRect(); if (r.top > vh / 2) box.bottom = Math.round(vh - r.top) + 8; }
  return box;
}
function fitChatFull() {
  const chat = $('#chat');
  if (!chat || chat.dataset.size !== 'full') return;
  const b = chatFullInsets();
  chat.style.setProperty('--chat-full-left', b.left + 'px');
  chat.style.setProperty('--chat-full-top', b.top + 'px');
  chat.style.setProperty('--chat-full-bottom', b.bottom + 'px');
}
// Going to another page leaves fullscreen: the page behind the panel is what the click was for. (The Chat page itself keeps it.)
function leaveChatFull() {
  const chat = $('#chat');
  if (chat && chat.dataset.size === 'full') setChatSize(chatSizeBase, false);
}
function setChatSize(size, save) {
  const s = size === 'large' || size === 'full' ? size : 'normal';
  if (s !== 'full') chatSizeBase = s;
  const chat = $('#chat'); chat.dataset.size = s;
  document.body.classList.toggle('chat-full', s === 'full');
  if (s === 'full') fitChatFull();
  $('#chatExpand').setAttribute('aria-pressed', s === 'large' ? 'true' : 'false');
  $('#chatExpand').title = t(s === 'large' ? 'chat.collapse' : 'chat.expand');
  $('#chatFull').setAttribute('aria-pressed', s === 'full' ? 'true' : 'false');
  $('#chatFull').title = t(s === 'full' ? 'chat.exitFullscreen' : 'chat.fullscreen');
  if (save && s !== 'full') saveSetting({ chatSize: s }); // fullscreen is for now, the bigger panel is remembered
  setTimeout(() => { scrollChat($('#chatLog')); syncJump(); }, 60);
}
function chatApplyPrefs(c) {
  if (c.chatSize === 'large') setChatSize('large', false);
  if (c.chatMode === 'terminal') setChatMode('terminal');
}
// The agent, the model of its last run, and the mode — one line, in both surfaces.
function renderChatChips() {
  if (!P) return;
  const cfg = P.config || {}, agent = cfg.agent || '';
  const last = [...((P.runtime && P.runtime.agents) || [])].reverse().find((r) => r.tool === agent && !r.task);
  const model = last ? (last.model || last.modelAsked || '') : '';
  const sig = [agent, model, cfg.mode, currentLangKey()].join('|');
  $$('[data-chat-chips]').forEach((box) => {
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig; box.textContent = '';
    if (agent) { const c = el('span', 'chat-chip', agentName(agent)); c.title = t('chat.chip.agent'); box.append(c); }
    if (model) { const c = el('span', 'chat-chip is-model', model); c.title = t('chat.chip.model'); box.append(c); }
    if (cfg.mode) { const c = el('span', 'chat-chip is-mode', cfg.mode); c.title = t('chat.chip.mode'); box.append(c); }
    if (agent && typeof helpButton === 'function') { const hb = helpButton('chatchips', 'is-sm'); if (hb) box.append(hb); }
  });
}

function chatInit() {
  SURFACES.forEach((s) => {
    const log = $(s.log); if (log) stateFor(log);
    const pre = $(s.term);
    if (pre) pre.addEventListener('scroll', syncJump, { passive: true });
    const j = $(s.jump);
    if (j) j.addEventListener('click', () => { const tgt = chatMode === 'terminal' ? $(s.term) : $(s.log); if (tgt) { if (tgt === $(s.log)) scrollChat(tgt, true); else tgt.scrollTop = tgt.scrollHeight; } syncJump(); });
  });
  $$('.chat-mode-btn').forEach((b) => b.addEventListener('click', () => { setChatMode(b.dataset.chatMode); saveSetting({ chatMode }); }));
  wireComposer($('#runPrompt'), () => doRun());
  wireComposer($('#tabRunPrompt'), () => doRun($('#tabRunPrompt'), $('#tabRunAgent')));
  $$('.composer').forEach((box) => { const mic = box.querySelector('[data-mic]'), ta = box.querySelector('textarea'); wireMic(mic, ta); });
  $('#chatExpand').addEventListener('click', () => setChatSize(chatSizeBase === 'large' && $('#chat').dataset.size !== 'full' ? 'normal' : 'large', true));
  $('#chatFull').addEventListener('click', () => setChatSize($('#chat').dataset.size === 'full' ? chatSizeBase : 'full', false));
  $('#chatOpenPage').addEventListener('click', () => {
    // The same conversation, on the page with room to read it: the draft and the view come along.
    const from = $('#runPrompt'), to = $('#tabRunPrompt');
    if (from.value && !to.value) { to.value = from.value; from.value = ''; autoGrow(from); autoGrow(to); }
    if ($('#chat').dataset.size === 'full') setChatSize(chatSizeBase, false);
    setChat(false); saveSetting({ chatOpen: false });
    navigateTab('chat');
  });
  window.addEventListener('resize', fitChatFull);
  const railEl = $('#tabs'); // the rail widens and narrows: the panel follows it
  if (railEl && typeof ResizeObserver === 'function') new ResizeObserver(fitChatFull).observe(railEl);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#chat').dataset.size === 'full' && $('#chat').getAttribute('aria-hidden') === 'false') setChatSize(chatSizeBase, false); });
  setChatMode(chatMode);
}
