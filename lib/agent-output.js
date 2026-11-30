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

const { createStream } = require('./agent-stream');

const OUTPUT_KINDS = ['text', 'claude-stream-json', 'codex-jsonl'];
const isOutputKind = (k) => OUTPUT_KINDS.includes(k);

const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
const emptyUsage = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: null, durationMs: 0, numTurns: 0, sessionId: null, model: null });
// What a run has consumed SO FAR (for the budget meter, lib/budget.js) — tokens summed from the agent's own events; `costUsd`
// only when the agent reports a cost mid-run (none does: Claude Code reports it with the final result). `cacheCreation1hTokens`
// is the part of the cache writes billed at the 1-hour price (a subset of cacheCreationTokens).
const emptyProgress = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cacheCreation1hTokens: 0, costUsd: null, model: null });

// A session id read from an agent's output ends up on a command line later (`claude --resume <id>`, `codex exec resume
// <id>`): only a plain token that cannot be read as an option is kept (a UUID in practice).
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const isSessionId = (v) => typeof v === 'string' && SESSION_ID_RE.test(v);
const cleanSession = (v) => (isSessionId(v) ? v : null);
const cleanModel = (v) => (typeof v === 'string' && /^[\w.:/@+-]{1,100}$/.test(v) ? v : null);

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
// opts.priorCostUsd: the cost the session had already reached when it was resumed. Claude Code reports `usage` for the
// invocation but `total_cost_usd` / `modelUsage` for the whole session (checked on 2.1.322 by resuming a session:
// the second result's cost was the sum of both), so a resumed run's own cost is the difference — counting the
// reported total again for every answer would bill the first turns again and again.
// `result.modelUsage` → [{ model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreation1hTokens, costUsd }]: the
// cost Claude Code itself computed for each model, with the tokens it covers (cumulative over a resumed session, like total_cost_usd).
// What lib/pricing.js learns the price ratios from. Claude Code may split the cache writes per model (`cacheCreationEphemeral1hInputTokens`);
// when it does not, the split is taken from the run's own `usage.cache_creation` — all 1-hour when the run wrote no 5-minute cache, in
// proportion for a single model, and a model whose split cannot be told is left out (a wrong split would teach a wrong ratio).
function modelBreakdown(mu, runUsage) {
  if (!mu || typeof mu !== 'object' || Array.isArray(mu)) return [];
  const names = Object.keys(mu).slice(0, 8);
  const cc = (runUsage && runUsage.cache_creation) || {};
  const run1h = num(cc.ephemeral_1h_input_tokens), run5m = num(cc.ephemeral_5m_input_tokens), runAll = num(runUsage && runUsage.cache_creation_input_tokens);
  const out = [];
  for (const name of names) {
    const m = mu[name]; const model = cleanModel(name);
    if (!model || !m || typeof m !== 'object') continue;
    const costUsd = typeof m.costUSD === 'number' && isFinite(m.costUSD) && m.costUSD >= 0 ? m.costUSD : null;
    if (costUsd === null) continue;
    const created = num(m.cacheCreationInputTokens);
    let w1h;
    if (typeof m.cacheCreationEphemeral1hInputTokens === 'number') w1h = num(m.cacheCreationEphemeral1hInputTokens);
    else if (!created) w1h = 0;
    else if (runUsage && runUsage.cache_creation && run5m === 0) w1h = created;
    else if (names.length === 1 && runAll > 0 && runUsage && runUsage.cache_creation) w1h = Math.min(created, Math.round(created * run1h / runAll));
    else continue;
    out.push({ model, inputTokens: num(m.inputTokens), outputTokens: num(m.outputTokens), cacheReadTokens: num(m.cacheReadInputTokens), cacheCreationTokens: created, cacheCreation1hTokens: Math.min(w1h, created), costUsd });
  }
  return out;
}

