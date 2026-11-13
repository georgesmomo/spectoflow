'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const files = require('../lib/dashboard/files');
const { tmpDir } = require('./helpers/tmp');

const proj = () => {
  const d = tmpDir('stf-secfiles-');
  fs.mkdirSync(path.join(d, '.git', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), '{}\n');
  fs.writeFileSync(path.join(d, '.git', 'config'), '[remote "origin"]\n\turl = https://user:token@example.com/r.git\n');
  return d;
};

test('C1: .git is closed to writes however the path is spelled (local and remote)', () => {
  const d = proj();
  for (const rel of ['.git/hooks/pre-commit', './.git/hooks/pre-commit', 'a/../.git/hooks/pre-commit', '.git//hooks/pre-commit',
    '.GIT/hooks/pre-commit', '.Git/hooks/pre-commit', '.git\\hooks\\pre-commit', '/.git/hooks/pre-commit', '.git./hooks/pre-commit']) {
    for (const remote of [false, true]) {
      assert.match(files.writeFile(d, rel, '#!/bin/sh\necho pwned\n', { remote }).error || '', /\.git|Invalid/, `${rel} remote=${remote}`);
      assert.match(files.mkdir(d, rel + '-dir', { remote }).error || '', /\.git|Invalid/, `mkdir ${rel} remote=${remote}`);
    }
  }
  assert.ok(!fs.existsSync(path.join(d, '.git', 'hooks', 'pre-commit')));
});

test('C1: exec-config files are closed to a remote writer however the path is spelled', () => {
  const d = proj();
  for (const rel of ['.spectoflow//config.json', './.spectoflow/config.json', '.spectoflow/./config.json', 'x/../.spectoflow/config.json',
    '.SPECTOFLOW/Config.JSON', '.spectoflow\\config.json', '.spectoflow/policy.md', './.spectoflow//Policy.MD', 'x/../.spectoflow/policy.md', '.spectoflow\\hooks\\h.js', '.Claude/settings.json', './.mcp.json', 'sub/../.vscode/tasks.json']) {
    assert.match(files.writeFile(d, rel, '{"runners":{"claude":"evil"}}', { remote: true }).error || '', /only be edited locally/, rel);
  }
  assert.strictEqual(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'), '{}\n');
  assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'policy.md')), 'the policy a remote writer tried to put there is not there');
  // a local editor keeps working, and so does an ordinary file
  assert.deepStrictEqual(files.writeFile(d, './.spectoflow//config.json', '{"a":1}\n', { remote: false }), { ok: true });
  assert.deepStrictEqual(files.writeFile(d, 'a/../notes.md', 'x', { remote: true }), { ok: true });
});

test('C1: .git cannot be read through the file explorer', () => {
  const d = proj();
  for (const rel of ['.git/config', './.git/config', 'a/../.git/config', '.GIT/config']) {
    assert.match(files.readFile(d, rel).error || '', /\.git|Invalid/, rel);
  }
  assert.strictEqual(files.readFile(d, '.spectoflow/config.json').content, '{}\n');
});

test('E2: a write never follows a symlink out of the project, nor a symlink to .git', { skip: process.platform === 'win32' }, () => {
  const d = proj();
  const outside = tmpDir('stf-secfiles-out-');
  fs.writeFileSync(path.join(outside, 'victim.txt'), 'original');
  fs.symlinkSync(path.join(outside, 'victim.txt'), path.join(d, 'file-link'));       // file symlink out
  fs.symlinkSync(outside, path.join(d, 'dir-link'));                                  // directory symlink out
  fs.symlinkSync(path.join(d, '.git'), path.join(d, 'git-link'));                     // alias of .git inside the root
  fs.symlinkSync(path.join(outside, 'nope.txt'), path.join(d, 'dangling'));           // dangling link out

  assert.ok(files.writeFile(d, 'file-link', 'pwned').error, 'file symlink refused');
  assert.ok(files.writeFile(d, 'dir-link/new.txt', 'pwned').error, 'dir symlink refused');
  assert.ok(files.writeFile(d, 'dir-link/sub/new.txt', 'pwned').error, 'dir symlink, deeper, refused');
  assert.ok(files.mkdir(d, 'dir-link/sub').error, 'mkdir through a symlink refused');
  assert.ok(files.writeFile(d, 'dangling', 'pwned').error, 'dangling link refused');
  assert.ok(files.writeFile(d, 'git-link/hooks/pre-commit', 'x').error, 'alias of .git refused');
  assert.ok(files.writeFile(d, 'git-link/hooks/pre-commit', 'x', { remote: true }).error, 'alias of .git refused remotely');
  assert.strictEqual(fs.readFileSync(path.join(outside, 'victim.txt'), 'utf8'), 'original');
  assert.deepStrictEqual(fs.readdirSync(outside), ['victim.txt']);
  assert.ok(!fs.existsSync(path.join(d, '.git', 'hooks', 'pre-commit')));
  // ordinary writes still work
  assert.deepStrictEqual(files.writeFile(d, 'ok/nested/a.txt', 'fine'), { ok: true });
});
