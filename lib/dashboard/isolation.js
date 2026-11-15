'use strict';
/*
 * The delivery loop (D79, docs/delivery-loop-design.md): a task worked on in isolation. One path, riding on the
 * task's existing status:
 *
 *   start     → git worktree + branch spectoflow/<id>, the agent runs there         task: in progress
 *   run ends  → what it left uncommitted is committed on the branch                 task: to validate
 *   diff      → files and patch, for review in the task drawer
 *   feedback  → the comment is added to the task, the agent runs again, same worktree
 *   merge     → merged into the working tree's branch, worktree and branch removed  task: done
 *   pr        → branch pushed, pull request opened with gh, worktree removed         (link added to the task)
 *   discard   → worktree and branch removed — the rollback                          task: to do
 *
 * State lives in runtime.json → worktrees[<id>] = { branch, base, status, runId, startedAt, endedAt,
 * uncommitted, prUrl }; git itself stays the source of truth (boot drops an entry whose branch is gone).
 */
const store = require('../store');
const tasksLib = require('../tasks');
const worktree = require('../worktree');
const teamRepo = require('../team-repo');
const repoAuth = require('../repo-auth');
const policyLib = require('../policy');
const runGuard = require('../run-guard');
const expr = require('../flow/expr');
const { startRun, stopRuns, isRunning } = require('./runner');

const group = (id) => `task:${id}`;
const OUTPUT_TAIL = 4000;
// What the agent said last (its plain output, sentinel lines left out) — shown in the drawer, so a run that
// changed nothing still says why (a question, a refusal, an error).
function tailOutput(child) {
  let text = '';
  const keep = (d) => { text = (text + d.toString()).slice(-OUTPUT_TAIL * 2); };
  if (child.stdout) child.stdout.on('data', keep);
  return () => text.split('\n').filter((l) => !/^::spectoflow\s/.test(l.trim())).join('\n').trim().slice(-OUTPUT_TAIL);
}
const fail = (status, message) => { throw new worktree.GitError(status, message); };

function findTask(root, id) {
  for (const pl of store.readPlans(root)) for (const ph of pl.phases) {
    const task = ph.tasks.find((t) => t.id === id);
    if (task) return { task, file: pl.file };
  }
  return fail(404, `Task ${id} not found.`);
}
function readState(root) { return store.readRuntime(root).worktrees || {}; }
function setState(root, id, patch) {
  return store.updateRuntime(root, (rt) => {
    rt.worktrees = rt.worktrees || {};
    if (patch === null) delete rt.worktrees[id];
    else rt.worktrees[id] = { ...(rt.worktrees[id] || {}), ...patch };
    return rt.worktrees[id] || null;
  });
}
const setStatus = (root, file, id, status, note) => { try { store.setTaskStatus(root, file, id, status, { by: 'spectoflow', note }); } catch (_) {} };

function promptFor(id, task, file, branch, feedback) {
  const lines = [
    `Work on task ${id}: ${task.title} (from plans/${file}).`,
    `You are in an isolated git worktree of this project, on branch ${branch}. The user reviews the diff before anything reaches their own working tree.`,
    "Don't edit this task's line or its status in plans/ — the dashboard tracks it. Don't push, don't switch or create branches.",
    'The user started this work from the dashboard: that is their go-ahead to do this task now. If it needs a workflow step that is disabled, enable it in .spectoflow/workflow.md and say so — the change shows in the diff they review.',
  ];
  const notes = (task.comments || []).filter((c) => !/^PR: /.test(c));
  if (notes.length) lines.push(`Notes on the task:\n${notes.map((c) => `- ${c}`).join('\n')}`);
  if (feedback) lines.push(`Review feedback on your previous change — address it:\n${feedback}`);
  lines.push('When done, summarize what you changed.');
  return lines.join('\n\n');
}

