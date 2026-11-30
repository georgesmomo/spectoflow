'use strict';
/*
 * The chat's pure logic (D98a): no DOM, no globals, so node --test can run it. Loaded in the browser via <script> (exposes window.SpectoChat)
 * and with require() in a test — the same pattern as stats.js / commands.js. chat-ui.js draws what this decides.
 *
 *   composerKey(e, ctx)     what a key press in the message box means: send, newline, recall the last message, or nothing
 *   applyDelta(turn, ev)    one live `run-delta` event folded into a turn: { segments:[ text | thinking | tool ] }, bumping each changed segment's rev
 *   turnFromMessage(m)      the same shape, from a kept `agent-text` message (its text + the compact steps)
 *   toolKind(name)          which family a tool belongs to (read / edit / run / search / web / agent / other) → the wording the UI picks
 *   stripAnsi, terminalLine the terminal view's text
 *   isShownMessage …        which messages the chat shows
 */
(function (root) {
  // ---- keys ---------------------------------------------------------------------------------------------------
  // Enter sends, Shift+Enter is a new line, Ctrl/Cmd+Enter still sends (it always did). An input method that is composing (Japanese, Chinese,
  // Korean, accents by dead keys…) uses Enter to confirm the word: that is never a send (`isComposing`, and the old keyCode 229 some browsers still report).
  // ArrowUp on an EMPTY box recalls the last message sent. A slash menu that is open owns Enter / Tab / arrows before this is asked.
  function composerKey(e, ctx) {
    const c = ctx || {};
    if (!e) return 'none';
    const composing = !!(e.isComposing || e.keyCode === 229 || c.composing);
    if (composing) return 'none';
    if (e.key === 'Enter') {
      if (e.shiftKey) return 'newline';
      if (e.altKey) return 'newline';
      return 'send';
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && String(c.value || '') === '' && c.hasHistory) return 'recall';
    return 'none';
  }

  // The messages sent in this page (newest last), for the up-arrow recall: a small bounded list, no duplicates in a row.
  function pushHistory(list, text, max) {
    const t = String(text || '').trim();
    if (!t) return list;
    if (list[list.length - 1] === t) return list;
    const out = list.concat([t]);
    return out.length > (max || 30) ? out.slice(out.length - (max || 30)) : out;
  }

  // ---- turns ----------------------------------------------------------------------------------------------------
  const newTurn = (runId) => ({ runId: runId || '', segments: [], pendingText: false, pendingThinking: false, rev: 0 });
  const last = (turn) => turn.segments[turn.segments.length - 1];
  const bump = (turn, seg) => { seg.rev = (seg.rev || 0) + 1; turn.rev = (turn.rev || 0) + 1; };
  const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) : t; };

  // Folds one `run-delta` event ({kind, …} — lib/agent-stream.js) into the turn. Returns the turn (mutated).
  function applyDelta(turn, ev) {
    if (!turn || !ev || typeof ev !== 'object') return turn;
    if (ev.kind === 'text') {
      if (ev.start) turn.pendingText = true;
      const piece = typeof ev.text === 'string' ? ev.text : '';
      if (!piece) return turn;
      let seg = last(turn);
      if (!seg || seg.type !== 'text' || turn.pendingText) { seg = { type: 'text', text: '', rev: 0 }; turn.segments.push(seg); turn.pendingText = false; }
      seg.text += piece; bump(turn, seg);
    } else if (ev.kind === 'thinking') {
      if (ev.start) turn.pendingThinking = true;
      const piece = typeof ev.text === 'string' ? ev.text : '';
      let seg = last(turn);
      if (!seg || seg.type !== 'thinking' || turn.pendingThinking) { seg = { type: 'thinking', text: '', rev: 0 }; turn.segments.push(seg); turn.pendingThinking = false; }
      if (piece) seg.text += piece;
      bump(turn, seg);
    } else if (ev.kind === 'tool') {
      const id = clip(ev.id, 80);
      let seg = turn.segments.find((s) => s.type === 'tool' && s.id === id);
      if (!seg) { seg = { type: 'tool', id, name: clip(ev.name || 'tool', 80), target: '', status: 'running', output: '', rev: 0 }; turn.segments.push(seg); }
      if (ev.target) seg.target = clip(ev.target, 240);
      bump(turn, seg);
    } else if (ev.kind === 'tool-result') {
      const seg = turn.segments.find((s) => s.type === 'tool' && s.id === ev.id);
      if (seg) { seg.status = ev.ok === false ? 'error' : 'ok'; seg.output = clip(ev.text, 2000); bump(turn, seg); }
    }
    return turn;
  }

  // What the turn is doing right now, from its last segment: 'thinking' | 'tool' | 'text' | '' (nothing yet).
  function turnPhase(turn) {
    const s = turn && last(turn);
    if (!s) return '';
    if (s.type === 'tool') return s.status === 'running' ? 'tool' : 'text';
    return s.type;
  }

  // A kept agent-text message → a finished turn: the steps (compact, no output) then the answer.
  function turnFromMessage(m) {
    const turn = newTurn(m && (m.runId || m.run));
    const steps = Array.isArray(m && m.steps) ? m.steps : [];
    steps.slice(0, 30).forEach((s, i) => { if (s && typeof s === 'object') turn.segments.push({ type: 'tool', id: 'k' + i, name: clip(s.name || 'tool', 80), target: clip(s.target || '', 240), status: s.ok === false ? 'error' : 'ok', output: '', rev: 1, kept: true }); });
    if (m && typeof m.text === 'string' && m.text.trim()) turn.segments.push({ type: 'text', text: m.text, rev: 1 });
    turn.stepsTotal = Number(m && m.stepsTotal) || steps.length;
    return turn;
  }

  // The family of a tool, from its name (Claude Code's tool names; Codex's are mapped to the same ones by lib/agent-stream.js).
  function toolKind(name) {
    const n = String(name || '');
    if (n === 'Read') return 'read';
    if (n === 'Edit' || n === 'Write' || n === 'MultiEdit' || n === 'NotebookEdit') return 'edit';
    if (n === 'Bash' || n === 'BashOutput') return 'run';
    if (n === 'Grep' || n === 'Glob') return 'search';
    if (n === 'WebFetch' || n === 'WebSearch') return 'web';
    if (n === 'Task' || n === 'Agent') return 'agent';
    return 'other';
  }

  // ---- terminal view --------------------------------------------------------------------------------------------
  const stripAnsi = (s) => String(s == null ? '' : s).replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r(?!\n)/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

  // A tool event as the text a terminal would show (the caller prints a tool's header once): "● Read src/x.js", then the head of its output. Text and thinking are not here (the terminal has the raw lines).
  function terminalLine(ev) {
    if (!ev) return '';
    if (ev.kind === 'tool') return '● ' + String(ev.name || 'tool') + (ev.target ? ' ' + ev.target : '') + '\n';
    if (ev.kind === 'tool-result') {
      const body = stripAnsi(ev.text || '').replace(/\s+$/g, '');
      const lines = body ? body.split('\n') : [];
      const shown = lines.slice(0, 12).map((l) => '  ' + l.slice(0, 240)).join('\n');
      return (shown ? shown + (lines.length > 12 ? '\n  … (' + (lines.length - 12) + ' more lines)' : '') + '\n' : '') + (ev.ok === false ? '  ✗ failed\n' : '');
    }
    return '';
  }
  const TERM_MAX = 200 * 1024;
  function trimTerminal(buf, max) {
    const m = max || TERM_MAX;
    if (buf.length <= m) return buf;
    const cut = buf.indexOf('\n', buf.length - m);
    return '…\n' + buf.slice(cut >= 0 ? cut + 1 : buf.length - m);
  }

  // ---- which messages are shown -----------------------------------------------------------------------------------
  // The chat shows a run's kept answer (`agent-text`) when it has words or steps; the journal never does (its status lines are the story there).
  const isShownMessage = (m) => !!m && (m.kind !== 'agent-text' || !!(m.text && String(m.text).trim()) || (Array.isArray(m.steps) && m.steps.length > 0));
  const isJournalMessage = (m) => !!m && m.kind !== 'agent-text';

  // Older messages loaded by `chat.history` go before the ones already known; an id seen twice is kept once. → a new array, oldest first.
  function mergeOlder(known, older) {
    const seen = new Set(known.map((m) => m.id));
    return older.filter((m) => m && m.id && !seen.has(m.id)).concat(known);
  }

  const api = { composerKey, pushHistory, newTurn, applyDelta, turnPhase, turnFromMessage, toolKind, stripAnsi, terminalLine, trimTerminal, TERM_MAX, isShownMessage, isJournalMessage, mergeOlder };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpectoChat = api;
})(typeof window !== 'undefined' ? window : globalThis);
