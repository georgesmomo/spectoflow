'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const manifest = require('../lib/manifest');
const { runUpdate } = require('../lib/update');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const TPL = path.join(KIT, 'templates');
const VERSION = require('../package.json').version;

test('M6: manifest entries that escape .spectoflow/ are ignored — never deleted, never rewritten', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-secupd-'));
  execFileSync(process.execPath, [BIN, 'init', d], { stdio: 'pipe' });
  const sf = path.join(d, '.spectoflow');
  // Victims: one in the project, one outside it. Their hashes are in the manifest, so the retired-files rule
  // ("intact → delete") would remove them if the keys were trusted.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-secupd-out-'));
  fs.writeFileSync(path.join(outside, 'victim.txt'), 'outside');
  fs.writeFileSync(path.join(d, 'README.md'), 'project readme');
  const keys = {
    '../README.md': path.join(d, 'README.md'),
    ['../../' + path.basename(outside) + '/victim.txt']: path.join(outside, 'victim.txt'),
    'a/../../README.md': path.join(d, 'README.md'),
    [path.join(outside, 'victim.txt')]: path.join(outside, 'victim.txt'),     // absolute
    ['..\\README.md']: path.join(d, 'README.md'),                              // backslash form
  };
  const m = manifest.readManifest(sf);
  for (const [key, file] of Object.entries(keys)) m.files[key] = manifest.sha256(fs.readFileSync(file));
  manifest.writeManifest(sf, m);

  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: VERSION });

  assert.strictEqual(fs.readFileSync(path.join(d, 'README.md'), 'utf8'), 'project readme');
  assert.strictEqual(fs.readFileSync(path.join(outside, 'victim.txt'), 'utf8'), 'outside');
  assert.deepStrictEqual(r.removed.filter((x) => /\.\.|victim/.test(x)), [], 'nothing reported as removed');
  // and the hostile keys do not survive into the rewritten manifest
  const after = manifest.readManifest(sf);
  assert.deepStrictEqual(Object.keys(after.files).filter((k) => /\.\.|victim/.test(k)), []);
  // a dry run behaves the same
  assert.doesNotThrow(() => runUpdate({ projectRoot: d, templatesDir: TPL, version: VERSION, dryRun: true }));
});
