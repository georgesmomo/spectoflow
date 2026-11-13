'use strict';
/*
 * The machine's side of a team repository (D86): clone it, keep it up to date, and push a task's branch — all with a credential
 * the server handed over for this one call (lib/repo-auth.js), never stored. Zero dependency: `git` is run with an argument
 * array (never a shell), asynchronously (a clone must not freeze the hub), and every line git prints is scrubbed of the
 * credential before it reaches an error message.
 *
 *   cloneRepo   git clone <https url, no credentials in it> <dir>      → the remote URL stays token-free on disk
 *   syncRepo    git fetch origin <branch> · fast-forward the checked-out branch (never a merge, never a reset)
 *   pushTask    the task's branch spectoflow/<id> becomes ONE commit on top of where it started, authored by the app with the
 *               member as co-author, and is pushed — never to any other branch, never forced over commits it did not make
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const worktree = require('./worktree');
const repoAuth = require('./repo-auth');

class RepoError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const TIMEOUT = { clone: 20 * 60000, net: 5 * 60000, local: 60000 };

// → { code, out } with stdout and stderr together. Never rejects for a non-zero exit; callers decide.
function git(args, { cwd, auth, input, timeoutMs = TIMEOUT.local, env } = {}) {
  return new Promise((resolve) => {
    let out = '', done = false, timedOut = false, child;
    const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out: repoAuth.scrub(out, auth), timedOut }); };
    try {
      child = spawn('git', args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(auth ? repoAuth.gitAuthEnv(auth) : {}), ...(env || {}) } });
    } catch (e) { return resolve({ code: null, out: e.message, timedOut: false }); }
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    const take = (d) => { out += d.toString(); if (out.length > 200000) out = out.slice(-100000); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', (e) => { out += e.message; finish(null); });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? '' : input);
  });
}
const lastLines = (s, n = 6) => String(s || '').trim().split('\n').slice(-n).join('\n');
async function must(args, opts, what) {
  const r = await git(args, opts);
  if (r.code === 0) return r.out;
  throw new RepoError(r.timedOut ? 504 : 409, `${what} failed${r.timedOut ? ' (timed out)' : ''}: ${lastLines(r.out) || 'git gave no explanation'}`);
}
const head = async (dir, rev = 'HEAD') => (await must(['rev-parse', '--verify', `${rev}^{commit}`], { cwd: dir }, `reading ${rev}`)).trim();

// Clone `auth.cloneUrl` into `dir` (which must not hold anything yet). → { dir, head, branch }.
async function cloneRepo({ dir, auth }) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new RepoError(409, `${dir} already holds something that is not this repository.`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await must(['clone', '--quiet', '--', auth.cloneUrl, dir], { auth, timeoutMs: TIMEOUT.clone }, 'git clone');
  const branch = (await must(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }, 'reading the branch')).trim();
  return { dir, head: await head(dir), branch };
}

// Fetch the repository's branch and fast-forward the working tree to it when it is on that branch and nothing prevents it.
// → { branch, before, after, updated }.
async function syncRepo({ dir, auth, branch }) {
  const current = (await must(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }, 'reading the branch')).trim();
  const target = branch || auth.defaultBranch || current;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(target) || target.includes('..')) throw new RepoError(400, `Invalid branch name: ${target}`);
  const before = await head(dir);
  await must(['fetch', '--quiet', auth.cloneUrl, `+refs/heads/${target}:refs/remotes/origin/${target}`], { cwd: dir, auth, timeoutMs: TIMEOUT.net }, 'git fetch');
  if (current !== target) return { branch: target, before, after: before, updated: false, note: `the working tree is on ${current}, not ${target}: fetched, not moved` };
  const r = await git(['merge', '--ff-only', '--quiet', `refs/remotes/origin/${target}`], { cwd: dir });
  if (r.code !== 0) throw new RepoError(409, `The working tree could not be fast-forwarded to ${target}: ${lastLines(r.out)}`);
  const after = await head(dir);
  return { branch: target, before, after, updated: after !== before };
}

// The tip of a remote branch, or null.
async function remoteTip(dir, auth, branch) {
  const r = await git(['ls-remote', '--heads', auth.cloneUrl, `refs/heads/${branch}`], { cwd: dir, auth, timeoutMs: TIMEOUT.net });
  if (r.code !== 0) throw new RepoError(409, `Could not read the branches of the remote: ${lastLines(r.out)}`);
  const line = r.out.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === `refs/heads/${branch}`);
  return line ? line[0] : null;
}

// Push the task's branch. `root` = the project's clone; `base` = the commit the task's branch started from; `lastPushed` = the
// sha this machine pushed last time (so a re-push after feedback may replace its own work, and only that).
// → { branch, sha, empty:true } when the task changed nothing, else { branch, sha, files, replaced }.
async function pushTask({ root, taskId, base, message, auth, lastPushed }) {
  if (!repoAuth.TASK_ID_RE.test(String(taskId || ''))) throw new RepoError(400, `Invalid task id: ${taskId}`);
  const branch = worktree.branchOf(taskId);
  const ref = `refs/heads/${branch}`;
  const tip = (await git(['rev-parse', '--verify', '--quiet', ref], { cwd: root })).out.trim();
  if (!tip) throw new RepoError(404, `No isolated work for ${taskId}.`);
  const from = await head(root, base || (await must(['merge-base', 'HEAD', ref], { cwd: root }, 'finding where the task started')).trim());
  const tree = (await must(['rev-parse', `${ref}^{tree}`], { cwd: root }, 'reading the task tree')).trim();
  const baseTree = (await must(['rev-parse', `${from}^{tree}`], { cwd: root }, 'reading the base tree')).trim();
  if (tree === baseTree) return { branch, sha: from, empty: true };

  // One commit, authored by the app, the member as co-author: the message carries the trailer (repoAuth.commitMessage).
  const who = { GIT_AUTHOR_NAME: auth.identity.name, GIT_AUTHOR_EMAIL: auth.identity.email, GIT_COMMITTER_NAME: auth.identity.name, GIT_COMMITTER_EMAIL: auth.identity.email };
  // Unchanged since the last push (the branch tip IS what was pushed): no new commit, so a repeat is a no-op, not a rewrite.
  const reuse = !!lastPushed && tip === lastPushed;
  const sha = reuse ? tip : (await must(['commit-tree', tree, '-p', from, '-F', '-'], { cwd: root, input: message, env: who }, 'writing the commit')).trim();
  if (!reuse) await must(['update-ref', ref, sha, tip], { cwd: root }, 'moving the task branch');

  // Everything from here talks to the remote: whatever goes wrong, the task branch is put back as the agent left it.
  const undo = () => git(['update-ref', ref, tip, sha], { cwd: root });
  try {
    // Never over someone else's work: a branch that already exists remotely is replaced only when its tip is what we pushed.
    const remote = await remoteTip(root, auth, branch);
    let replaced = false;
    const args = ['push', '--quiet', auth.cloneUrl, `${ref}:${ref}`];
    if (remote) {
      if (remote === sha) return { branch, sha, files: await changedFiles(root, from, sha), replaced: false };
      if (!lastPushed || remote !== lastPushed) throw new RepoError(409, `The branch ${branch} already exists in the repository with commits spectoflow did not push. Delete or merge it there, then try again.`);
      args.splice(2, 0, `--force-with-lease=${ref}:${remote}`);
      replaced = true;
    }
    await must(args, { cwd: root, auth, timeoutMs: TIMEOUT.net }, 'git push');
    return { branch, sha, files: await changedFiles(root, from, sha), replaced };
  } catch (e) { await undo(); throw e; }
}
async function changedFiles(root, from, to) {
  const r = await git(['diff', '--numstat', '--no-color', from, to], { cwd: root });
  return r.code === 0 ? r.out.split('\n').filter(Boolean).length : null;
}

module.exports = { RepoError, git, cloneRepo, syncRepo, pushTask, remoteTip };
