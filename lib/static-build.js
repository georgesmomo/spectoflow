'use strict';
/*
 * Build a static site and find what to upload (D100b): the first half of a delivery to Netlify or Cloudflare Pages, which both publish a
 * FOLDER of files. Zero dependency; every program runs through the injected `exec` with an argument array, never a shell.
 *
 *   install  only when the project declares dependencies and has no node_modules: `npm ci` (a lockfile) / `npm install` / `pnpm install` /
 *            `yarn install` / `bun install` — the package manager is told by the lockfile.
 *   build    `<pm> run build`, when package.json has a `build` script (and the environment does not say `build: false`).
 *   folder   the environment's `dir`, else the newest of dist · build · out · _site · public · .output/public that holds an index.html
 *            (and, after a build, was written by it). The project's ROOT is never uploaded: it holds .env, .git and .spectoflow.
 *
 * What is not supported is said, not guessed: a Next.js app that did not export (`.next` is a Node server, not static files — set
 * `output: 'export'`), an SSR project with no static folder, a folder with no index.html.
 *
 * Codes: install-failed · build-failed · no-output-dir · not-static · bad-dir.
 */
const fs = require('fs');
const path = require('path');

const CANDIDATES = ['dist', 'build', 'out', '_site', 'public', '.output/public'];
const lastLines = (s, n = 6) => String(s || '').trim().split('\n').slice(-n).join(' | ').slice(0, 500);
const clip = (s, n = 1500) => { const t = String(s || '').trim(); return t.length > n ? '…' + t.slice(-n) : t; };

function readPackage(root) { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) || null; } catch { return null; } }
const exists = (p) => { try { fs.statSync(p); return true; } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// The package manager the lockfile points at (npm when there is none).
function packageManager(root) {
  if (exists(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (exists(path.join(root, 'yarn.lock'))) return 'yarn';
  if (exists(path.join(root, 'bun.lockb')) || exists(path.join(root, 'bun.lock'))) return 'bun';
  return 'npm';
}

// A folder inside the project (real path, so a symlink cannot lead out) → absolute path, or null.
function insideRoot(root, rel) {
  try {
    const rr = fs.realpathSync(root), full = fs.realpathSync(path.resolve(root, rel));
    return full !== rr && full.startsWith(rr + path.sep) ? full : null;
  } catch { return null; }
}

// The newest candidate folder with an index.html; `since` (ms) keeps a stale folder from an earlier build out.
function findOutput(root, since) {
  let best = null;
  for (const rel of CANDIDATES) {
    const full = insideRoot(root, rel);
    if (!full) continue;
    let m; try { m = fs.statSync(path.join(full, 'index.html')).mtimeMs; } catch { continue; }
    if (since && m < since) continue;
    if (!best || m > best.m) best = { rel, m };
  }
  return best ? best.rel : null;
}

const hasDep = (pkg, name) => !!(pkg && ((pkg.dependencies && pkg.dependencies[name]) || (pkg.devDependencies && pkg.devDependencies[name])));

// Run inside deliver.run's `step()`; `ctx` = { step, d, t, root }. → { stop } (a finished, failed result) or { dir } (relative, posix).
async function prepare(env, ctx) {
  const { step, d, t, root } = ctx;
  const pkg = readPackage(root);
  const wantBuild = env.build !== false && !!(pkg && pkg.scripts && typeof pkg.scripts.build === 'string');
  const pm = packageManager(root);
  const startedAt = Date.now(); // the real clock: file times are real, whatever clock the caller injected
  let stop;

  if (wantBuild && !isDir(path.join(root, 'node_modules')) && ((pkg.dependencies && Object.keys(pkg.dependencies).length) || (pkg.devDependencies && Object.keys(pkg.devDependencies).length))) {
    const args = pm === 'npm' ? [exists(path.join(root, 'package-lock.json')) ? 'ci' : 'install'] : ['install'];
    if ((stop = await step('install', async () => {
      const r = await d.exec(pm, args, { cwd: root, timeoutMs: t.buildMs, env: { CI: '1' } });
      if (r.notFound) return { ok: false, code: 'install-failed', reason: `${pm} is not installed (or not on PATH) — it installs the project's dependencies before the build` };
      return r.code === 0 && !r.timedOut ? { ok: true, note: `${pm} ${args.join(' ')}` } : { ok: false, code: 'install-failed', reason: r.timedOut ? `${pm} ${args[0]} timed out` : `${pm} ${args.join(' ')} failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
    }))) return { stop };
  }
  if (wantBuild) {
    if ((stop = await step('build', async () => {
      const r = await d.exec(pm, ['run', 'build'], { cwd: root, timeoutMs: t.buildMs, env: { CI: '1' } });
      if (r.notFound) return { ok: false, code: 'build-failed', reason: `${pm} is not installed (or not on PATH) — it runs the project's build` };
      return r.code === 0 && !r.timedOut ? { ok: true } : { ok: false, code: 'build-failed', reason: r.timedOut ? `${pm} run build timed out after ${Math.round(t.buildMs / 1000)}s` : `${pm} run build failed (exit ${r.code}): ${lastLines(r.output)}`, output: clip(r.output) };
    }))) return { stop };
  }

  let dir = null;
  if ((stop = await step('folder', async () => {
    if (env.dir) {
      const full = insideRoot(root, env.dir);
      if (!full || !isDir(full)) return { ok: false, code: 'bad-dir', reason: `the folder "${env.dir}" does not exist inside the project (or leads outside it) — run the build first, or fix \`dir\`: spectoflow env add ${env.name} --dir=<folder>` };
      if (!exists(path.join(full, 'index.html'))) return { ok: false, code: 'no-output-dir', reason: `"${env.dir}" has no index.html — a static site needs one at its top` };
      dir = env.dir; return { ok: true, note: dir };
    }
    // After a build the folder must be newer than the build started (a stale dist/ from months ago is not this build's output).
    const found = findOutput(root, wantBuild ? startedAt - 5000 : 0);
    if (found) { dir = found; return { ok: true, note: found }; }
    if (hasDep(pkg, 'next') || isDir(path.join(root, '.next'))) return { ok: false, code: 'not-static', reason: 'this is a Next.js app that produced no static export — `.next` is a Node server, not files a static host can serve. Set `output: \'export\'` in next.config (the build then writes `out/`), or deliver it with another target' };
    const stale = findOutput(root, 0);
    if (wantBuild && stale) return { ok: false, code: 'no-output-dir', reason: `the build ran but wrote nothing new in ${stale}/ — check that the build script writes its files there, or name the folder: spectoflow env add ${env.name} --dir=<folder>` };
    return { ok: false, code: 'no-output-dir', reason: `no folder to publish: expected one of ${CANDIDATES.join(' · ')} with an index.html${pkg && pkg.scripts && pkg.scripts.build ? '' : ' (this project has no `build` script; spectoflow never uploads the project root — it holds .env and .git)'} — build the site, or name the folder: spectoflow env add ${env.name} --dir=<folder>` };
  }))) return { stop };
  return { dir };
}

module.exports = { prepare, packageManager, findOutput, CANDIDATES };
