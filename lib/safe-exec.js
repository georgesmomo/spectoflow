'use strict';
/*
 * Running a program for the repository, CI and secret features (D100a): never through a shell, always with a timeout, with the folders a
 * user-level install lands in on the PATH (lib/which.js), and with every prompt switched off (a hub has no terminal to answer on: `git`
 * and `gh` would wait for ever). Optional `input` is written to the program's STDIN — how a secret reaches `gh secret set` without ever
 * being an argument (an argument shows in `ps`). → { code, stdout, stderr, notFound, timedOut }. Never throws.
 *
 * Every consumer takes `exec` as an option, so the tests answer with canned output or with fake `gh` / `glab` programs on a PATH.
 */
const cp = require('child_process');
const which = require('./which');

const CAP = 40000;

function defaultExec(bin, args, { cwd, env = process.env, timeoutMs = 60 * 1000, input, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false, timedOut = false, child;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: null, stdout: out, stderr: err, notFound: false, timedOut, ...r }); };
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } finish({}); }, timeoutMs);
    if (timer.unref) timer.unref();
    const childEnv = { ...which.augmentedEnv(env, { platform }), NO_COLOR: '1', FORCE_COLOR: '0', GH_PROMPT_DISABLED: '1', GLAB_NO_PROMPT: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_NO_UPDATE_NOTIFIER: '1', TERM: 'dumb' };
    try {
      child = cp.spawn(bin, args, { cwd, env: childEnv, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { return finish({ notFound: e.code === 'ENOENT', stderr: e.message }); }
    child.stdout.on('data', (d) => { out = (out + d).slice(-CAP); });
    child.stderr.on('data', (d) => { err = (err + d).slice(-CAP); });
    child.once('error', (e) => finish({ notFound: e.code === 'ENOENT', stderr: e.message }));
    child.once('close', (code) => finish({ code }));
    if (input != null && child.stdin) {
      child.stdin.on('error', () => { /* the program exited before reading all of it: its exit code says what happened */ });
      child.stdin.end(input);
    }
  });
}

const clean = (s) => String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
// The last few lines of what a program printed, for an error message the person reads.
const tail = (r, n = 6) => `${clean(r.stderr)}\n${clean(r.stdout)}`.split('\n').map((l) => l.trim()).filter(Boolean).slice(-n).join('\n').slice(-600);

module.exports = { defaultExec, clean, tail };
