'use strict';
/*
 * A small cross-process lock (a file created with the exclusive flag), shared by every store that is
 * written from several processes at once: the hub, the CLI, `spectoflow mcp` servers and agent runs.
 * A lock older than 10s is a crashed writer's and is taken over; waiting longer than 3s fails with a 503.
 */
const fs = require('fs');
const path = require('path');

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function withLock(lockFile, fn, busyMessage = 'The file is busy, try again.') {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const deadline = Date.now() + 3000;
  for (;;) {
    try { fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 10000) { fs.unlinkSync(lockFile); continue; } } catch (_) {}
      if (Date.now() > deadline) throw Object.assign(new Error(busyMessage), { status: 503 });
      sleepSync(15);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lockFile); } catch (_) {} }
}

module.exports = { withLock };
