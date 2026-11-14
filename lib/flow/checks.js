'use strict';
/*
 * Checks — what `check:` on a workflow step verifies by code, not by the agent's word (docs/refonte-1.0-plan.md,
 * phase 3). Each returns a promise of { kind, ok, reason?, retry?, output? }:
 *   test      runs the project's test command — the `Test:` line of the project card in .spectoflow/memory.md
 *             (lib/project-card.js; a card detected fresh when the memory has none yet) — with a timeout
 *   artifact  the files the step reported exist and sit inside the project; when it reported none, something
 *             changed in specs/ or plans/ since the step started (a spec step is done when its spec exists)
 *   health    the delivered application answers: an HTTP GET on the url + health path of the environment the last delivery
 *             went to (lib/deliver.js `checkHealth`, config.json → environments); nothing configured blocks at once
 * `retry:false` means trying again cannot help (nothing to run, nothing configured): the step blocks at once
 * instead of looping. The test command is run WITHOUT a shell — program and arguments, nothing interpreted.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const store = require('../store');
const projectMemory = require('../project-memory');
const projectCard = require('../project-card');
const deliver = require('../deliver');

const TEST_TIMEOUT_MS = 10 * 60 * 1000;
const TAIL = 1500;

// A `Test: <command>` part of a card line. The card's own lines say `Test: …`; a line the agent wrote by hand often puts it after
// another part ("Run: `python3 manage.py run`; test: `python3 -m unittest discover -s tests -t .`") — found as well. `test:` must
// be a word of its own: "attest: …" is not one.
const TEST_PART = /(?:^|;\s*)test:\s*([^;]+)/i;

// The first command of the card's `Test:` part (a card may list several, separated by `;`).
function testCommand(root) {
  let cmd = null;
  try {
    for (const e of projectMemory.read(projectMemory.fileFor(root)).entries) {
      if (e.category !== 'project') continue;
      const m = TEST_PART.exec(e.text);
      const c = m && m[1].trim().replace(/`\s*\.$/, '`').replace(/`/g, '').trim();
      if (c) { cmd = c; break; }
    }
  } catch { /* no memory yet */ }
  if (!cmd) { // the card is written when `init` runs: a project that had no code then has no test line yet
    try { const f = projectCard.detect(root).facts.find((x) => x.key === 'test'); if (f) cmd = f.text.replace(/^test:\s*/i, '').split(';')[0].replace(/`/g, '').trim(); } catch { /* nothing detectable */ }
  }
  return cmd || null;
}

// "npm test" → ['npm', 'test']. Plain words only: no quoting, no operators — anything else is refused.
function splitCommand(cmd) {
  const parts = String(cmd).trim().split(/\s+/).filter(Boolean);
  return parts.length && parts.every((p) => /^[\w@%+=:,./\\-]+$/.test(p)) ? parts : null;
}

const tail = (s) => { const t = String(s || '').trim(); return t.length > TAIL ? '…' + t.slice(-TAIL) : t; };

function runTests(root, { timeoutMs = TEST_TIMEOUT_MS, command } = {}) {
  return new Promise((resolve) => {
    const cmd = command || testCommand(root);
    if (!cmd) return resolve({ kind: 'test', ok: false, retry: false, reason: 'no test command known — add a "Test: …" line under Project in .spectoflow/memory.md (or run: spectoflow context --refresh)' });
    const parts = splitCommand(cmd);
    if (!parts) return resolve({ kind: 'test', ok: false, retry: false, reason: `the test command "${cmd.slice(0, 80)}" is not a plain command — run it yourself and fix the Test line` });
    let out = '', done = false, timedOut = false;
    const finish = (r) => { if (!done) { done = true; resolve({ kind: 'test', command: cmd, ...r }); } };
    let child;
    try {
      // On Windows npm & co are .cmd shims that only start through a shell; the words were checked above.
      child = spawn(parts[0], parts.slice(1), { cwd: root, env: { ...process.env, CI: '1' }, windowsHide: true, shell: process.platform === 'win32' && /^(npm|npx|pnpm|yarn|bun)$/.test(parts[0]) });
    } catch (e) { return finish({ ok: false, retry: false, reason: `could not start "${cmd}": ${e.message}` }); }
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    const take = (d) => { out += d.toString(); if (out.length > 20000) out = out.slice(-10000); };
    child.stdout && child.stdout.on('data', take);
    child.stderr && child.stderr.on('data', take);
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, retry: false, reason: `could not start "${cmd}": ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return finish({ ok: false, reason: `"${cmd}" timed out after ${Math.round(timeoutMs / 1000)}s`, output: tail(out) });
      if (code === 0) return finish({ ok: true, output: tail(out) });
      finish({ ok: false, reason: `"${cmd}" exited ${code}${out.trim() ? ` — ${tail(out).split('\n').slice(-6).join(' | ').slice(0, 600)}` : ''}`, output: tail(out) });
    });
  });
}

// The reported artifact paths, resolved inside the project (a path that escapes it does not count).
function insideProject(root, rel) {
  const abs = path.resolve(root, String(rel));
  const base = path.resolve(root);
  return abs === base || abs.startsWith(base + path.sep) ? abs : null;
}
function changedSince(root, sinceMs) {
  const cfg = store.readConfig(root);
  const dirs = [store.resolveSpecsDir(root, cfg), store.resolvePlansDir(root, cfg)].filter(Boolean).map((d) => path.join(root, d));
  const hit = [];
  const walk = (dir, depth) => {
    let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 3) walk(fp, depth + 1); continue; }
      if (!e.isFile()) continue;
      try { if (fs.statSync(fp).mtimeMs >= sinceMs) hit.push(path.relative(root, fp).split(path.sep).join('/')); } catch { /* vanished */ }
    }
  };
  dirs.forEach((d) => walk(d, 0));
  return hit;
}
function checkArtifact(root, { artifacts, startedAt }) {
  const reported = (artifacts || []).filter(Boolean);
  if (reported.length) {
    const missing = reported.filter((a) => { const abs = insideProject(root, a); return !abs || !fs.existsSync(abs); });
    return missing.length
      ? { kind: 'artifact', ok: false, reason: `not found in the project: ${missing.join(', ')}` }
      : { kind: 'artifact', ok: true, artifacts: reported };
  }
  const since = startedAt ? new Date(startedAt).getTime() - 2000 : 0;
  const changed = changedSince(root, since);
  return changed.length
    ? { kind: 'artifact', ok: true, artifacts: changed.slice(0, 20) }
    : { kind: 'artifact', ok: false, reason: 'the step reported no file and nothing changed in the specs or plans folder — report it with --artifact <path>' };
}

// Asks the delivered application itself (lib/deliver.js). opts.health: { exec/http/sleep/now/env/timeoutSec } for tests.
function checkHealth(root, opts = {}) {
  return deliver.checkHealth(root, opts.health || {});
}

// node: a step's spec (state.nodes[id]); result: what it reported. → the check result, or null when the step has none.
async function run(root, node, result = {}, opts = {}) {
  if (!node || !node.check) return null;
  if (node.check === 'test') return runTests(root, opts);
  if (node.check === 'artifact') return checkArtifact(root, { artifacts: result.artifacts, startedAt: node.startedAt });
  if (node.check === 'health') return checkHealth(root, opts);
  return null;
}

module.exports = { run, runTests, testCommand, splitCommand, checkArtifact, checkHealth, TEST_TIMEOUT_MS };
