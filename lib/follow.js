'use strict';
/*
 * Following the agent into its own git worktree (D94). Claude Code in "auto mode" makes ITS OWN worktree (`.claude/worktrees/<name>`, branch
 * `worktree-<name>`) and does all the work there — spec, plan, code, the run in `.spectoflow/runs/`. The dashboard reads the folder the user
 * registered (their checkout), so it showed nothing at all while the app was being built: a non-technical person would panic.
 *
 * So the dashboard looks at the project's git worktrees (`git worktree list --porcelain`, never a shell) and, when one of them holds
 * spectoflow work that the user's checkout does not have yet, shows THAT folder's plans, specs, runs and memory, with a banner saying so and a
 * button that brings the work back (a merge, aborted on any conflict, refused while the checkout has unsaved changes). The rule:
 *
 *   a worktree is followed when
 *     - it holds a spectoflow project (the same sub-folder of the repository as the registered one),
 *     - the checkout's own work is older than its work (its newest run / plan / spec) — the user working in their checkout wins,
 *     - and it is not merged yet: commits the checkout lacks, uncommitted changes, or a run still going (a finished and merged
 *       worktree that lingers is NOT followed: its work is in the checkout already);
 *   several → the one with the most recent activity. The worktrees spectoflow makes for a task (branch `spectoflow/<id>`, D79) are
 *   that feature's business and never followed here.
 *
 * `viewRoot(root)` is the folder to READ the project's plans / specs / flow run / memory from (and to write a task's status to, so a click on
 * "validate" lands where the task is). Everything else — config, preferences, runtime.json, running a chat — stays in the checkout.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isDeepStrictEqual } = require('util');
const worktree = require('./worktree');
const store = require('./store');
const runs = require('./flow/runs');

const CACHE_MS = 1500;
const LIVE_MS = 2 * 60 * 60 * 1000;   // an unfinished run untouched for this long is a dead agent, not work in progress
const FRESH_MS = 10 * 60 * 1000;      // "the agent is working there right now"
const UNFINISHED = new Set(['running', 'awaiting_approval', 'awaiting_answer', 'paused', 'interrupted']);
const cache = new Map();
// What an agent's tooling leaves in a worktree without it being work: its own settings, the (linked) runs folder, the volatile state.
const NOT_WORK = /^"?\.(claude\/|spectoflow\/runs\/?$|spectoflow\/runtime\.json$)/;
const NOT_WORK_PATHSPEC = [':(exclude).claude', ':(exclude).spectoflow/runs', ':(exclude).spectoflow/runtime.json'];

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

// The plan and spec folders' files → { 'plans/x.md': sha1 }, and the newest modification time among them.
function docs(cwd) {
  const cfg = store.readConfig(cwd);
  const out = {};
  let newest = 0;
  for (const d of [store.resolvePlansDir(cwd, cfg), store.resolveSpecsDir(cwd, cfg)]) {
    let names = [];
    try { names = fs.readdirSync(path.join(cwd, d)).filter((n) => n.endsWith('.md')); } catch { continue; }
    for (const n of names) {
      const fp = path.join(cwd, d, n);
      try { out[`${d}/${n}`] = crypto.createHash('sha1').update(fs.readFileSync(fp)).digest('hex'); newest = Math.max(newest, mtime(fp)); } catch { /* vanished */ }
    }
  }
  return { files: out, newest };
}
function runInfo(cwd) {
  try {
    const r = runs.latest(cwd);
    return r ? { id: r.id, status: r.status, driver: r.driver, updatedAt: Date.parse(r.updatedAt) || 0, task: r.task || null, request: r.request || null } : null;
  } catch { return null; }
}
const activityOf = (d, run) => Math.max(d.newest, run ? run.updatedAt : 0);

