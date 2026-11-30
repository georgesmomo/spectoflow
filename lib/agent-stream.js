'use strict';
/*
 * What an agent does WHILE it works, as small structured events the dashboard chat draws live (D98a): the answer as it is typed,
 * "Thinking…", "Reading src/x.js", "Running npm test" with the command's output. Pure: no I/O, no clock.
 *
 * Event shapes (every field bounded, every string scrubbed of what looks like a credential):
 *   { kind: 'text',        text, start? }          a piece of the answer (`start`: a new block begins; `::spectoflow` lines never appear here)
 *   { kind: 'thinking',    text, start? }          a piece of the agent's reasoning ('' = it started thinking)
 *   { kind: 'tool',        id, name, target }      a tool call (announced when it starts, announced again with its target once known: upsert by `id`)
 *   { kind: 'tool-result', id, ok, text }          what the tool answered (the head of it)
 *
 * Sources: Claude Code `--output-format stream-json --include-partial-messages` (`stream_event` deltas, completed `assistant` messages,
 * `user` tool results — shapes read from a real 2.1.322 run, see test/fixtures/claude-stream-partial.jsonl) and `codex exec --json`
 * (`item.started` / `item.completed`: agent_message, reasoning, command_execution, file_change, mcp_tool_call, web_search). Without the partial
 * flag Claude still yields a text event per completed message, and tools — only the typing effect is lost.
 */

const TARGET_MAX = 200;       // a tool's target (path, command, query)
const RESULT_MAX = 2000;      // the head of a tool's answer
const STEPS_MAX = 30;         // the steps kept on the persisted answer
const THINKING_MAX = 4000;    // reasoning shown per block (the rest is dropped)

