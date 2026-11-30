'use strict';
// Opening a terminal window and running with administrator rights (D98c) — with fakes only: no window opens, no pkexec / osascript runs.
const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const tl = require('../lib/terminal-launch');

const finder = (...have) => (n) => (have.includes(n) ? `/usr/bin/${n}` : null);
const DESKTOP = { DISPLAY: ':0' };
// The words that must travel as separate arguments, whatever they contain.
const NASTY = ['vercel', 'login', '--name', "o'brien; rm -rf ~", '$(id)', '`id`', 'a b', '"q"'];

test('Linux: the command words are positional parameters of a FIXED wrapper — nothing is interpolated into a shell string', () => {
  const p = tl.terminalPlan({ argv: NASTY, cwd: '/proj dir', platform: 'linux', find: finder('gnome-terminal', 'xterm'), env: DESKTOP });
  assert.strictEqual(p.ok, true);
  const gnome = p.candidates[0];
  assert.strictEqual(gnome.bin, 'gnome-terminal');
  assert.deepStrictEqual(gnome.args, ['--working-directory=/proj dir', '--', 'sh', '-c', tl.WRAPPER, 'sh', ...NASTY]);
  // the wrapper is a constant: it contains none of the words
  for (const w of NASTY.slice(2)) assert.ok(!tl.WRAPPER.includes(w), w);
  assert.match(tl.WRAPPER, /"\$@"; c=\$\?/); // runs its positional parameters, keeps the real exit code
  assert.deepStrictEqual(p.candidates[1].args, ['-e', 'sh', '-c', tl.WRAPPER, 'sh', ...NASTY]); // xterm
});

test('Linux: gnome-terminal, x-terminal-emulator, xterm, then konsole last; only what is installed; nothing without a desktop', () => {
  const all = tl.terminalPlan({ argv: ['a'], cwd: '/p', platform: 'linux', find: finder('konsole', 'xterm', 'x-terminal-emulator', 'gnome-terminal'), env: DESKTOP });
  assert.deepStrictEqual(all.candidates.map((c) => c.bin), ['gnome-terminal', 'x-terminal-emulator', 'xterm', 'konsole']);
  assert.deepStrictEqual(all.candidates[3].args.slice(0, 3), ['--workdir', '/p', '-e']);
  const none = tl.terminalPlan({ argv: ['a'], cwd: '/p', platform: 'linux', find: finder(), env: DESKTOP });
  assert.strictEqual(none.ok, false); assert.strictEqual(none.code, 'no-terminal');
  const headless = tl.terminalPlan({ argv: ['a'], cwd: '/p', platform: 'linux', find: finder('xterm'), env: {} });
  assert.strictEqual(headless.ok, false); assert.strictEqual(headless.code, 'no-display');
  assert.strictEqual(tl.terminalPlan({ argv: ['a'], cwd: '/p', platform: 'linux', find: finder('xterm'), env: { WAYLAND_DISPLAY: 'wayland-0' } }).ok, true);
});

test('macOS: osascript with a fixed script; the folder and the words are its argv (data), quoted by AppleScript itself', () => {
  const p = tl.terminalPlan({ argv: NASTY, cwd: "/Users/o'b/proj", platform: 'darwin', find: finder() });
  assert.strictEqual(p.ok, true);
  const c = p.candidates[0];
  assert.strictEqual(c.bin, 'osascript');
  const scriptLines = c.args.filter((a, i) => c.args[i - 1] === '-e');
  assert.deepStrictEqual(scriptLines, tl.MAC_TERMINAL);
  assert.deepStrictEqual(c.args.slice(tl.MAC_TERMINAL.length * 2), ["/Users/o'b/proj", ...NASTY]);
  assert.ok(tl.MAC_TERMINAL.some((l) => /quoted form of/.test(l)));
  for (const w of NASTY) assert.ok(!tl.MAC_TERMINAL.join('\n').includes(w.slice(0, 6)) || w.length < 4, `the script does not contain ${w}`);
});

