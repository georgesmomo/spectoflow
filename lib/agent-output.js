'use strict';
/*
 * Reads an agent's machine-readable output (NDJSON) and splits it into what spectoflow already knows how
 * to consume — plain text lines (sentinels, chat messages) — and what it could not see before: the real
 * usage of the run (tokens, cost, duration). Pure: no I/O, no clock besides the injectable `now`.
 *
 * Kinds (the `output` field of an agent in lib/adapters.js):
 *   'text'               plain stdout, every line is text, no usage (the default, and every custom runner)
 *   'claude-stream-json' `claude -p --output-format stream-json --verbose`
 *   'codex-jsonl'        `codex exec --json`
 *
 * Verified against Claude Code 2.1.x: `{"type":"system","subtype":"init","session_id"}`,
 * `{"type":"assistant","message":{"content":[{"type":"text","text"}]}}`, and a final `{"type":"result",
 * "total_cost_usd","duration_ms","num_turns","session_id","usage":{input_tokens,output_tokens,
 * cache_read_input_tokens,cache_creation_input_tokens}}`.
 * Codex events follow the documented `codex exec --json` shapes (`thread.started`, `item.completed` with an
 * `agent_message` item, `turn.completed` with `usage`, `turn.failed`, `error`) and were only partly seen live
 * (a failing turn) — see test/agent-output.test.js for the fixtures.
 *
 * Usage is normalized across agents: `inputTokens` is the UNCACHED input (Claude reports it that way; Codex's
 * `input_tokens` includes the cached part, so it is subtracted), cache reads and writes are separate.
 */

const OUTPUT_KINDS = ['text', 'claude-stream-json', 'codex-jsonl'];
const isOutputKind = (k) => OUTPUT_KINDS.includes(k);

const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
const emptyUsage = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: null, durationMs: 0, numTurns: 0, sessionId: null });

// Text with line breaks → separate lines (a trailing newline does not add an empty line).
function splitLines(text) {
  const s = String(text == null ? '' : text).replace(/\r\n/g, '\n');
  if (!s) return [];
  const lines = s.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function parseJson(line) {
  const s = String(line).trim();
  if (s[0] !== '{') return null;
  try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) && typeof o.type === 'string' ? o : null; }
  catch { return null; }
}

// ---- parsers: each `line(l)` returns the text lines to feed to the text pipeline ------------------------
function claudeParser(now) {
  const started = now();
  let usage = null, sessionId = null, sawText = false;
  return {
    line(l) {
      const ev = parseJson(l);
      if (!ev) return splitLines(l); // not an event: keep it as plain text (robustness)
      if (ev.session_id && !sessionId) sessionId = String(ev.session_id);
      if (ev.type === 'assistant') {
        if (ev.parent_tool_use_id) return []; // a sub-agent's own narration is not the run's voice
        const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
        const out = [];
        for (const b of content) if (b && b.type === 'text' && typeof b.text === 'string') out.push(...splitLines(b.text));
        if (out.length) sawText = true;
        return out;
      }
      if (ev.type === 'result') {
        const u = ev.usage || {};
        usage = {
          inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens),
          cacheReadTokens: num(u.cache_read_input_tokens), cacheCreationTokens: num(u.cache_creation_input_tokens),
          costUsd: typeof ev.total_cost_usd === 'number' && isFinite(ev.total_cost_usd) ? ev.total_cost_usd : null,
          durationMs: num(ev.duration_ms) || (now() - started), numTurns: num(ev.num_turns),
          sessionId: String(ev.session_id || sessionId || '') || null,
        };
        // A run that failed before any assistant text (auth, limits…) only says why in `result`.
        if (!sawText && ev.is_error && typeof ev.result === 'string') return splitLines(ev.result);
        if (!sawText && typeof ev.result === 'string') { sawText = true; return splitLines(ev.result); }
      }
      return []; // system / rate_limit_event / user (tool results) / unknown: nothing to show
    },
    usage: () => usage,
    sessionId: () => sessionId,
  };
}

function codexParser(now) {
  const started = now();
  const total = emptyUsage();
  let sawUsage = false, sessionId = null, lastError = null;
  return {
    line(l) {
      const ev = parseJson(l);
      if (!ev) return splitLines(l);
      if (ev.type === 'thread.started' && ev.thread_id) { sessionId = String(ev.thread_id); return []; }
      if (ev.type === 'item.completed' || ev.type === 'item.updated') {
        const it = ev.item || {};
        if (ev.type === 'item.completed' && it.type === 'agent_message' && typeof it.text === 'string') return splitLines(it.text);
        return []; // reasoning, command_execution, file_change, warnings…
      }
      if (ev.type === 'turn.completed') {
        const u = ev.usage || {};
        const cached = num(u.cached_input_tokens);
        total.inputTokens += Math.max(0, num(u.input_tokens) - cached);
        total.cacheReadTokens += cached;
        total.outputTokens += num(u.output_tokens);
        total.numTurns += 1; sawUsage = true;
        return [];
      }
      if (ev.type === 'turn.failed' || ev.type === 'error') {
        const msg = (ev.error && ev.error.message) || ev.message;
        // `error` then `turn.failed` carry the same message: say it once.
        if (typeof msg === 'string' && msg && msg !== lastError) { lastError = msg; return ['error: ' + msg]; }
      }
      return [];
    },
    usage() {
      if (!sawUsage) return null;
      return { ...total, costUsd: null, durationMs: now() - started, sessionId };
    },
    sessionId: () => sessionId,
  };
}

function textParser() {
  return { line: (l) => [String(l)], usage: () => null, sessionId: () => null };
}

// createParser(kind, { now }) → { line(l) → string[], usage() → usage|null, sessionId() → string|null }
function createParser(kind, opts) {
  const now = (opts && opts.now) || Date.now;
  if (kind === 'claude-stream-json') return claudeParser(now);
  if (kind === 'codex-jsonl') return codexParser(now);
  return textParser();
}

// Parse a whole captured output at once (summaries, meeting notes, the eval harness).
// → { text, usage, sessionId } — `text` is the lines joined back with '\n'.
function parseAll(kind, raw, opts) {
  const p = createParser(kind, opts);
  const lines = [];
  for (const l of String(raw == null ? '' : raw).split(/\r?\n/)) if (l !== '' || kind === 'text') lines.push(...p.line(l));
  return { text: lines.join('\n'), usage: p.usage(), sessionId: p.sessionId() };
}

// Collects a one-shot run's whole output (summaries, meeting notes): feed stdout/stderr chunks, then read
// result() → { text, usage, sessionId }. Plain-text agents keep the historical behaviour (stdout and stderr
// interleaved as they came); NDJSON agents are decoded from stdout, with stderr appended after.
function createCollector(kind, opts) {
  let outRaw = '', errRaw = '', both = '';
  return {
    stdout(d) { outRaw += d; both += d; },
    stderr(d) { errRaw += d; both += d; },
    result() {
      if (!isOutputKind(kind) || kind === 'text') return { text: both, usage: null, sessionId: null };
      const r = parseAll(kind, outRaw, opts);
      return { ...r, text: [r.text, errRaw.trim()].filter(Boolean).join('\n') };
    },
  };
}

module.exports = { OUTPUT_KINDS, isOutputKind, createParser, parseAll, createCollector, emptyUsage };
