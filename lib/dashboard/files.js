'use strict';
/*
 * File Explorer backend — browse, read, write and create files/folders anywhere under the project
 * root. Kept separate from server.js (own module, like runner.js/summarize.js), since it owns a
 * distinct concern: safe filesystem access scoped to the whole project, not just plans/specs/agents.
 *
 * Trust model matches the rest of this local dashboard (POST /api/run already spawns an arbitrary
 * configured agent command): this is a single-user localhost dev tool, not a hosted multi-tenant
 * service. The guard here exists to stop a path like "../../etc/passwd" from a buggy or malicious
 * client, not to sandbox an untrusted operator.
 */
const fs = require('fs');
const path = require('path');

const DENY_DIRS = new Set(['.git', 'node_modules']);
const MAX_READ_BYTES = 2 * 1024 * 1024;

// Resolves `rel` against `root`, rejecting anything that normalizes outside it (path traversal).
// `root` itself is normalized first — ROOT can arrive with mixed separators (e.g. from an env var
// built by joining a Windows base path with a forward-slash suffix), and comparing an un-normalized
// root against path.resolve()'s always-normalized output would reject even legitimate children.
function safePath(root, rel) {
  const rootAbs = path.resolve(root);
  const cleaned = String(rel || '').replace(/^[/\\]+/, '');
  const abs = path.resolve(rootAbs, cleaned);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

// Symlink guard: an existing path must REALLY resolve under root, not just syntactically.
// A path that doesn't exist yet (e.g. a file about to be created) is trusted as-is — nothing to
// resolve through.
function realUnderRoot(root, abs) {
  let real;
  try { real = fs.realpathSync(abs); } catch { return abs; }
  const realRoot = (() => { try { return fs.realpathSync(root); } catch { return root; } })();
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  return real;
}

// Files that make tools run commands on their own — the agent launcher (config.json runners), hooks,
// MCP server definitions, editor tasks. Someone editing through the online dashboard must never be able
// to change them: that would turn a project write into running anything on the owner's machine (D76).
// (policy.md is not a command, but it is the rules that bind agent runs — D87: a member who can write files must not be able to relax them.)
const EXEC_CONFIG = ['.git', '.spectoflow/config.json', '.spectoflow/policy.md', '.spectoflow/hooks', '.spectoflow/lib', '.claude', '.mcp.json', '.cursor', '.codex', '.gemini', '.kiro', '.vscode', '.idea', '.husky'];

// The one canonical form every protection check compares: resolved against the root (so `./x`, `a/../x`,
// `a//b` and a leading slash all collapse), backslashes read as separators, posix separators, lower case
// (case-insensitive file systems) and no trailing dots or spaces per segment (Windows ignores them:
// `.git.` is `.git`). null when the path leaves the root; '' is the root itself.
const canon = (parts) => parts.map((s) => s.replace(/[. ]+$/, '')).join('/').toLowerCase();
const posixRel = (rel) => String(rel || '').replace(/\\/g, '/');
function normalizeRel(root, rel) {
  const abs = safePath(root, posixRel(rel));
  if (!abs) return null;
  return canon(path.relative(path.resolve(root), abs).split(path.sep));
}

// Where `abs` really is, relative to the real root (same canonical form) — symlinks resolved in the nearest
// existing ancestor, the not-yet-existing tail re-appended. null if that is outside the real root.
function realLocation(root, abs) {
  if (!abs) return null;
  let realRoot; try { realRoot = fs.realpathSync(root); } catch { realRoot = path.resolve(root); }
  let cur = abs; const tail = [];
  for (;;) {
    try { cur = fs.realpathSync(cur); break; } catch {
      const up = path.dirname(cur);
      if (up === cur) return null;
      tail.unshift(path.basename(cur)); cur = up;
    }
  }
  const real = path.join(cur, ...tail);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  return canon(path.relative(realRoot, real).split(path.sep));
}

const hits = (n, list) => n !== null && list.some((p) => n === p || n.startsWith(p + '/'));
// Checked as written AND as the real location, so a symlink inside the project (`link -> .git`) can't
// be used to reach a protected path either.
function protectedBy(root, rel, list) {
  if (hits(normalizeRel(root, rel), list)) return true;
  return hits(realLocation(root, safePath(root, posixRel(rel))), list);
}
const isExecConfig = (root, rel) => protectedBy(root, rel, EXEC_CONFIG);
const isUnderGit = (root, rel) => protectedBy(root, rel, ['.git']);

// A write is only safe when the nearest existing ancestor really lives under the root (no symlinked
// directory leading out) and the target itself, if it exists, is not a symlink (writeFileSync would
// follow it wherever it points).
function writeTargetOk(root, abs) {
  if (realLocation(root, abs) === null) return false;
  try { if (fs.lstatSync(abs).isSymbolicLink()) return false; } catch { /* does not exist yet */ }
  return true;
}

function buildTree(dir, relBase) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => (a.isDirectory() === b.isDirectory()) ? a.name.localeCompare(b.name) : (a.isDirectory() ? -1 : 1));
  const out = [];
  for (const e of entries) {
    if (DENY_DIRS.has(e.name)) continue;
    const rel = relBase ? relBase + '/' + e.name : e.name;
    if (e.isDirectory()) out.push({ name: e.name, path: rel, type: 'dir', children: buildTree(path.join(dir, e.name), rel) });
    else out.push({ name: e.name, path: rel, type: 'file' });
  }
  return out;
}

