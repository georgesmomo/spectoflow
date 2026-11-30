'use strict';
/*
 * Chat "Summarize" — condenses the group-chat log down to one digest message, via the same
 * configured agent runner (kept separate from runner.js since it captures the child's raw stdout as
 * one summary, not sentinel-parsed lines; unit-testable without an HTTP server, same as runner.js).
 * Deliberately REPLACES runtime.messages rather than appending: a digest that leaves the full history
 * sitting right below it doesn't condense anything — it just adds noise on top of noise.
 */
const { spawn } = require('child_process');
const store = require('../store');
const { resolveRunnerCommand, resolveRunnerOutput, trackChild, agentFor, childEnv, modelFor } = require('./runner');
const adapters = require('../adapters');
const agentOutput = require('../agent-output');
const usageLib = require('../usage');
const runnerTrust = require('../runner-trust');
const budgetLib = require('../budget');

const DEFAULT_LIMIT = 40;

// "role: text" lines, oldest first, capped to the most recent `limit` entries.
function formatLog(messages, limit = DEFAULT_LIMIT) {
  return (messages || []).slice(-limit).map((m) => `${m.role}: ${m.text}`).join('\n');
}

// Summarizes runtime.messages (excluding prior summaries, so re-summarizing doesn't compound) into
// one new message of kind 'summary', REPLACING the log. Returns { child } on success or { error } —
// mirrors startRun's shape, without the sentinel-line streaming runner.js does (this is a one-shot
// digest, not a task run).
function runSummarize(root, { agent, remote = false, account } = {}, emit) {
  const cfg = store.readConfig(root);
  const which = agentFor(cfg, agent, remote);
  if (account && account.agent !== which) return { error: `This run was given a ${account.agent} account, but it runs ${which}.` };
  const cmdStr = resolveRunnerCommand(root, cfg, which, remote ? { remote: true } : undefined);
  if (!cmdStr) return { error: `No runner configured for "${which}".` };
  const blocked = runnerTrust.blockedMessage(root, which, cmdStr);
  if (blocked) return { error: blocked, untrustedRunner: { agent: which, command: cmdStr } };
  // A budget already reached (D87): a one-shot run costs money too.
  const room = budgetLib.gate(root, { remote: undefined, reportsUsage: true });
  if (!room.ok) return { error: `budget-exceeded: ${room.blocked.message}`, budgetExceeded: room.blocked };

  const rt = store.readRuntime(root);
  const messages = (rt.messages || []).filter((m) => m.kind !== 'summary');
  if (!messages.length) return { error: 'Nothing to summarize yet.' };
  const summarizedIds = new Set(messages.map((m) => m.id));

  const prompt = 'Summarize this project\'s recent activity log in 3-6 concise bullet points — '
    + 'what was built, decided, or is blocked. Reply with the summary text only: no preamble, no '
    + 'sentinel lines, and do not read, search or edit any files — answer using only the log below.'
    + '\n\n' + formatLog(messages);

  // The project's default model for this agent (D97a): a one-shot digest runs on it too, never on the account's most expensive one.
  const modelPick = modelFor(cfg, which, cmdStr, { remote });
  const parts = modelPick ? adapters.applyModel(cmdStr.split(/\s+/).filter(Boolean), which, modelPick.id) : cmdStr.split(/\s+/).filter(Boolean);
  const runId = 'summarize-' + Date.now().toString(36);
  // Emitted before the spawn attempt (same order runner.js uses) so the client's "agent running"
  // indicator lights up immediately, and so a spawn failure below still gets a matching run-end
  // rather than leaving that indicator stuck on.
  if (emit) emit({ type: 'run-start', run: { id: runId } });
  let child;
  // windowsHide: without it, spawning a .cmd-shimmed CLI on Windows pops up a real console window.
  try { child = spawn(parts[0], [...parts.slice(1), prompt], { cwd: root, env: childEnv(remote, account), windowsHide: true }); }
  catch (e) { if (emit) emit({ type: 'run-end', runId, code: 1 }); return { error: e.message }; }
  try { child.stdin && child.stdin.end(); } catch {}

  const collector = agentOutput.createCollector(resolveRunnerOutput(cfg, which, cmdStr));
  child.stdout && child.stdout.on('data', (d) => collector.stdout(d.toString()));
  child.stderr && child.stderr.on('data', (d) => collector.stderr(d.toString()));
  trackChild(root, child);
  child.on('close', (code) => {
    const res = collector.result();
    if (res.usage) { try { usageLib.recordUsage(root, which, res.usage); } catch (_) {} }
    const text = res.text.trim() || (code === 0 ? '(no output)' : `summarize failed (exit ${code})`);
    const summary = {
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at: new Date().toISOString(),
      kind: 'summary',
      role: which,
      agent: which,
      text,
    };
    // Re-read fresh (not the earlier snapshot): drop exactly the messages that went INTO this
    // summary, keep anything that arrived while the agent was running — condensing the log must
    // never silently lose a message someone sent in the meantime.
    store.updateRuntime(root, (fresh) => {
      fresh.messages = (fresh.messages || []).filter((m) => !summarizedIds.has(m.id));
      fresh.messages.push(summary);
      fresh.chatEpoch = (fresh.chatEpoch || 0) + 1; // a page that showed the old messages starts again from the digest (D98a)
    });
    if (emit) { emit({ type: 'run-end', runId, code }); emit({ type: 'message', message: summary }); emit({ type: 'change' }); }
  });
  return { child };
}

module.exports = { runSummarize, formatLog };