// The agent printed it, so showing it is no leak — but a command line or an output can carry a credential the person never meant to put
// on a screen shared online. The common shapes are masked; this is a courtesy, not a guarantee.
const SECRET_RES = [
  /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|spf_[A-Za-z0-9]{16,})/g,
  /(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b((?:[A-Z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Z0-9_]*)\s*[=:]\s*)(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"']{4,})/gi,
];
function scrub(s) {
  let out = String(s == null ? '' : s);
  out = out.replace(SECRET_RES[0], '[hidden]').replace(SECRET_RES[1], '$1[hidden]').replace(SECRET_RES[2], '$1[hidden]');
  return out;
}
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
// Terminal colour codes and other control characters out of a tool's output (a build prints them); tabs and line breaks stay.
const stripAnsi = (s) => String(s).replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

// A path relative to the project when it lies inside it (shorter, and it says nothing about the machine).
function relPath(p, cwd) {
  const s = String(p || '');
  if (cwd && s.startsWith(cwd + '/')) return s.slice(cwd.length + 1);
  return s;
}
const oneLine = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

// A short, human target for a tool call: the file, the command, the pattern, the address. '' when nothing sensible is there.
function summarizeTool(name, input, { cwd } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const str = (v) => (typeof v === 'string' ? v : '');
  let t = '';
  switch (name) {
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit': t = relPath(str(i.file_path) || str(i.notebook_path) || str(i.path), cwd); break;
    case 'Bash': case 'BashOutput': t = oneLine(str(i.command) || str(i.bash_id)); break;
    case 'Grep': t = oneLine(str(i.pattern)) + (i.path ? ' in ' + relPath(str(i.path), cwd) : ''); break;
    case 'Glob': t = oneLine(str(i.pattern)); break;
    case 'WebFetch': t = oneLine(str(i.url)); break;
    case 'WebSearch': t = oneLine(str(i.query)); break;
    case 'Task': case 'Agent': t = oneLine(str(i.description) || str(i.subagent_type)); break;
    case 'TodoWrite': t = Array.isArray(i.todos) ? i.todos.length + ' item' + (i.todos.length === 1 ? '' : 's') : ''; break;
    default: {
      // an MCP tool or another one: the first short string it was given
      const k = ['file_path', 'path', 'command', 'query', 'url', 'pattern', 'name', 'title', 'description'].find((x) => typeof i[x] === 'string' && i[x]);
      t = k ? (k.endsWith('path') ? relPath(i[k], cwd) : oneLine(i[k])) : '';
    }
  }
  return clip(scrub(t), TARGET_MAX);
}

// Holds a text stream line by line so a `::spectoflow …` line (a sentinel the pipeline turns into a message, a question, a learned fact) never
// shows up as typed text — even when it arrives in pieces. push(text) → what may be shown now; flush() → whatever was held back.
const SENTINEL = '::spectoflow';
function createLineFilter() {
  let tail = '';
  const isSentinel = (line) => line.trimStart().startsWith(SENTINEL);
  return {
    push(text) {
      const buf = tail + String(text == null ? '' : text);
      const cut = buf.lastIndexOf('\n');
      let out = '';
      if (cut >= 0) {
        for (const line of buf.slice(0, cut + 1).split('\n').slice(0, -1)) if (!isSentinel(line)) out += line + '\n';
      }
      const piece = buf.slice(cut + 1);
      const t = piece.trimStart();
      const hold = t.length <= SENTINEL.length ? SENTINEL.startsWith(t) : t.startsWith(SENTINEL);
      if (hold && piece) { tail = piece; return out; }
      tail = '';
      return out + piece;
    },
    flush() { const t = tail; tail = ''; return t && !isSentinel(t) ? t : ''; },
  };
}

function createStream({ cwd } = {}) {
  const queue = [];
  const steps = new Map();             // tool id -> { name, target, ok }
  const blocks = new Map();            // content block index -> { type }, per Claude message
  const streamedText = new Set(), streamedThinking = new Set(); // api message ids whose text / reasoning already arrived as deltas
  const filter = createLineFilter();
  let curMsg = null, thinkingChars = 0, toolCount = 0;
  // Nobody drains the queue when a one-shot run is only collected (a summary): keep the newest events, never grow without end.
  const push = (ev) => { queue.push(ev); if (queue.length > 4000) queue.splice(0, 2000); };
  const text = (s, start) => {
    if (start) { const rest = filter.flush(); if (rest) push({ kind: 'text', text: rest }); push({ kind: 'text', text: '', start: true }); }
    const shown = filter.push(s);
    if (shown) push({ kind: 'text', text: scrub(shown) });
  };
  const endText = () => { const rest = filter.flush(); if (rest) push({ kind: 'text', text: scrub(rest) }); };
  const thinking = (s, start) => {
    if (start) { thinkingChars = 0; push({ kind: 'thinking', text: '', start: true }); }
    if (!s || thinkingChars >= THINKING_MAX) return;
    const piece = String(s).slice(0, THINKING_MAX - thinkingChars);
    thinkingChars += piece.length;
    push({ kind: 'thinking', text: scrub(piece) });
  };
  const tool = (id, name, target) => {
    id = clip(String(id || ''), 80); name = clip(String(name || 'tool'), 80);
    if (!id) return;
    const known = steps.get(id);
    if (known) { if (target && target !== known.target) { known.target = target; push({ kind: 'tool', id, name: known.name, target }); } return; }
    if (++toolCount > 400) return; // a run that calls tools without end does not flood the page
    steps.set(id, { name, target: target || '' });
    push({ kind: 'tool', id, name, target: target || '' });
  };
  const result = (id, ok, body) => {
    id = clip(String(id || ''), 80);
    const s = steps.get(id); if (!s) return;
    s.ok = !!ok;
    push({ kind: 'tool-result', id, ok: !!ok, text: clip(scrub(stripAnsi(body)), RESULT_MAX) });
  };
  const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n') : '');

  return {
    // One Claude Code stream-json event.
    claude(ev) {
      if (!ev || ev.parent_tool_use_id) return; // a sub-agent's own work is not the run's voice
      if (ev.type === 'stream_event' && ev.event && typeof ev.event === 'object') {
        const e = ev.event;
        if (e.type === 'message_start') { blocks.clear(); curMsg = (e.message && e.message.id) || ev.api_message_id || null; return; }
        if (e.type === 'content_block_start') {
          const b = e.content_block || {};
          blocks.set(e.index, { type: b.type });
          if (b.type === 'text') { if (curMsg) streamedText.add(curMsg); text('', true); }
          else if (b.type === 'thinking') { if (curMsg) streamedThinking.add(curMsg); thinking('', true); }
          else if (b.type === 'tool_use') tool(b.id, b.name, '');
          return;
        }
        if (e.type === 'content_block_delta' && e.delta) {
          const d = e.delta;
          if (d.type === 'text_delta' && typeof d.text === 'string') text(d.text, false);
          else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') thinking(d.thinking, false);
          return;
        }
        if (e.type === 'content_block_stop') { const b = blocks.get(e.index); if (b && b.type === 'text') endText(); return; }
        return;
      }
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        const mid = ev.message.id;
        for (const b of ev.message.content) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'tool_use') tool(b.id, b.name, summarizeTool(b.name, b.input, { cwd }));
          else if (b.type === 'text' && typeof b.text === 'string' && !streamedText.has(mid)) { text(b.text, true); endText(); }
          else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking && !streamedThinking.has(mid)) { thinking(b.thinking, true); }
        }
        return;
      }
      if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content)) {
        for (const b of ev.message.content) if (b && b.type === 'tool_result') result(b.tool_use_id, !b.is_error, resultText(b.content));
      }
    },
    // One `codex exec --json` event.
    codex(ev) {
      if (!ev || (ev.type !== 'item.started' && ev.type !== 'item.completed')) return;
      const it = ev.item || {};
      const done = ev.type === 'item.completed';
      if (it.type === 'agent_message' && done && typeof it.text === 'string') { text(it.text, true); endText(); return; }
      if (it.type === 'reasoning' && done && typeof it.text === 'string') { thinking(it.text, true); return; }
      if (it.type === 'command_execution') {
        tool(it.id, 'Bash', clip(scrub(oneLine(it.command)), TARGET_MAX));
        if (done) result(it.id, it.exit_code === 0 || it.exit_code == null && it.status !== 'failed', it.aggregated_output);
        return;
      }
      if (it.type === 'file_change') {
        const paths = Array.isArray(it.changes) ? it.changes.map((c) => relPath(c && c.path, cwd)).filter(Boolean) : [];
        tool(it.id, 'Edit', clip(paths.slice(0, 4).join(', ') + (paths.length > 4 ? ` +${paths.length - 4}` : ''), TARGET_MAX));
        if (done) result(it.id, it.status !== 'failed', '');
        return;
      }
      if (it.type === 'mcp_tool_call') {
        tool(it.id, [it.server, it.tool].filter(Boolean).join('.') || 'tool', '');
        if (done) result(it.id, it.status !== 'failed', typeof it.error === 'string' ? it.error : '');
        return;
      }
      if (it.type === 'web_search') { tool(it.id, 'WebSearch', clip(scrub(oneLine(it.query)), TARGET_MAX)); if (done) result(it.id, true, ''); }
    },
    // The events produced since the last call.
    take() { return queue.length ? queue.splice(0, queue.length) : []; },
    // What was done, compact, for the answer kept in the chat's log: [{ name, target, ok? }] (≤ STEPS_MAX) and how many there were.
    steps() {
      const all = [...steps.values()];
      return { steps: all.slice(0, STEPS_MAX).map((s) => ({ name: s.name, target: s.target, ...(s.ok === false ? { ok: false } : {}) })), total: all.length };
    },
  };
}

module.exports = { createStream, createLineFilter, summarizeTool, scrub, stripAnsi, STEPS_MAX, RESULT_MAX, TARGET_MAX };