// Start (or restart, with feedback) the agent on a task in its worktree.
function start(root, { id, feedback }, emit, { remote, actor, account, budget } = {}) {
  const { task, file } = findTask(root, id);
  if (isRunning(root, group(id))) fail(409, `An agent is already working on ${id}.`);
  // At most config.maxParallelTasks tasks in progress at once (D95b): the same limit as `spectoflow task start`.
  const over = tasksLib.limitProblem(root, [id]);
  if (over) fail(409, over.message.replace(/finish one first — spectoflow task finish .*$/, 'finish or validate one first'));
  const made = worktree.create(root, id);
  const prev = readState(root)[id] || null;
  const was = prev || {};
  // Marked running before the agent starts: startRun's own events must never show the previous run's result.
  setState(root, id, {
    branch: made.branch, base: was.base || made.base, status: 'running', runId: null,
    startedAt: new Date().toISOString(), endedAt: null, error: null, output: null, prUrl: was.prUrl || null,
    uncommitted: made.created ? worktree.uncommitted(root, [store.resolvePlansDir(root, store.readConfig(root))]).length : (was.uncommitted || 0),
  });
  const run = startRun(root, {
    prompt: promptFor(id, task, file, made.branch, feedback),
    display: `⎇ ${id} — ${feedback ? 'feedback: ' + feedback : task.title}`,
    task: id, cwd: made.cwd, learn: !remote, remote: !!remote, actor, account, budget,
  }, emit);
  if (run.error) {
    setState(root, id, prev);
    if (made.created) { try { worktree.discard(root, id); } catch (_) {} }
    fail(run.budgetExceeded || run.sandboxUnavailable || run.policyProblems ? 409 : 400, run.error);
  }
  setState(root, id, { runId: run.runId });
  setStatus(root, file, id, 'in_progress', 'work started in an isolated copy');
  const output = run.child ? tailOutput(run.child) : () => '';
  const finish = (code, signal) => {
    let error = null;
    try { worktree.commitAll(made.path, `${id}: ${task.title}`); } catch (e) { error = e.message; }
    // The runner already looked at what the run wrote (policy) and at what it cost (budget): both are kept on its record.
    const rec = ((store.readRuntime(root).agents || []).find((r) => r.id === run.runId)) || {};
    if (!error && rec.policy && rec.policy.length) error = policyLib.summarize(rec.policy);
    if (!error && rec.stopReason === 'budget-exceeded') error = `budget-exceeded: ${(rec.budget && rec.budget.message) || 'a budget was reached'}`;
    const status = signal ? 'stopped' : code === 0 && !error ? 'ready' : 'failed';
    setState(root, id, { status, endedAt: new Date().toISOString(), error, output: output() || null });
    setStatus(root, file, id, 'to_validate', 'the isolated work is finished: review its changes');
    emit({ type: 'change' });
  };
  if (run.child) run.child.on('close', finish); else finish(1, null);
  emit({ type: 'change' });
  return { runId: run.runId, branch: made.branch, uncommitted: readState(root)[id].uncommitted };
}

// Policy (D87): what the branch changes against what the policy forbids, whoever made the change — checked on the real diff, so a
// run's own check (lib/run-guard.js) can never be the only line of defence. → { violations, unchecked }; `base`: where the branch started.
function policyCheck(root, id) {
  const pol = policyLib.load(root);
  const problem = policyLib.problemsText(pol);
  if (problem) return { violations: [{ code: 'policy-unreadable', message: problem.split('\n')[0] }], unchecked: [] };
  const cfg = store.readConfig(root);
  const facts = expr.normalizeFacts({ mode: cfg.mode, rigor: cfg.rigor }).facts;
  const state = readState(root)[id] || {};
  const r = runGuard.branchViolations({ repoRoot: root, branch: worktree.branchOf(id), base: worktree.baseOf(root, id, state.base), rules: pol.rules, facts });
  return { violations: r.violations, unchecked: r.unchecked, changed: r.changed };
}
// A change that breaks the policy never leaves the worktree: not merged, not pushed, no pull request.
function requirePolicy(root, id) {
  const { violations } = policyCheck(root, id);
  if (violations.length) fail(409, `${policyLib.summarize(violations)}. Discard the work, or make that change yourself outside the agent's branch; the policy is .spectoflow/policy.md.`);
}

function requireIdle(root, id) {
  if (isRunning(root, group(id))) fail(409, `An agent is still working on ${id}: stop it first.`);
}
// Anything left uncommitted in the worktree (a stopped run, a crash, a hand edit) is part of the change.
function commitLeftovers(root, id, title) {
  const wt = worktree.list(root)[id];
  if (wt) worktree.commitAll(wt, `${id}: ${title}`);
}