// → the checkout's own facts, and every other worktree that holds spectoflow work: { here, list: [candidate] }
function scan(root, now) {
  const info = worktree.repoInfo(root);
  if (!info) return { here: null, list: [] };
  const topReal = real(info.top);
  const hereDocs = docs(root), hereRun = runInfo(root);
  const here = { docs: hereDocs, run: hereRun, activity: activityOf(hereDocs, hereRun) };
  const list = [];
  for (const wt of worktree.listAll(root)) {
    if (wt.bare || real(wt.path) === topReal) continue;
    if (wt.branch && wt.branch.startsWith(worktree.BRANCH_PREFIX)) continue;   // a task's own worktree (D79)
    const cwd = info.rel ? path.join(wt.path, info.rel) : wt.path;
    if (!fs.existsSync(path.join(cwd, '.spectoflow', 'config.json'))) continue;
    const d = docs(cwd), run = runInfo(cwd);
    const ahead = Number((worktree.gitOk(root, ['rev-list', '--count', `HEAD..${wt.head}`]) || '0').trim()) || 0;
    const dirty = (worktree.gitOk(wt.path, ['status', '--porcelain', '--untracked-files=normal']) || '').split('\n').some((l) => l && !NOT_WORK.test(l.slice(3)));
    const diverges = Object.keys({ ...d.files, ...hereDocs.files }).some((k) => d.files[k] !== hereDocs.files[k]);
    const activity = activityOf(d, run);
    const liveRun = !!(run && UNFINISHED.has(run.status) && now - run.updatedAt < LIVE_MS);
    const newerRun = !!(run && (!hereRun || run.updatedAt > hereRun.updatedAt));
    // Claude Code links the gitignored `.spectoflow/runs` of its worktree to the checkout's: the runs are then the same on both sides, and say
    // nothing about where the work is — the plans and specs decide.
    const sameRuns = real(path.join(cwd, '.spectoflow', 'runs')) === real(path.join(root, '.spectoflow', 'runs'));
    const newer = sameRuns ? (diverges && d.newest > hereDocs.newest) : (activity > here.activity && (diverges || newerRun));
    const followed = newer && (ahead > 0 || dirty || liveRun);
    list.push({ path: wt.path, cwd, branch: wt.branch, head: wt.head, locked: wt.locked, ahead, dirty, diverges, run, activity, liveRun, working: !!(liveRun && run.status === 'running' && now - run.updatedAt < FRESH_MS), followed });
  }
  return { here, list };
}

// → { active: candidate | null, candidates: [candidate] }; cached for a moment (every dashboard request asks).
function resolve(root, { fresh = false, now = Date.now() } = {}) {
  const key = path.resolve(root);
  const hit = cache.get(key);
  if (!fresh && hit && now - hit.at < CACHE_MS) return hit.value;
  let value = { active: null, candidates: [] };
  try {
    const s = scan(root, now);
    const followed = s.list.filter((c) => c.followed).sort((a, b) => b.activity - a.activity);
    value = { active: followed[0] || null, candidates: s.list };
  } catch { /* never let following break the dashboard */ }
  cache.set(key, { at: now, value });
  return value;
}
const forget = (root) => cache.delete(path.resolve(root));
const viewRoot = (root) => { const a = resolve(root).active; return a ? a.cwd : root; };

// What the dashboard shows: the banner's facts.
function describe(root) {
  const a = resolve(root).active;
  if (!a) return null;
  return {
    branch: a.branch, path: a.path, ahead: a.ahead, dirty: a.dirty, working: a.working, live: a.liveRun,
    run: a.run ? { id: a.run.id, status: a.run.status, updatedAt: a.run.updatedAt ? new Date(a.run.updatedAt).toISOString() : null } : null,
    activityAt: a.activity ? new Date(a.activity).toISOString() : null,
  };
}

// The checkout's own branch and whether it has unsaved changes the merge must not meet. The folders spectoflow, the agent and the dashboard
// write by themselves are not "the user's changes".
function checkoutProblem(root) {
  const info = worktree.repoInfo(root);
  const top = info.top;
  const branch = (worktree.gitOk(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || '').trim();
  if (!branch) return { code: 'detached', message: 'Your project is not on a branch right now, so there is nowhere to bring the work. Switch to your main branch first.' };
  // Tracked files that were edited: those are what a merge could clash with or what the user has not saved. Untracked files do not block it (git itself
  // refuses a merge that would overwrite one, and then nothing changes). The dashboard writes preferences into config.json by itself: not the user's.
  const dirty = (worktree.gitOk(top, ['status', '--porcelain', '--untracked-files=no']) || '').split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''))
    .filter((p) => !NOT_WORK.test(p) && !/(^|\/)\.spectoflow\/(config\.json|dashboards\/)/.test(p));
  if (dirty.length) return { code: 'dirty', message: `Your project has changes that are not saved yet (${dirty.slice(0, 4).join(', ')}${dirty.length > 4 ? ', …' : ''}). Save them (commit) or undo them first, then bring the work in.`, files: dirty };
  return { code: null, branch };
}