function claudeParser(now, opts) {
  const started = now();
  const prior = opts && typeof opts.priorCostUsd === 'number' && opts.priorCostUsd >= 0 ? opts.priorCostUsd : null;
  let usage = null, sessionId = null, sawText = false, model = null, sessionCost = null;
  // Every model that did work in the run (D97a): `result.modelUsage` is keyed by model id, and a sub-agent may run another one than the session.
  let models = [];
  // One API message is announced once per content block (thinking, text, tool use…), every time with the same usage: keep the
  // last per message id so the sum is the run's real consumption so far. A sub-agent's messages cost money too.
  const messages = new Map();
  // What the agent does while it works (the typed answer, its steps): lib/agent-stream.js, drawn live by the dashboard chat (D98a).
  const stream = createStream({ cwd: opts && opts.cwd });
  return {
    line(l) {
      const ev = parseJson(l);
      if (!ev) return splitLines(l); // not an event: keep it as plain text (robustness)
      stream.claude(ev);
      if (ev.session_id && !sessionId) sessionId = cleanSession(String(ev.session_id));
      if (ev.type === 'system' && ev.subtype === 'init' && !model) model = cleanModel(ev.model);
      if (ev.type === 'assistant' && ev.message && ev.message.usage && typeof ev.message.id === 'string') {
        const mu = ev.message.usage, cc = mu.cache_creation || {};
        messages.set(ev.message.id.slice(0, 100), {
          inputTokens: num(mu.input_tokens), outputTokens: num(mu.output_tokens), cacheReadTokens: num(mu.cache_read_input_tokens),
          cacheCreationTokens: num(mu.cache_creation_input_tokens), cacheCreation1hTokens: num(cc.ephemeral_1h_input_tokens),
        });
        if (!model && cleanModel(ev.message.model)) model = cleanModel(ev.message.model);
      }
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
        const total = typeof ev.total_cost_usd === 'number' && isFinite(ev.total_cost_usd) && ev.total_cost_usd >= 0 ? ev.total_cost_usd : null;
        sessionCost = total;
        const breakdown = modelBreakdown(ev.modelUsage, u);
        if (ev.modelUsage && typeof ev.modelUsage === 'object' && !Array.isArray(ev.modelUsage)) models = Object.keys(ev.modelUsage).map(cleanModel).filter(Boolean).slice(0, 8);
        if (!model && models.length) model = models[0];
        usage = {
          inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens),
          cacheReadTokens: num(u.cache_read_input_tokens), cacheCreationTokens: num(u.cache_creation_input_tokens),
          ...(num(u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) ? { cacheCreation1hTokens: num(u.cache_creation.ephemeral_1h_input_tokens) } : {}),
          costUsd: total === null ? null : (prior !== null && total >= prior ? total - prior : total),
          durationMs: num(ev.duration_ms) || (now() - started), numTurns: num(ev.num_turns),
          sessionId: cleanSession(String(ev.session_id || sessionId || '')), model,
          ...(breakdown.length ? { modelBreakdown: breakdown } : {}),
          ...(models.length ? { models } : {}),
        };
        // A run that failed before any assistant text (auth, limits…) only says why in `result`.
        if (!sawText && ev.is_error && typeof ev.result === 'string') return splitLines(ev.result);
        if (!sawText && typeof ev.result === 'string') { sawText = true; return splitLines(ev.result); }
      }
      return []; // system / rate_limit_event / user (tool results) / unknown: nothing to show
    },
    usage: () => usage,
    progress() {
      if (usage) return { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cacheReadTokens, cacheCreationTokens: usage.cacheCreationTokens, cacheCreation1hTokens: usage.cacheCreation1hTokens || 0, costUsd: usage.costUsd, model };
      if (!messages.size) return null;
      const p = emptyProgress();
      for (const m of messages.values()) for (const k of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'cacheCreation1hTokens']) p[k] += m[k];
      p.model = model;
      return p;
    },
    reportsUsage: true,
    sessionId: () => sessionId,
    model: () => model,
    models: () => (models.length ? models : (model ? [model] : [])),
    sessionCost: () => sessionCost,
    events: () => stream.take(),
    steps: () => stream.steps(),
  };
}

