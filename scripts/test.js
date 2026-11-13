#!/usr/bin/env node
'use strict';
/*
 * `npm test` for both packages: runs `node --test` and then fails when the run left a new `stf-*` entry in the system temp
 * dir. The suite once left thousands of them behind (a small tmpfs filled up); every test now makes its folders with
 * test/helpers/tmp.js, which removes them when the test process exits, and this is the net under that.
 *
 *   node scripts/test.js                       the package's whole suite (test/**\/*.test.js, from the current folder)
 *   node scripts/test.js test/foo.test.js      any other `node --test` arguments, passed through
 *
 * Only entries that appeared during the run count, so a leftover from an earlier run does not fail this one.
 * SPECTOFLOW_TEST_KEEP_TMP=1 skips the check (to look at what a failing test left).
 */
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const PREFIX = 'stf-';
const list = () => { try { return fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(PREFIX)); } catch { return []; } };

const before = new Set(list());
const args = process.argv.slice(2);
const r = spawnSync(process.execPath, ['--test', ...(args.length ? args : ['test/**/*.test.js'])], { stdio: 'inherit', env: process.env });
let status = r.status === null ? 1 : r.status;

if (process.env.SPECTOFLOW_TEST_KEEP_TMP !== '1') {
  const leaked = list().filter((n) => !before.has(n));
  if (leaked.length) {
    console.error(`\ntemp-dir leak: this run left ${leaked.length} "${PREFIX}*" entr${leaked.length === 1 ? 'y' : 'ies'} in ${os.tmpdir()}`);
    for (const n of leaked.slice(0, 10)) console.error(`  ${n}`);
    if (leaked.length > 10) console.error(`  … and ${leaked.length - 10} more`);
    console.error('make test folders with tmpDir() from test/helpers/tmp.js, which removes them when the test process exits.');
    for (const n of leaked) { try { fs.rmSync(`${os.tmpdir()}/${n}`, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (status === 0) status = 1;
  }
}
process.exit(status);
