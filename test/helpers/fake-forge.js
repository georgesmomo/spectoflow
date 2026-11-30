'use strict';
// Fake `gh` and `glab` programs on a PATH, plus a real throwaway git project and a real bare repository standing in for the forge (D100a).
//   const forge = fakeForge();                       // { bin, log, env(extra), calls(), reset() }
//   const proj = gitProject({ commit: true, files: { 'a.txt': 'x' } });   // a real repository
//   remoteFor(proj, 'https://github.com/octocat/app.git')  // a URL rewrite: a push to that address lands in a local bare repository
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmpDir } = require('./tmp');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'fake-forge.js');
const IDENT = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

function fakeForge() {
  const bin = tmpDir('stf-forge-bin-');
  const log = path.join(bin, 'calls.jsonl');
  for (const t of ['gh', 'glab']) {
    const p = path.join(bin, t);
    fs.writeFileSync(p, `#!/bin/sh\nexec node ${JSON.stringify(FIXTURE)} ${t} "$@"\n`, { mode: 0o755 });
  }
  const env = (extra = {}) => ({ ...process.env, ...IDENT, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_FORGE_LOG: log, ...extra });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const reset = () => { try { fs.unlinkSync(log); } catch { /* none */ } };
  return { bin, log, env, calls, reset };
}

const git = (cwd, args, env) => execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, ...IDENT, ...(env || {}) } }).toString();

function gitProject({ commit = true, files = { 'README.md': '# app\n' }, name = 'my-app' } = {}) {
  const root = path.join(tmpDir('stf-repo-'), name);
  fs.mkdirSync(root, { recursive: true });
  git(root, ['init', '-q', '-b', 'main']);
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); }
  if (commit) { git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'first']); }
  return root;
}

// A push to `url` goes to a fresh local bare repository (git's own URL rewriting). → the bare repository's path.
function remoteFor(root, url) {
  const bare = tmpDir('stf-bare-');
  git(bare, ['init', '-q', '--bare', '-b', 'main']);
  git(root, ['config', `url.${bare}.insteadOf`, url]);
  return bare;
}

module.exports = { fakeForge, gitProject, remoteFor, git, IDENT };