function diff(root, { id }, { remote } = {}) {
  const { task } = findTask(root, id);
  const state = readState(root)[id] || {};
  if (!isRunning(root, group(id))) commitLeftovers(root, id, task.title);
  const d = worktree.diff(root, id, state.base);
  const pc = policyCheck(root, id);
  return { ...d, running: isRunning(root, group(id)), pr: remote ? { ok: false, reason: 'local dashboard only' } : prReadyCached(root), policy: { violations: pc.violations.slice(0, 20), message: pc.violations.length ? policyLib.summarize(pc.violations) : null } };
}

function merge(root, { id }) {
  const { task, file } = findTask(root, id);
  requireIdle(root, id);
  commitLeftovers(root, id, task.title);
  requirePolicy(root, id);
  const r = worktree.merge(root, id, `Merge ${worktree.branchOf(id)}: ${id} ${task.title}`);
  setState(root, id, null);
  setStatus(root, file, id, 'done', 'the isolated work was merged');
  return r;
}

function openPr(root, { id }) {
  const { task, file } = findTask(root, id);
  requireIdle(root, id);
  commitLeftovers(root, id, task.title);
  requirePolicy(root, id);
  const r = worktree.openPr(root, id, { title: `${id}: ${task.title}`, body: `Task ${id} from \`plans/${file}\`, worked on with spectoflow.` });
  setState(root, id, { status: 'pr', prUrl: r.url });
  try { store.addTaskComment(root, file, id, `PR: ${r.url}`); } catch (_) {}
  return r;
}

// The team server's way to a pull request (D86): the branch becomes one commit authored by the app, the member who asked as
// co-author, and is pushed with the credential the server just minted (never over commits it did not make). The server then
// opens the pull request with the provider's API and tells us the URL (recordPr). → { branch, sha, empty?, files?, title, body }.
async function pushForReview(root, { id, title, body }, auth) {
  const { task, file } = findTask(root, id);
  requireIdle(root, id);
  commitLeftovers(root, id, task.title);
  requirePolicy(root, id);
  const state = readState(root)[id] || {};
  const headline = repoAuth.oneLine(title, 200) || `${id}: ${task.title}`;
  const text = typeof body === 'string' && body.trim() ? body : `Task ${id} from \`plans/${file}\`, worked on with spectoflow.`;
  const message = repoAuth.commitMessage({ title: headline, body: text, coAuthor: auth.coAuthor });
  const r = await teamRepo.pushTask({ root, taskId: id, base: state.base, message, auth, lastPushed: state.pushedSha });
  if (!r.empty) setState(root, id, { pushedSha: r.sha, pushedAt: new Date().toISOString() });
  return { ...r, title: headline, body: text };
}
// The pull request the server opened: kept on the task like a local one (state, a "PR: …" comment); the worktree goes, the
// branch stays (feedback can bring it back).
function recordPr(root, { id, url }) {
  const { file } = findTask(root, id);
  worktree.removeWorktree(root, id);
  setState(root, id, { status: 'pr', prUrl: url });
  try { store.addTaskComment(root, file, id, `PR: ${url}`); } catch (_) { /* the state still has it */ }
  return { ok: true, url };
}

function discard(root, { id }) {
  const { file } = findTask(root, id);
  requireIdle(root, id);
  const r = worktree.discard(root, id);
  setState(root, id, null);
  setStatus(root, file, id, 'todo', 'the isolated work was discarded');
  return r;
}

const stop = (root, { id }) => ({ stopped: stopRuns(root, group(id)) });

// After a restart nothing runs: a 'running' entry was interrupted; an entry whose branch is gone is dropped.
function reconcileOnBoot(root) {
  const state = readState(root);
  const ids = Object.keys(state);
  if (!ids.length) return;
  const rt = store.readRuntime(root);
  for (const id of ids) {
    const exists = worktree.isRepo(root) && worktree.list(root)[id] !== undefined;
    const branchKept = exists || state[id].status === 'pr';
    if (!branchKept) { delete rt.worktrees[id]; continue; }
    if (state[id].status === 'running') rt.worktrees[id] = { ...state[id], status: 'stopped', endedAt: new Date().toISOString() };
  }
  store.writeRuntime(root, rt);
}

// `gh auth status` is slow-ish: remember the answer for a minute per project.
const prCache = new Map();
function prReadyCached(root) {
  const hit = prCache.get(root);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const value = worktree.prReady(root);
  prCache.set(root, { at: Date.now(), value });
  return value;
}

module.exports = { start, diff, merge, openPr, pushForReview, recordPr, discard, stop, reconcileOnBoot, promptFor };