// A run's folder, copied into the checkout: the runs are gitignored, so a merge never carries them, and the dashboard of the checkout
// should still show how the run went.
function copyRuns(from, to, keep = 5) {
  const copied = [];
  try {
    const src = path.join(from, '.spectoflow', 'runs');
    for (const id of fs.readdirSync(src).filter(runs.validId).sort().reverse().slice(0, keep)) {
      const dest = path.join(to, '.spectoflow', 'runs', id);
      if (fs.existsSync(dest)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(path.join(src, id), dest, { recursive: true });
      copied.push(id);
    }
    if (copied.length) runs.ensureIgnored(to);
  } catch { /* best effort: the work itself is merged already */ }
  return copied;
}

// What the agent left uncommitted in its worktree is part of the work (the tooling's own files and the runs folder are not).
function commitLeftovers(wtPath, message) {
  worktree.gitOk(wtPath, ['add', '-A', '--', '.', ...NOT_WORK_PATHSPEC]);
  if (worktree.gitOk(wtPath, ['diff', '--cached', '--quiet']) !== null) return false;
  const ident = worktree.gitOk(wtPath, ['config', 'user.email']) ? [] : ['-c', 'user.name=spectoflow', '-c', 'user.email=spectoflow@localhost'];
  worktree.gitOk(wtPath, [...ident, 'commit', '--no-verify', '-q', '-m', message]);
  return true;
}

// The merge, with the person's own settings kept (D96c). The dashboard writes `.spectoflow/config.json` in the checkout (mode, language, tabs…) and
// leaves it uncommitted, and `checkoutProblem` rightly does not count that as the person's unsaved work — but when the agent's branch changed the
// same file, git refuses the merge ("would be overwritten"). So: note which top-level keys the checkout changed against HEAD, put the file back to
// HEAD, merge, then lay those keys over the merged file (the checkout wins for the keys it changed: they are the latest settings the person chose)
// and leave it uncommitted as it was. Any failure puts the person's file back byte for byte.
const UNREADABLE_SETTINGS = 'Your settings file .spectoflow/config.json has changes that are not saved and could not be read; save (commit) or undo them, then bring the work in.';
function mergeKeepingSettings(top, rel, branch, message) {
  const cfgRel = [...String(rel || '').split(/[\\/]/).filter(Boolean), '.spectoflow', 'config.json'].join('/');
  const abs = path.join(top, cfgRel);
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const modified = (worktree.gitOk(top, ['status', '--porcelain', '--untracked-files=no', '--', cfgRel]) || '').trim() !== '';
  const touched = String(worktree.gitOk(top, ['diff', '--name-only', `HEAD...${branch}`]) || '').split('\n').includes(cfgRel);
  if (!modified || !touched) return worktree.mergeBranch(top, branch, message);   // nothing to reconcile: the merge itself is the same as ever
  let original, mine, base;
  try {
    original = fs.readFileSync(abs);
    mine = JSON.parse(original.toString('utf8'));
    base = JSON.parse(worktree.gitOk(top, ['show', `HEAD:${cfgRel}`]));
    if (!plain(mine) || !plain(base)) throw new Error('not an object');
  } catch {
    try { return worktree.mergeBranch(top, branch, message); } catch (e) {
      if (e instanceof worktree.GitError && (e.files || []).includes(cfgRel)) throw new worktree.GitError(409, UNREADABLE_SETTINGS, { detail: e.detail, files: e.files });
      throw e;
    }
  }
  const changed = [...new Set([...Object.keys(mine), ...Object.keys(base)])].filter((k) => !(k in mine) !== !(k in base) || !isDeepStrictEqual(mine[k], base[k]));
  try {
    if (worktree.gitOk(top, ['checkout', 'HEAD', '--', cfgRel]) === null) throw new worktree.GitError(409, 'Your settings file could not be set aside for the merge, nothing was changed.');
    const r = worktree.mergeBranch(top, branch, message);
    try {
      const merged = JSON.parse(fs.readFileSync(abs, 'utf8'));
      if (plain(merged) && changed.length) {
        for (const k of changed) { if (k in mine) merged[k] = mine[k]; else delete merged[k]; }
        fs.writeFileSync(abs, JSON.stringify(merged, null, 2) + '\n');
      }
    } catch { /* the merged file is not an object: leave git's result as it is, the merge is done */ }
    return r;
  } catch (e) {
    fs.writeFileSync(abs, original);
    throw e;
  }
}

// Merge the followed worktree's branch into the checkout's branch → { branch, into, copiedRuns }. Throws GitError(status, message).
// `branch`, when given, must be the one the person saw on the banner (it may have changed since).
function bringBack(root, { branch } = {}) {
  const GitError = worktree.GitError;
  const a = resolve(root, { fresh: true }).active;
  if (!a) throw new GitError(404, 'There is no work to bring in right now.');
  if (branch && a.branch !== branch) throw new GitError(409, 'The copy the agent works in has changed since this page was loaded. Reload it and try again.');
  if (!a.branch) throw new GitError(409, 'The copy the agent works in is not on a branch, so it cannot be merged from here. Ask the agent to make a branch for it.');
  if (a.working) throw new GitError(409, 'The agent is still working in that copy right now. Wait until it stops (or stop it), then bring the work in.');
  const problem = checkoutProblem(root);
  if (problem.code) throw new GitError(409, problem.message);
  commitLeftovers(a.path, 'Work in progress, saved by spectoflow before it was brought into the project');
  const r = mergeKeepingSettings(worktree.repoInfo(root).top, worktree.repoInfo(root).rel, a.branch, `Merge ${a.branch}: work done in an isolated copy, brought in with spectoflow`);
  const copiedRuns = copyRuns(a.cwd, root);
  forget(root);
  return { branch: r.branch, into: problem.branch, copiedRuns };
}

// The agent itself brings its worktree's branch into the checkout (`spectoflow bring`, run from the worktree): it knows it is done, so no
// "still working" check; what it left uncommitted is saved first, like the dashboard's button does.
function bringFromWorktree(cwd, linked) {
  const GitError = worktree.GitError;
  const problem = checkoutProblem(linked.main);
  if (problem.code) throw new GitError(409, problem.message);
  const top = worktree.repoInfo(cwd).top;
  commitLeftovers(top, 'Work in progress, saved by spectoflow before it was brought into the project');
  const r = mergeKeepingSettings(linked.main, worktree.repoInfo(cwd).rel, linked.branch, `Merge ${linked.branch}: work done in an isolated copy, brought in with spectoflow`);
  const copiedRuns = copyRuns(cwd, linked.main);
  forget(linked.main);
  return { branch: r.branch, into: problem.branch, copiedRuns };
}

// Is `dir` a linked git worktree that is not one of spectoflow's own task worktrees? → { branch, main (the checkout's folder), mainBranch } | null.
// `spectoflow next` says it to the agent: its work must come back to the user's project.
function linkedInfo(dir) {
  try {
    if (worktree.isIsolated(dir)) return null;
    const [gitDir, common] = String(worktree.gitOk(dir, ['rev-parse', '--git-dir', '--git-common-dir']) || '').trim().split('\n');
    if (!gitDir || !common || real(path.resolve(dir, gitDir)) === real(path.resolve(dir, common))) return null;
    const all = worktree.listAll(dir);
    const main = all.find((w) => w.main);
    const here = worktree.repoInfo(dir);
    const mine = all.find((w) => here && real(w.path) === real(here.top));
    return { branch: mine ? mine.branch : null, main: main ? main.path : null, mainBranch: main ? main.branch : null };
  } catch { return null; }
}

module.exports = { resolve, viewRoot, describe, bringBack, bringFromWorktree, linkedInfo, checkoutProblem, forget, scan, LIVE_MS, FRESH_MS };