test('Windows: wt / cmd /k, words with a character cmd.exe or Windows Terminal reads as syntax are REFUSED (";" first)', () => {
  const ok = tl.terminalPlan({ argv: ['vercel', 'login'], cwd: 'C:\\proj', platform: 'win32', find: finder('wt') });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.candidates[0], { name: 'Windows Terminal', bin: 'wt', args: ['new-tab', '-d', 'C:\\proj', 'cmd', '/k', 'vercel', 'login'] });
  assert.strictEqual(ok.candidates[1].bin, 'cmd');
  assert.deepStrictEqual(ok.candidates[1].args.slice(0, 7), ['/c', 'start', '', '/d', 'C:\\proj', 'cmd', '/k']);
  for (const bad of ['a;b', 'a&b', 'a|b', 'a<b', 'a>b', 'a^b', '%PATH%', 'a"b', 'a`b', 'a\nb']) {
    const r = tl.terminalPlan({ argv: ['x', bad], cwd: 'C:\\p', platform: 'win32', find: finder('wt') });
    assert.strictEqual(r.ok, false, JSON.stringify(bad)); assert.ok(['unsafe-argument', 'bad-argv'].includes(r.code));
  }
  assert.strictEqual(tl.terminalPlan({ argv: ['x'], cwd: 'C:\\p;q', platform: 'win32', find: finder() }).ok, false, 'the folder too');
  assert.strictEqual(tl.terminalPlan({ argv: ['x'], cwd: 'C:\\p', platform: 'win32', find: finder() }).candidates.length, 1, 'cmd only without wt');
});

test('an empty or malformed command is refused on every platform', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const argv of [[], null, 'ls', [''], ['a', 7], ['a\0b'], ['a\nb']]) {
      assert.strictEqual(tl.terminalPlan({ argv, cwd: '/p', platform, find: finder('xterm'), env: DESKTOP }).ok, false, `${platform} ${JSON.stringify(argv)}`);
      assert.strictEqual(tl.adminPlan({ argv, platform, find: finder('pkexec', 'x') }).ok, false);
    }
  }
});

test('administrator rights: pkexec with an absolute program on Linux, osascript on macOS, none on Windows', () => {
  const l = tl.adminPlan({ argv: ['apt-get', 'install', '-y', 'gh'], platform: 'linux', find: finder('pkexec', 'apt-get') });
  assert.deepStrictEqual(l, { ok: true, bin: '/usr/bin/pkexec', args: ['--disable-internal-agent', '/usr/bin/apt-get', 'install', '-y', 'gh'] });
  assert.strictEqual(tl.adminPlan({ argv: ['apt-get'], platform: 'linux', find: finder('apt-get') }).code, 'no-pkexec');
  assert.strictEqual(tl.adminPlan({ argv: ['apt-get'], platform: 'linux', find: finder('pkexec') }).code, 'no-program');
  const m = tl.adminPlan({ argv: ['brew', 'install', "x'y"], platform: 'darwin', find: finder() });
  assert.strictEqual(m.bin, 'osascript');
  assert.deepStrictEqual(m.args.slice(tl.MAC_ADMIN.length * 2), ['brew', 'install', "x'y"]);
  assert.ok(tl.MAC_ADMIN.some((l) => /administrator privileges/.test(l)) && tl.MAC_ADMIN.some((l) => /quoted form of/.test(l)));
  assert.strictEqual(tl.adminPlan({ argv: ['x'], platform: 'win32', find: finder() }).code, 'windows-admin');
});

// A fake spawn: records what it was asked, answers with 'spawn' or 'error'.
function fakeSpawn(failing = []) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    calls.push({ bin, args, opts });
    const c = new EventEmitter(); c.unref = () => {};
    setImmediate(() => (failing.includes(bin) ? c.emit('error', Object.assign(new Error('nope'), { code: 'ENOENT' })) : c.emit('spawn')));
    return c;
  };
  return { spawn, calls };
}

test('launch: starts the first terminal that starts, detached with no stdio, and falls through an ENOENT', async () => {
  const f = fakeSpawn(['gnome-terminal']);
  const r = await tl.launch({ argv: ['gh', 'auth', 'login'], cwd: '/p', platform: 'linux', find: finder('gnome-terminal', 'xterm'), env: DESKTOP, spawn: f.spawn });
  assert.deepStrictEqual(r, { ok: true, terminal: 'xterm' });
  assert.deepStrictEqual(f.calls.map((c) => c.bin), ['gnome-terminal', 'xterm']);
  assert.strictEqual(f.calls[1].opts.detached, true); assert.strictEqual(f.calls[1].opts.stdio, 'ignore'); assert.strictEqual(f.calls[1].opts.cwd, '/p');
  const g = fakeSpawn(['xterm']);
  const bad = await tl.launch({ argv: ['a'], cwd: '/p', platform: 'linux', find: finder('xterm'), env: DESKTOP, spawn: g.spawn });
  assert.strictEqual(bad.ok, false); assert.strictEqual(bad.code, 'no-terminal');
  const h = fakeSpawn();
  assert.strictEqual((await tl.launch({ argv: ['a;b'], cwd: 'C:\\p', platform: 'win32', find: finder('wt'), spawn: h.spawn })).code, 'unsafe-argument');
  assert.strictEqual(h.calls.length, 0, 'nothing was started for a refused command');
});
