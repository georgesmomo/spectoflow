'use strict';
// The tidy twin of leaky-suite.js: makes its folder with tmpDir(), so nothing is left once the process ends.
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const { tmpDir } = require('../helpers/tmp');

test('makes a folder with the helper', () => {
  const d = tmpDir('stf-tidy-fixture-');
  fs.writeFileSync(path.join(d, 'x'), 'x');
});