function codexParser(now, opts) {
  const started = now();
  const stream = createStream({ cwd: opts && opts.cwd });
  const total = emptyUsage();
  let sawUsage = false, sessionId = null, lastError = null;
  return {
    line(l) {
      const ev = parseJson(l);
      if (!ev) return splitLines(l);
      stream.codex(ev);
      if (ev.type === 'thread.started' && ev.thread_id) { sessionId = cleanSession(String(ev.thread_id)); return []; }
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
      return { ...total, costUsd: null, durationMs: now() - started, sessionId, model: null };
    },
    // Codex reports usage when a turn ends (`turn.completed`), never mid-turn, and no cost at all.
    progress() { return sawUsage ? { ...emptyProgress(), inputTokens: total.inputTokens, outputTokens: total.outputTokens, cacheReadTokens: total.cacheReadTokens } : null; },
    reportsUsage: true,
    sessionId: () => sessionId,
    model: () => null, // `codex exec --json` does not say which model ran
    models: () => [],
    sessionCost: () => null,
    events: () => stream.take(),
    steps: () => stream.steps(),
  };
}

function textParser() {
  return { line: (l) => [String(l)], usage: () => null, progress: () => null, reportsUsage: false, sessionId: () => null, model: () => null, models: () => [], sessionCost: () => null, events: () => [], steps: () => ({ steps: [], total: 0 }) };
}

// createParser(kind, { now, priorCostUsd, cwd }) → { line(l) → string[], usage() → usage|null, sessionId() → string|null,
// model() → string|null, sessionCost() → the session's cumulative cost as the agent reports it, or null,
// events() → the live events since the last call (lib/agent-stream.js), steps() → { steps, total } what the agent did }
function createParser(kind, opts) {
  const now = (opts && opts.now) || Date.now;
  if (kind === 'claude-stream-json') return claudeParser(now, opts);
  if (kind === 'codex-jsonl') return codexParser(now, opts);
  return textParser();
}

// Parse a whole captured output at once (summaries, meeting notes, the eval harness).
// → { text, usage, sessionId, model, sessionCost } — `text` is the lines joined back with '\n'; `sessionCost` is the
// session's cumulative cost as the agent reports it (pass it back as `priorCostUsd` when that session is resumed).
function parseAll(kind, raw, opts) {
  const p = createParser(kind, opts);
  const lines = [];
  for (const l of String(raw == null ? '' : raw).split(/\r?\n/)) if (l !== '' || kind === 'text') lines.push(...p.line(l));
  return { text: lines.join('\n'), usage: p.usage(), sessionId: p.sessionId(), model: p.model(), sessionCost: p.sessionCost() };
}

// Collects a one-shot run's whole output (summaries, meeting notes): feed stdout/stderr chunks, then read
// result() → { text, usage, sessionId, model }. Plain-text agents keep the historical behaviour (stdout and stderr
// interleaved as they came); NDJSON agents are decoded from stdout, with stderr appended after.
function createCollector(kind, opts) {
  let outRaw = '', errRaw = '', both = '';
  return {
    stdout(d) { outRaw += d; both += d; },
    stderr(d) { errRaw += d; both += d; },
    result() {
      if (!isOutputKind(kind) || kind === 'text') return { text: both, usage: null, sessionId: null, model: null };
      const r = parseAll(kind, outRaw, opts);
      return { ...r, text: [r.text, errRaw.trim()].filter(Boolean).join('\n') };
    },
  };
}

// What a run that was stopped before it could report (a budget stop, the Stop button) still consumed, from its progress → a usage
// record flagged `partial`, or null when nothing was seen. `costUsd` is an ESTIMATE when given (flagged `costEstimated`): the
// caller learned it from earlier reports (lib/budget.js), the agent never said it.
function partialUsage(progress, { durationMs, costUsd } = {}) {
  if (!progress) return null;
  const tokens = progress.inputTokens + progress.outputTokens + progress.cacheReadTokens + progress.cacheCreationTokens;
  if (!tokens) return null;
  return {
    inputTokens: progress.inputTokens, outputTokens: progress.outputTokens, cacheReadTokens: progress.cacheReadTokens, cacheCreationTokens: progress.cacheCreationTokens,
    cacheCreation1hTokens: progress.cacheCreation1hTokens || 0, costUsd: typeof costUsd === 'number' ? costUsd : null, ...(typeof costUsd === 'number' ? { costEstimated: true } : {}),
    durationMs: durationMs || 0, numTurns: 0, sessionId: null, model: progress.model || null, partial: true,
  };
}

module.exports = { OUTPUT_KINDS, isOutputKind, createParser, parseAll, createCollector, emptyUsage, emptyProgress, partialUsage, isSessionId };
