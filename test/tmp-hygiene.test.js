'use strict';
// The suite must not leave temp folders behind (phase 7a, test hygiene): the helper cleans up on every way out, no test
// file makes a temp folder any other way, and `scripts/test.js` — what `npm test` runs — fails on a leak.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir } = require('./helpers/tmp');

const ROOT = path.join(__dirname, '..');
const sandbox = () => tmpDir('stf-hyg-sandbox-');

// Run `source` in a fresh process whose temp dir is `tmp` → { status, made: [paths the child printed] }.
function child(source, tmp) {
  const r = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } });
  return { status: r.status, made: r.stdout.split('\n').filter(Boolean), stderr: r.stderr };
}
const HELPER = JSON.stringify(path.join(ROOT, 'test', 'helpers', 'tmp.js'));

test('tmpDir: the folders it made are gone when the process ends — normally, after an error, after process.exit', () => {
  const tmp = sandbox();
  try {
    for (const tail of ['', 'throw new Error("boom")', 'process.exit(3)']) {
      const r = child(`const { tmpDir } = require(${HELPER}); const d = tmpDir('stf-hyg-'); require('fs').writeFileSync(d + '/f', 'x'); require('fs').mkdirSync(d + '/a/b', { recursive: true }); console.log(d); ${tail}`, tmp);
      assert.strictEqual(r.made.length, 1, r.stderr);
      assert.ok(r.made[0].startsWith(tmp), 'made under the temp dir of the process');
      assert.ok(!fs.existsSync(r.made[0]), `left behind after "${tail || 'a normal exit'}"`);
    }
    assert.deepStrictEqual(fs.readdirSync(tmp), []);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('tmpDir.remove removes at once and forgets the folder', () => {
  const tmp = sandbox();
  try {
    const r = child(`const { tmpDir } = require(${HELPER}); const d = tmpDir('stf-hyg-'); tmpDir.remove(d); console.log(require('fs').existsSync(d), tmpDir.count());`, tmp);
    assert.strictEqual(r.made[0], 'false 0');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('no test file makes a temp folder without the helper', () => {
  const offenders = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', 'fixtures'].includes(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  for (const base of [path.join(ROOT, 'test'), path.join(ROOT, 'server', 'test')]) {
    if (!fs.existsSync(base)) continue;
    for (const file of walk(base)) {
      if (!file.endsWith('.js') || file.endsWith(path.join('helpers', 'tmp.js')) || file === __filename) continue; // (this file spells the patterns out)
      const src = fs.readFileSync(file, 'utf8');
      // mkdtemp anywhere, or a folder made straight under os.tmpdir() (mkdirSync(path.join(os.tmpdir(), …)))
      if (/mkdtemp(Sync)?\s*\(/.test(src) || /mkdirSync\(\s*\w+\.join\(\s*\w+\.tmpdir\(\)/.test(src)) offenders.push(path.relative(ROOT, file));
    }
  }
  assert.deepStrictEqual(offenders, [], `use tmpDir() from test/helpers/tmp.js in: ${offenders.join(', ')}`);
});

test('scripts/test.js fails a run that leaves a stf-* entry, passes one that does not, and cleans what leaked', () => {
  const tmp = sandbox();
  try {
    // (inside a `node --test` run, NODE_TEST_CONTEXT makes a nested `node --test` run the file in place instead of as a runner)
    const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
    delete env.NODE_TEST_CONTEXT;
    const run = (suite) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test.js'), path.join('test', 'fixtures', suite)], { cwd: ROOT, encoding: 'utf8', env });
    const tidy = run('tidy-suite.js');
    assert.strictEqual(tidy.status, 0, tidy.stdout + tidy.stderr);
    assert.deepStrictEqual(fs.readdirSync(tmp), []);

    const leaky = run('leaky-suite.js');
    assert.notStrictEqual(leaky.status, 0, 'a leaking run must fail');
    assert.match(leaky.stderr, /temp-dir leak: this run left 1 "stf-\*" entry/);
    assert.match(leaky.stderr, /stf-leaky-fixture-/);
    assert.deepStrictEqual(fs.readdirSync(tmp), [], 'the leaked folder is removed after being reported');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
