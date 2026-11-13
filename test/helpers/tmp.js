'use strict';
/*
 * Throwaway directories for tests — and the guarantee that none is left behind.
 *
 * Every test file runs in its own process (`node --test`), so one `exit` hook per process is enough to sweep what that
 * file created, however the test ended (an assertion, a thrown error, a failed `t.after`). The suite used to leave
 * thousands of `stf-*` folders in the system temp dir (a small tmpfs on some machines) because each test made its own
 * with `fs.mkdtempSync(path.join(os.tmpdir(), 'stf-…'))` and never removed it.
 *
 *   const { tmpDir } = require('./helpers/tmp');
 *   const dir = tmpDir('stf-thing-');          // created now, removed when the test process exits
 *   tmpDir.remove(dir);                        // …or earlier, when a test wants it gone right now
 *
 * `test/tmp-hygiene.test.js` fails when a test file creates a temp dir any other way; `scripts/test.js` (what `npm test`
 * runs) fails when a run leaves a new `stf-*` entry in the temp dir.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const made = new Set();
let hooked = false;

function removeNow(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* a process still writing there: the next sweep (or the OS) gets it */ }
}

function sweep() {
  for (const dir of made) removeNow(dir);
  made.clear();
}

// A new empty directory under the system temp dir, removed when this process exits.
function tmpDir(prefix = 'stf-') {
  if (!hooked) { hooked = true; process.on('exit', sweep); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.add(dir);
  return dir;
}

// Remove one of them now (and forget it).
tmpDir.remove = (dir) => { made.delete(dir); removeNow(dir); };
// Register a path a test made itself (a sibling of a temp dir, a worktree outside it…) for the same sweep.
tmpDir.track = (dir) => { if (!hooked) { hooked = true; process.on('exit', sweep); } made.add(dir); return dir; };
tmpDir.sweep = sweep;
tmpDir.count = () => made.size;

module.exports = { tmpDir };
