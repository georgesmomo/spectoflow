'use strict';
/*
 * Finding a program on this machine, without a shell (D98c). Used by the command catalog (which installer is here?), the terminal launcher
 * (which terminal emulator?), the connection probes and the command runner.
 *
 * `augmentedEnv` adds the folders a user-level `npm install -g --prefix ~/.local` puts programs in, which a desktop session often does not
 * have on its PATH yet — the catalog offers that install when the global one is refused (EACCES), so what it installs must be found afterwards.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PATH_KEY = (env, platform) => (platform === 'win32' ? Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path' : 'PATH');
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isExec = (p, platform) => { if (!isFile(p)) return false; if (platform === 'win32') return true; try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };

// Folders a user-level install lands in (only those that exist).
function userBinDirs({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const dirs = platform === 'win32' ? [env.APPDATA && path.join(env.APPDATA, 'npm')] : [path.join(home, '.local', 'bin')];
  return dirs.filter((d) => d && fs.existsSync(d));
}

function augmentedEnv(env = process.env, opts = {}) {
  const platform = opts.platform || process.platform;
  const key = PATH_KEY(env, platform);
  const sep = platform === 'win32' ? ';' : ':';
  const have = String(env[key] || '').split(sep).filter(Boolean);
  const extra = userBinDirs({ ...opts, platform, env }).filter((d) => !have.includes(d));
  return { ...env, [key]: have.concat(extra).join(sep) };
}

// → the absolute path of `name`, or null. A name with a separator is taken as a path.
function find(name, { env = process.env, platform = process.platform, home } = {}) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return null;
  if (/[\\/]/.test(name)) return isExec(name, platform) ? path.resolve(name) : null;
  const e = augmentedEnv(env, { platform, home });
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? [''].concat(String(e.PATHEXT || e.Pathext || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)) : [''];
  for (const dir of String(e[PATH_KEY(e, platform)] || '').split(sep).filter(Boolean)) {
    for (const x of exts) { const p = path.join(dir, name + x); if (isExec(p, platform)) return p; }
  }
  return null;
}

module.exports = { find, augmentedEnv, userBinDirs };
