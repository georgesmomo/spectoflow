'use strict';
/*
 * The first commit of a fresh project (D91). A folder that was `git init`-ed and has no commit yet cannot host a git worktree
 * ("git rev-parse returned no commit for HEAD"): an agent that tries isolated work there fails, and may then be unable to write
 * anything. `spectoflow init` therefore leaves a repository with ONE commit holding what init itself wrote:
 *
 *   - no repository at all → `git init`, then the commit (a project that spectoflow tracks, isolates and checks against its base commit
 *     is a git project; an init inside another repository — a monorepo sub-folder — never creates a nested one);
 *   - a repository with no commit yet → the commit;
 *   - a repository that already has commits → nothing, ever.
 *
 * Only init's own files are committed: `.spectoflow/`, the entry files and commands it created, a `.gitignore` / `.mcp.json` it created.
 * A user's file that init merely appended to (an existing AGENTS.md or .gitignore) or renamed (CLAUDE.md.tomerge) stays out, and so does
 * everything else in the folder, empty or not. Files the user already staged are left alone: nothing is committed then. No git, no
 * identity, a failing hook: never an error for `init` — a note says what happened and what to do. `--no-commit` opts out of all of it.
 * Zero dependency: `git` through execFileSync, never a shell.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function git(cwd, args, opts = {}) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...opts });
  } catch (e) {
    return null;
  }
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const OWN_MAYBE = ['.gitignore', '.mcp.json', '.cursor/mcp.json']; // files init creates only when they were not there

// Look at the folder BEFORE init writes anything. → { kind, preexisting }
//   kind: 'no-git' (the git program is missing) | 'none' (no repository) | 'nested' (inside another repository's tree) |
//         'unborn' (a repository, no commit) | 'has-commits'
function before(target) {
  const preexisting = OWN_MAYBE.filter((rel) => fs.existsSync(path.join(target, ...rel.split('/'))));
  const entries = (() => { try { return fs.readdirSync(target).filter((n) => n !== '.git'); } catch { return []; } })();
  const base = { preexisting, empty: entries.length === 0 };
  if (git(target, ['--version']) === null) return { kind: 'no-git', ...base };
  const top = git(target, ['rev-parse', '--show-toplevel']);
  if (top === null) return { kind: 'none', ...base };
  if (real(top.trim()) !== real(target)) return { kind: 'nested', ...base };
  return { kind: git(target, ['rev-parse', '--verify', '--quiet', 'HEAD']) === null ? 'unborn' : 'has-commits', ...base };
}

// After init wrote its files: create the repository if there is none and commit what init wrote. `written`: the entry files and commands
// init created (relative, posix). → { state, committed: boolean, initialized: boolean, sha?, files?, notes: [string] }
function commit(target, pre, written) {
  const out = { state: pre.kind, committed: false, initialized: false, notes: [] };
  if (pre.kind === 'has-commits' || pre.kind === 'nested') return out;
  if (pre.kind === 'no-git') { out.notes.push('git is not installed here: no initial commit was made. Install git, then run `git init && git add -A && git commit -m "Initial commit"`: an agent that works in isolation needs a commit.'); return out; }
  if (pre.kind === 'none') {
    if (git(target, ['init', '-q']) === null) { out.notes.push('Could not run `git init` here: no repository was created.'); return out; }
    out.initialized = true;
  } else if ((git(target, ['diff', '--cached', '--name-only']) || '').trim()) {
    out.notes.push('Your repository has no commit yet and some files are already staged: spectoflow left them alone and made no commit. Make your first commit when ready (an agent that works in isolation needs one).');
    return out;
  }
  const own = ['.spectoflow', ...(written || []), ...OWN_MAYBE.filter((rel) => !pre.preexisting.includes(rel))]
    .filter((rel) => fs.existsSync(path.join(target, ...rel.split('/'))));
  if (git(target, ['add', '--', ...own]) === null) { out.notes.push('Could not stage spectoflow\'s files: no initial commit was made.'); return out; }
  if (!(git(target, ['diff', '--cached', '--name-only']) || '').trim()) return out; // nothing to commit (everything ignored)
  const hasIdentity = !!((git(target, ['config', 'user.name']) || '').trim() && (git(target, ['config', 'user.email']) || '').trim());
  const ident = hasIdentity ? [] : ['-c', 'user.name=spectoflow', '-c', 'user.email=spectoflow@localhost'];
  const done = git(target, [...ident, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'chore: install spectoflow']);
  if (done === null) {
    out.notes.push('The initial commit failed (a git hook, perhaps): spectoflow\'s files are staged — commit them yourself (an agent that works in isolation needs a first commit).');
    return out;
  }
  out.committed = true;
  out.sha = (git(target, ['rev-parse', '--short', 'HEAD']) || '').trim();
  out.files = (git(target, ['show', '--name-only', '--pretty=format:', 'HEAD']) || '').split('\n').filter(Boolean).length;
  out.notes.push(`${out.initialized ? 'Created a git repository and made' : 'Made'} the initial commit ${out.sha} (${out.files} file(s): spectoflow's own${pre.empty ? '' : ' — none of yours'}) — an agent working in isolation needs a commit to start from. Opt out: spectoflow init --no-commit.`);
  if (!hasIdentity) out.notes.push('Git has no user.name / user.email here, so the commit is authored as "spectoflow <spectoflow@localhost>". Set yours (git config --global user.name "…" / user.email "…") and, if you like, `git commit --amend --reset-author`.');
  return out;
}

// Lines `init` and `update` keep in the project's .gitignore: machine-local state, and what a Playwright run writes (D100c: an agent's E2E run
// used to leave test-results/ and playwright-report/ in `git status`, where they count as changes for the policy's file limit).
const IGNORED_LINES = ['.spectoflow/runtime.json', '.spectoflow/runs/', '.claude/worktrees/', 'test-results/', 'playwright-report/'];

module.exports = { before, commit, IGNORED_LINES };
