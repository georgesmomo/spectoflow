'use strict';
// A fake `gh` / `glab` for the tests of the repository, CI and secret features (D100a). Started as `node fake-forge.js <gh|glab> <args…>` by the
// two one-line shell shims test/helpers/fake-forge.js writes into a folder that goes first on the PATH. It answers like the real tools do for
// the few commands spectoflow runs, and records every call (arguments AND stdin, in a test folder) so a test can say what reached the tool.
//
// Environment (set by the test): FAKE_FORGE_LOG (the JSON-lines file), FAKE_FORGE_AUTH=none (signed out), FAKE_FORGE_FAIL=create|secret,
// FAKE_FORGE_ECHO=1 (a failing `secret set` echoes the value it was given, to test the scrubbing), FAKE_GLAB_REMOTE=0 (glab does not add the remote).
const fs = require('fs');
const { execFileSync } = require('child_process');

const tool = process.argv[2];
const args = process.argv.slice(3);
const env = process.env;
const log = (extra) => { if (env.FAKE_FORGE_LOG) fs.appendFileSync(env.FAKE_FORGE_LOG, JSON.stringify({ tool, args, cwd: process.cwd(), ...extra }) + '\n'); };
const readStdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const out = (s) => process.stdout.write(s + '\n');
const err = (s) => process.stderr.write(s + '\n');
const git = (a) => execFileSync('git', a, { stdio: 'pipe' });
const signedOut = env.FAKE_FORGE_AUTH === 'none';
const line = args.join(' ');

if (args[0] === '--version') { log({}); out(tool === 'gh' ? 'gh version 2.80.0 (fake)' : 'glab 1.40.0 (fake)'); process.exit(0); }

if (tool === 'gh' && line.startsWith('auth status')) {
  log({});
  if (signedOut) { err('You are not logged into any GitHub hosts. To log in, run: gh auth login'); process.exit(1); }
  out(JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, host: 'github.com', login: 'octocat' }] } }));
  process.exit(0);
}
if (tool === 'glab' && line.startsWith('auth status')) {
  log({});
  if (signedOut) { err('x No token provided'); process.exit(1); }
  err('gitlab.com\n  ✓ Logged in to gitlab.com as tanuki (/home/u/.config/glab-cli/config.yml)');
  process.exit(0);
}

if (tool === 'gh' && args[0] === 'repo' && args[1] === 'create') {
  log({});
  if (env.FAKE_FORGE_FAIL === 'create') { err('GraphQL: Name already exists on this account (createRepository)'); process.exit(1); }
  const name = args[2];
  git(['remote', 'add', 'origin', `https://github.com/octocat/${name}.git`]);
  if (args.includes('--push')) {
    try { git(['push', '--set-upstream', 'origin', 'HEAD']); } catch (e) { err('failed to push: ' + String(e.stderr || e.message).slice(-200)); process.exit(1); }
  }
  out(`https://github.com/octocat/${name}`);
  process.exit(0);
}
if (tool === 'glab' && args[0] === 'repo' && args[1] === 'create') {
  log({});
  if (env.FAKE_FORGE_FAIL === 'create') { err('x 400 Bad request - name has already been taken'); process.exit(1); }
  const name = args[2];
  if (env.FAKE_GLAB_REMOTE !== '0') git(['remote', 'add', 'origin', `https://gitlab.com/tanuki/${name}.git`]);
  out(`✓ Created repository tanuki/${name} on GitLab: https://gitlab.com/tanuki/${name}`);
  process.exit(0);
}

if ((tool === 'gh' && args[0] === 'secret' && args[1] === 'set') || (tool === 'glab' && args[0] === 'variable' && args[1] === 'set')) {
  const stdin = readStdin();
  log({ stdin });
  if (env.FAKE_FORGE_FAIL === 'secret') {
    err(env.FAKE_FORGE_ECHO === '1' ? `HTTP 422: could not store "${stdin}" (and ${stdin.split('\n')[0]})` : 'HTTP 403: Resource not accessible by integration');
    process.exit(1);
  }
  out(tool === 'gh' ? `✓ Set Actions secret ${args[2]} for octocat/app` : `✓ Created variable ${args[2]} for tanuki/app`);
  process.exit(0);
}

log({ unknown: true });
err(`fake ${tool}: unknown command: ${line}`);
process.exit(2);
