'use strict';
/*
 * Open a terminal window with a command in it, and run a command with administrator rights (D98c). For a person who is not at ease with a
 * command line: a login that asks questions, a command that failed for lack of rights.
 *
 * Nothing is interpolated into a shell string. The command's words travel as separate arguments of the program that opens the window:
 *   Linux    gnome-terminal / x-terminal-emulator / xterm / konsole  →  sh -c '<fixed wrapper>' sh <word> <word> …
 *            (the wrapper runs "$@", says the exit code and waits for Enter, so the window does not vanish with the answer in it)
 *   macOS    osascript with a FIXED script; the words are the script's `argv` (data), each one passed through AppleScript's `quoted form of`
 *   Windows  wt new-tab / cmd /c start … cmd /k <words> — words with a character cmd.exe or Windows Terminal would read as syntax are REFUSED
 * Administrator rights: Linux `pkexec --disable-internal-agent <absolute program> <words>`, macOS `osascript … with administrator privileges`
 * (quoted form again); Windows has no such button — the card tells the person to open an administrator terminal themselves.
 *
 * Everything that touches the machine is injected (`find`, `spawn`, `platform`, `env`), so the tests drive fakes: no window opens, no
 * `pkexec` runs.
 */
const cp = require('child_process');
const which = require('./which');

// Run "$@", keep the exit code, say it, wait for Enter. A fixed string: the command's words are NOT part of it.
const WRAPPER = '"$@"; c=$?; echo; echo "exit $c"; printf "Press Enter to close… "; read _';

// macOS: the words are `argv` of a fixed script. item 1 is the folder, the rest the command.
const MAC_TERMINAL = [
  'on run argv',
  'set theCmd to "cd " & quoted form of (item 1 of argv) & " && "',
  'repeat with i from 2 to (count of argv)',
  'set theCmd to theCmd & quoted form of (item i of argv) & " "',
  'end repeat',
  'tell application "Terminal"',
  'activate',
  'do script theCmd',
  'end tell',
  'end run',
];
const MAC_ADMIN = [
  'on run argv',
  'set theCmd to ""',
  'repeat with a in argv',
  'set theCmd to theCmd & quoted form of (a as text) & " "',
  'end repeat',
  'do shell script theCmd with administrator privileges',
  'end run',
];
const osa = (lines, args) => ({ bin: 'osascript', args: [...lines.flatMap((l) => ['-e', l]), ...args] });

// Characters cmd.exe / Windows Terminal read as syntax (`;` splits wt's commands, `&|<>^%"` are cmd's).
const WIN_UNSAFE = /[;&|<>^%"`\r\n\0]/;

// → { ok: true, candidates: [{ name, bin, args }] } | { ok: false, code, message }. The first candidate is tried first.
function terminalPlan({ argv, cwd, platform = process.platform, find = which.find, env = process.env }) {
  if (!Array.isArray(argv) || !argv.length || !argv.every((w) => typeof w === 'string' && w && !/[\0\r\n]/.test(w))) return { ok: false, code: 'bad-argv', message: 'Nothing to run.' };
  if (platform === 'darwin') {
    const c = osa(MAC_TERMINAL, [cwd, ...argv]);
    return { ok: true, candidates: [{ name: 'Terminal', ...c }] };
  }
  if (platform === 'win32') {
    if ([cwd, ...argv].some((w) => WIN_UNSAFE.test(w))) return { ok: false, code: 'unsafe-argument', message: 'This command has a character Windows would read as syntax: copy it and run it yourself.' };
    const out = [];
    if (find('wt')) out.push({ name: 'Windows Terminal', bin: 'wt', args: ['new-tab', '-d', cwd, 'cmd', '/k', ...argv] });
    out.push({ name: 'Command Prompt', bin: 'cmd', args: ['/c', 'start', '', '/d', cwd, 'cmd', '/k', ...argv] });
    return { ok: true, candidates: out };
  }
  // Linux and the other unixes: a desktop session is needed to open a window at all.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return { ok: false, code: 'no-display', message: 'There is no desktop session here to open a terminal window in: run the command in a terminal yourself.' };
  const tail = ['sh', '-c', WRAPPER, 'sh', ...argv];
  const out = [];
  if (find('gnome-terminal')) out.push({ name: 'gnome-terminal', bin: 'gnome-terminal', args: [`--working-directory=${cwd}`, '--', ...tail] });
  if (find('x-terminal-emulator')) out.push({ name: 'x-terminal-emulator', bin: 'x-terminal-emulator', args: ['-e', ...tail] });
  if (find('xterm')) out.push({ name: 'xterm', bin: 'xterm', args: ['-e', ...tail] });
  if (find('konsole')) out.push({ name: 'konsole', bin: 'konsole', args: ['--workdir', cwd, '-e', ...tail] });
  if (!out.length) return { ok: false, code: 'no-terminal', message: 'No terminal program was found (gnome-terminal, konsole, xterm…): run the command in a terminal yourself.' };
  return { ok: true, candidates: out };
}

// → { ok: true, bin, args } | { ok: false, code, message }: the same command with administrator rights.
function adminPlan({ argv, platform = process.platform, find = which.find }) {
  if (!Array.isArray(argv) || !argv.length || !argv.every((w) => typeof w === 'string' && w && !/[\0\r\n]/.test(w))) return { ok: false, code: 'bad-argv', message: 'Nothing to run.' };
  if (platform === 'darwin') return { ok: true, ...osa(MAC_ADMIN, argv) };
  if (platform === 'win32') return { ok: false, code: 'windows-admin', message: 'Open a terminal as administrator (right-click → Run as administrator) and paste the command there.' };
  const pk = find('pkexec');
  if (!pk) return { ok: false, code: 'no-pkexec', message: 'This computer has no pkexec (polkit): open a terminal and run the command with sudo.' };
  const prog = find(argv[0]);
  if (!prog) return { ok: false, code: 'no-program', message: `${argv[0]} was not found on this computer.` };
  return { ok: true, bin: pk, args: ['--disable-internal-agent', prog, ...argv.slice(1)] };
}

// Starts the first candidate that starts. A program that is not there (ENOENT) → the next one.
function tryStart(cand, { cwd, env, spawn }) {
  return new Promise((resolve) => {
    let child, settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    try { child = spawn(cand.bin, cand.args, { cwd, env, detached: true, stdio: 'ignore', windowsHide: false }); } catch (e) { return done({ ok: false, error: e.message }); }
    child.once('error', (e) => done({ ok: false, error: e.code || e.message }));
    child.once('spawn', () => { try { child.unref(); } catch { /* gone */ } done({ ok: true }); });
    // A fake without a 'spawn' event (older Node, test double): assume it started if nothing failed at once.
    setTimeout(() => done({ ok: true }), 400).unref();
  });
}

async function launch({ argv, cwd, platform = process.platform, find = which.find, env = process.env, spawn = cp.spawn }) {
  const plan = terminalPlan({ argv, cwd, platform, find, env });
  if (!plan.ok) return plan;
  for (const cand of plan.candidates) {
    const r = await tryStart(cand, { cwd, env, spawn });
    if (r.ok) return { ok: true, terminal: cand.name };
  }
  return { ok: false, code: 'no-terminal', message: 'No terminal window could be opened: run the command in a terminal yourself.' };
}

module.exports = { terminalPlan, adminPlan, launch, WRAPPER, MAC_TERMINAL, MAC_ADMIN, WIN_UNSAFE };