// A NUL byte anywhere in the first chunk means "binary" — cheap and reliable enough for a local
// preview tool (the same heuristic git and most editors use).
function isProbablyText(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

function tree(root) {
  return buildTree(root, '');
}

function readFile(root, rel) {
  const abs = safePath(root, rel);
  if (!abs) return { error: 'Invalid path.' };
  const real = realUnderRoot(root, abs);
  if (!real) return { error: 'Invalid path.' };
  // The tree hides .git; reading it by path (config can hold credentials in a remote URL) is just as closed.
  if (isUnderGit(root, rel)) return { error: 'Reading under .git is blocked.' };
  let stat;
  try { stat = fs.statSync(real); } catch { return { error: 'Not found.' }; }
  if (stat.isDirectory()) return { error: 'That is a folder.' };
  if (stat.size > MAX_READ_BYTES) return { error: 'File too large to open here (>2MB).' };
  const buf = fs.readFileSync(real);
  if (!isProbablyText(buf)) return { binary: true, size: stat.size };
  return { content: buf.toString('utf8') };
}

function writeFile(root, rel, content, { remote = false } = {}) {
  if (typeof content !== 'string') return { error: 'Missing content.' };
  const abs = safePath(root, posixRel(rel));
  if (!abs) return { error: 'Invalid path.' };
  if (isUnderGit(root, rel)) return { error: 'Writes under .git are blocked.' };
  if (remote && isExecConfig(root, rel)) return { error: 'This file controls commands run on the owner\'s machine: it can only be edited locally.' };
  if (!writeTargetOk(root, abs)) return { error: 'Invalid path.' };
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return { ok: true };
}

function mkdir(root, rel, { remote = false } = {}) {
  const abs = safePath(root, posixRel(rel));
  if (!abs) return { error: 'Invalid path.' };
  if (isUnderGit(root, rel)) return { error: 'Cannot create folders under .git.' };
  if (remote && isExecConfig(root, rel)) return { error: 'This folder controls commands run on the owner\'s machine: it can only be changed locally.' };
  if (!writeTargetOk(root, abs)) return { error: 'Invalid path.' };
  fs.mkdirSync(abs, { recursive: true });
  return { ok: true };
}

module.exports = { tree, readFile, writeFile, mkdir, isExecConfig };
