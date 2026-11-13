'use strict';
/*
 * A hub that runs as a dedicated team runner (D86) — the image in runner/: a machine whose only job is to host projects for the
 * team server. Two things distinguish it from a member's own hub, both switched on by SPECTOFLOW_RUNNER=1:
 *
 *   - it accepts a `provision` frame from the server it is logged in to: "clone this repository, make it a project, publish it".
 *     A member's own machine refuses (a server must never be able to put a clone on someone's laptop);
 *   - the projects it hosts have `config.json → remoteRuns: true`. That is the owner's opt-in of D77/d09 (a remote caller may
 *     start agents here), given once by whoever deploys the runner — the runner is a machine meant to be driven from the
 *     online dashboard, so the opt-in is part of deploying it. The flag is kept out of git (skip-worktree, or an exclude
 *     entry), so it can never travel to a teammate's clone through a commit.
 *
 * The credential that opens the repository comes in the frame, is used for the clone, and is forgotten (lib/repo-auth.js).
 */
const fs = require('fs');
const path = require('path');
const globalConfig = require('./global-config');
const workspace = require('./workspace');
const repoAuth = require('./repo-auth');
const teamRepo = require('./team-repo');

class RunnerError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const isRunner = () => process.env.SPECTOFLOW_RUNNER === '1';
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const reposDir = () => process.env.SPECTOFLOW_RUNNER_REPOS || path.join(globalConfig.homeDir(), 'repos');

// The folder for `owner/name` of a provider: every segment is checked, so nothing from the wire can climb out.
function repoDir(provider, fullName) {
  const parts = String(fullName || '').split('/');
  if (parts.length < 2 || parts.length > 8 || !parts.every((p) => SEGMENT_RE.test(p) && p !== '..')) throw new RunnerError(400, 'The repository name is not valid.');
  return path.join(reposDir(), provider, ...parts);
}

// Keep the runner's own config.json change out of git: skip-worktree when the file is tracked, an exclude entry when not.
async function keepConfigOutOfGit(dir) {
  const rel = '.spectoflow/config.json';
  const tracked = await teamRepo.git(['ls-files', '--error-unmatch', rel], { cwd: dir });
  if (tracked.code === 0) { await teamRepo.git(['update-index', '--skip-worktree', rel], { cwd: dir }); return; }
  const exclude = path.join(dir, '.git', 'info', 'exclude');
  let text = ''; try { text = fs.readFileSync(exclude, 'utf8'); } catch { /* none yet */ }
  if (!text.split('\n').includes(rel)) { fs.mkdirSync(path.dirname(exclude), { recursive: true }); fs.writeFileSync(exclude, text + (text && !text.endsWith('\n') ? '\n' : '') + rel + '\n'); }
}

// args: { repo: { provider, fullName }, auth (the wire credential) }. deps: { templatesDir, version }.
// → { localId, name, path, branch, head, initialized, cloned }.
async function provision(args, deps = {}) {
  if (!isRunner()) throw new RunnerError(403, 'This machine is not a team runner: it does not accept projects from the server. (A runner is started with SPECTOFLOW_RUNNER=1.)');
  const a = args && typeof args === 'object' ? args : {};
  const auth = repoAuth.normalizeRepoAuth(a.auth);
  if (!auth) throw new RunnerError(400, 'The repository credential sent with this request is not valid.');
  const provider = a.repo && a.repo.provider;
  if (provider !== auth.provider) throw new RunnerError(400, 'The repository and its credential are for different providers.');
  const dir = repoDir(provider, a.repo.fullName);

  let cloned = false, info;
  if (fs.existsSync(path.join(dir, '.git'))) {
    // Provisioned before (the workspace volume survived): bring it up to date instead of cloning again.
    try { info = await teamRepo.syncRepo({ dir, auth }); } catch { info = null; }
  } else {
    info = await teamRepo.cloneRepo({ dir, auth });
    cloned = true;
  }

  let initialized = false;
  if (!fs.existsSync(path.join(dir, '.spectoflow'))) {
    const { runInit } = require('./init');
    runInit({ target: dir, templatesDir: deps.templatesDir, version: deps.version });
    initialized = true;
  }
  // The owner's opt-in (remoteRuns), given by deploying this machine as a runner.
  const cfgFile = path.join(dir, '.spectoflow', 'config.json');
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) || {}; } catch { /* a new one */ }
  if (cfg.remoteRuns !== true) { cfg.remoteRuns = true; fs.mkdirSync(path.dirname(cfgFile), { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n'); }
  await keepConfigOutOfGit(dir);

  workspace.migrateLegacyHome(); if (!workspace.exists()) workspace.init({});
  const entry = workspace.registerProject(dir);
  workspace.setPublished(entry.id, true);
  const headSha = info && info.after ? info.after : info && info.head ? info.head : null;
  return { localId: entry.id, name: entry.name, path: dir, branch: info && info.branch ? info.branch : null, head: headSha, initialized, cloned };
}

module.exports = { RunnerError, isRunner, provision, repoDir, reposDir };
