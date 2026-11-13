'use strict';
/*
 * Throwaway directories for the server's tests, removed when the test process exits (one process per test file).
 * Same helper as the root package's test/helpers/tmp.js — server/ is a separate application, so it keeps its own copy.
 *
 *   const { tmpDir } = require('./helpers/tmp');
 *   const dir = tmpDir('stf-thing-');
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const made = new Set();
let hooked = false;

function removeNow(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* still in use: left to the OS */ }
}
function sweep() {
  for (const dir of made) removeNow(dir);
  made.clear();
}

function tmpDir(prefix = 'stf-') {
  if (!hooked) { hooked = true; process.on('exit', sweep); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.add(dir);
  return dir;
}
tmpDir.remove = (dir) => { made.delete(dir); removeNow(dir); };
// Register a path a test made itself (a sibling of a temp dir, a worktree outside it…) for the same sweep.
tmpDir.track = (dir) => { if (!hooked) { hooked = true; process.on('exit', sweep); } made.add(dir); return dir; };
tmpDir.sweep = sweep;

module.exports = { tmpDir };
