'use strict';
/*
 * Watches what ONE agent run writes, against the policy's `forbid` and `limit` rules (D87, lib/policy.js). Agent-agnostic by
 * construction: it looks at the folder the agent ran in, before and after, not at what any agent says it did.
 *
 *   const guard = runGuard.begin({ cwd, rules, facts });     // before the agent starts
 *   const { changed, violations, unchecked } = guard.finish(); // after it ended
 *
 * Two looks, because each sees what the other cannot:
 *   forbidden paths  a walk of the folder (the git top when there is one) that fingerprints only the files a forbid pattern
 *                    matches — content hash up to 1 MB, else size + mtime. It sees ignored files too (`.env` is almost always
 *                    in .gitignore, so `git status` would never show it), and a file the agent deleted or rewrote with
 *                    identical text. `.git` and `node_modules` are not walked.
 *   files changed    `git status` + commits made during the run, against the same look before: what would show in a diff.
 *                    Only taken when a `limit` rule applies. Files that were already modified before the run are not
 *                    blamed on it unless their content changed.
 * Never throws: whatever cannot be checked comes back in `unchecked` (said once, never pretended).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const policy = require('./policy');

// The keys of .spectoflow/config.json that govern what agents may do (budgets, sandbox, who may start runs, the commands that run):
// an agent must not change them — that would be raising its own limits. (`mode` is left out: the dashboard changes it often, and
// a person toggling it during a run must not be blamed on the agent; `environments` too: `spectoflow env add` is how an agent
// is told to add one.)
const GOVERNANCE_KEYS = ['budgets', 'sandbox', 'sandboxNetwork', 'sandboxAllowDomains', 'sandboxDocker', 'remoteRuns', 'runners', 'dynamicSteps', 'maxAddedSteps', 'leanRuns', 'models'];
const govOf = (cfg) => (cfg && typeof cfg === 'object' ? Object.fromEntries(GOVERNANCE_KEYS.map((k) => [k, cfg[k] === undefined ? null : cfg[k]])) : null);
function govLook(dir) {
  try { return govOf(JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'config.json'), 'utf8'))); } catch { return null; }
}
// → [{ code, path, rule, message }] when two looks at config.json differ on a governance key.
function govViolations(before, after) {
  if (!before || !after) return [];
  const keys = GOVERNANCE_KEYS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return keys.length ? [{ code: 'governance-config', path: '.spectoflow/config.json', rule: 'builtin-governance', message: `.spectoflow/config.json: ${keys.join(', ')} changed — budgets, sandbox settings, who may start runs and the runner commands are changed by people, not by agents` }] : [];
}

const SKIP_DIRS = new Set(['.git', 'node_modules']);
const MAX_ENTRIES = 60000;
const MAX_HASH_BYTES = 1024 * 1024;
const MAX_DIRTY = 5000;

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch { return null; }
}
const gitTop = (cwd) => { const t = git(cwd, ['rev-parse', '--show-toplevel']); return t ? t.trim() : null; };

function signature(file) {
  try {
    const st = fs.lstatSync(file);
    if (st.isFile() && st.size <= MAX_HASH_BYTES) return 'h:' + crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
    return `s:${st.size}:${Math.round(st.mtimeMs)}`;
  } catch { return 'gone'; }
}

// Fingerprints of the files under `dir` that `match(relPath)` accepts → Map | null when the tree is too big to walk.
function walkMatching(dir, match) {
  const out = new Map();
  let seen = 0;
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries;
    try { entries = fs.readdirSync(rel ? path.join(dir, rel) : dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return null;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) stack.push(r); continue; }
      if (match(r)) out.set(r, signature(path.join(dir, r)));
    }
  }
  return out;
}

// git status of `cwd`'s subtree → { head, dirty: Map(path relative to the repo top → fingerprint) } | null (not a repository).
function gitLook(top, cwd) {
  if (!top) return null;
  const head = (git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim() || null;
  const raw = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
  if (raw === null) return null;
  const dirty = new Map();
  const tok = raw.split('\0');
  for (let i = 0; i < tok.length; i++) {
    const t = tok[i];
    if (t.length < 4) continue;
    const xy = t.slice(0, 2), p = t.slice(3);
    if (/[RC]/.test(xy)) i++; // a rename/copy lists its source next
    if (dirty.size >= MAX_DIRTY) break;
    dirty.set(p, signature(path.join(top, p)));
  }
  return { head, dirty };
}

// `base`: a snapshot taken earlier (by `snapshot()`, possibly in another process — `spectoflow next` takes it, `spectoflow done` checks
// against it); without one, the look is taken now.
function begin({ cwd, rules, facts, base }) {
  const out = { finish: () => ({ changed: [], violations: [], unchecked: [] }), unchecked: [], snapshot: () => null };
  try {
    const g = policy.guardRules(rules, facts);
    const globs = g.forbid.flatMap((r) => r.paths);
    const top = gitTop(cwd);
    const unchecked = [];
    // Walk the repository top when there is one (a project in a monorepo may be forbidden `.github/workflows`, which sits above it).
    let walkDir = top || cwd, projectRel = top ? path.relative(fs.realpathSync(top), fs.realpathSync(cwd)).split(path.sep).join('/') : '';
    if (projectRel.startsWith('..')) { walkDir = cwd; projectRel = ''; }
    const match = (p) => policy.matchPath(p, globs, projectRel);
    // Patterns that name exact files (".github/workflows/ci.yml", "/config/secrets.json" — the built-in one is such) are fingerprinted
    // directly; only a real glob needs the walk.
    const literal = globs.length && globs.every((x) => /^\/?[^*?[\]]+$/.test(x) && (x.startsWith('/') || x.includes('/')) && !x.endsWith('/')) ? globs.map((x) => x.replace(/^\/+/, '')) : null;
    const look = () => {
      if (!globs.length) return new Map();
      if (literal) {
        const m = new Map();
        for (const dir of new Set([cwd, top].filter(Boolean))) for (const lit of literal) { const abs = path.join(dir, lit); m.set(path.relative(walkDir, abs).split(path.sep).join('/'), signature(abs)); }
        return m;
      }
      return walkMatching(walkDir, match);
    };
    const restored = base && base.v === 1 ? base : null;
    let before = restored ? new Map(restored.before) : look();
    if (!restored && before === null && walkDir !== cwd) { walkDir = cwd; projectRel = ''; before = look(); }
    if (restored) unchecked.push(...(restored.unchecked || []));
    else if (before === null) { unchecked.push('forbidden paths: the folder is too large to watch'); before = new Map(); }
    const govBefore = restored ? restored.gov : govLook(cwd);
    const wantLimit = g.limit.length > 0;
    const beforeGit = !wantLimit ? null : (restored ? (restored.git ? { head: restored.git.head, dirty: new Map(restored.git.dirty) } : null) : gitLook(top, cwd));
    if (!restored && wantLimit && !beforeGit) unchecked.push('file limit: not a git repository');
    out.unchecked = unchecked;
    // The look as plain data: the guard of a step started in one process is finished in another.
    out.snapshot = () => ({ v: 1, at: new Date().toISOString(), before: [...before], gov: govBefore, git: beforeGit ? { head: beforeGit.head, dirty: [...beforeGit.dirty] } : null, unchecked: [...unchecked] });
    out.finish = () => {
      const notes = [...unchecked];
      const changed = new Set();
      if (globs.length) {
        const after = look();
        if (after === null) notes.push('forbidden paths: the folder is too large to watch');
        else for (const p of new Set([...before.keys(), ...after.keys()])) if ((before.get(p) || 'gone') !== (after.get(p) || 'gone')) changed.add(p);
      }
      let filesChanged;
      if (wantLimit && beforeGit) {
        const afterGit = gitLook(top, cwd);
        if (afterGit) {
          const touched = new Set();
          for (const [p, sig] of afterGit.dirty) if (beforeGit.dirty.get(p) !== sig) touched.add(p);
          for (const p of beforeGit.dirty.keys()) if (!afterGit.dirty.has(p)) touched.add(p);
          if (beforeGit.head && afterGit.head && beforeGit.head !== afterGit.head) {
            const names = git(top, ['diff', '--name-only', '--no-renames', '-z', beforeGit.head, afterGit.head, '--', path.relative(top, cwd) || '.']);
            for (const p of (names || '').split('\0').filter(Boolean)) touched.add(p);
          }
          filesChanged = touched.size;
          for (const p of touched) changed.add(p);
        } else notes.push('file limit: git status failed');
      }
      const paths = [...changed];
      return { changed: paths, filesChanged, violations: [...policy.violations(rules, facts, paths, { projectRel, filesChanged }), ...govViolations(govBefore, govLook(cwd))], unchecked: notes };
    };
  } catch (e) {
    out.unchecked = [`policy guard could not start: ${e.message}`];
    out.finish = () => ({ changed: [], violations: [], unchecked: out.unchecked });
  }
  return out;
}

// The files a branch changed against its base, for the merge / push check → violations. `base` = the commit it started from.
function branchViolations({ repoRoot, branch, base, rules, facts }) {
  try {
    const names = git(repoRoot, ['diff', '--name-only', '--no-renames', '-z', base, branch]);
    if (names === null) return { changed: [], violations: [], unchecked: ['could not read the branch diff'] };
    const changed = names.split('\0').filter(Boolean);
    const top = gitTop(repoRoot);
    const rel0 = top ? path.relative(fs.realpathSync(top), fs.realpathSync(repoRoot)).split(path.sep).join('/') : '';
    const projectRel = rel0.startsWith('..') ? '' : rel0;
    const at = (ref) => { const t = git(repoRoot, ['show', `${ref}:${projectRel ? projectRel + '/' : ''}.spectoflow/config.json`]); try { return t ? govOf(JSON.parse(t)) : null; } catch { return null; } };
    return { changed, violations: [...policy.violations(rules, facts, changed, { projectRel }), ...govViolations(at(base), at(branch))], unchecked: [] };
  } catch (e) { return { changed: [], violations: [], unchecked: [e.message] }; }
}

module.exports = { begin, branchViolations, walkMatching, signature, GOVERNANCE_KEYS, govViolations };
