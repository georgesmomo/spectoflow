'use strict';
// A "test file" that leaks a temp folder on purpose — run by test/tmp-hygiene.test.js through scripts/test.js to prove the
// leak check fails (and cleans up). Not named *.test.js, so the real suite never picks it up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');

test('makes a folder and forgets it', () => {
  fs.mkdtempSync(path.join(os.tmpdir(), 'stf-leaky-fixture-'));
});
