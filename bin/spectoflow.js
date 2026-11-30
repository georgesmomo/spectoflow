#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const readline = require('readline');
const { spawn } = require('child_process');
const store = require('../lib/store');
const adapters = require('../lib/adapters');
const detect = require('../lib/detect');
const ownership = require('../lib/ownership');
const manifest = require('../lib/manifest');
const registry = require('../lib/registry');
const workspace = require('../lib/workspace');
const initLib = require('../lib/init');
const globalConfig = require('../lib/global-config');
const mcp = require('../lib/mcp');
const { startRun } = require('../lib/dashboard/runner');
const { buildCustomizePrompt } = require('../lib/customize-prompts');

const KIT = path.resolve(__dirname, '..');
const TPL = path.join(KIT, 'templates');
const VERSION = require('../package.json').version;
const argv = process.argv.slice(2);
const cmd = argv[0] || 'help';
// `--name=value` flag reader — joins remaining `=`-split parts back (a URL's own query string may
// contain one), returns undefined when absent so callers can tell "not passed" from an empty string.
const flag = (name) => (argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=').slice(1).join('=') || undefined;

// Tiny ANSI colouriser — no dependency; disabled when not a TTY or NO_COLOR is set.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { g: paint('32'), cy: paint('36'), b: paint('34'), y: paint('33'), dim: paint('2'), bold: paint('1'), amber: paint('38;5;179'), white: paint('97') };

// ---- branding ---------------------------------------------------------------
// Shared ASCII brand (white hexagon + amber wordmark) lives in lib/brand.js so the CLI and the
// postinstall welcome render the exact same art.
const brand = require('../lib/brand');
const logo = () => brand.logo(c, VERSION);        // white hexagon + centered amber wordmark (init/update)
const wordmark = () => brand.wordmark(c, VERSION); // amber wordmark alone (help + explore)
const brandLine = () => `${c.amber('spectoflow')} ${c.dim('v' + VERSION)}`;

// ---- framework introspection (list agents / skills / workflow) --------------
// Read from the project's .spectoflow when present, else the bundled kit — so `list` works anywhere.
function frameworkSource() {
  const local = path.resolve('.spectoflow');
  return fs.existsSync(local) ? { dir: local, scope: 'project' } : { dir: TPL, scope: 'kit' };
}
// Tiny frontmatter reader — a few scalar keys, no YAML dependency.
function frontmatter(file) {
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  const m = txt.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split('\n')) {
    const mm = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (mm) out[mm[1]] = mm[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}
function listAgents(dir) {
  const d = path.join(dir, 'agents');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.md')).map((f) => {
    const fm = frontmatter(path.join(d, f));
    return { name: fm.name || f.replace(/\.md$/, ''), capability: fm.capability || '', description: fm.description || '' };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function listSkills(dir) {
  const d = path.join(dir, 'skills');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => {
    const fm = frontmatter(path.join(d, e.name, 'SKILL.md'));
    return { name: fm.name || e.name, capability: fm.capability || '', description: fm.description || '' };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function readWorkflowSteps(dir) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(dir, 'workflow.md'), 'utf8'); } catch { return []; }
  return txt.split('\n').map((l) => l.match(/^- \[([ xX])\]\s+(.+?)\s*(\{.*\})?\s*$/))
    .filter(Boolean).map((m) => ({ on: m[1].toLowerCase() === 'x', name: m[2] }));
}

// ---- dashboard port + running-state probe ------------------------------------
// Precedence: --port=NNNN > SPECTOFLOW_PORT env > the workspace's own port (matches
// lib/dashboard/hub-server.js).
function resolvePort(args) {
  const arg = (args.find((a) => a.startsWith('--port=')) || '').split('=')[1];
  if (arg) return Number(arg);
  if (process.env.SPECTOFLOW_PORT) return Number(process.env.SPECTOFLOW_PORT);
  try { return workspace.settings().port; } catch { return 4319; }
}

// Native http probe, ~500ms timeout, never throws — resolves true/false.
function probeDashboard(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const req = http.get({ host: 'localhost', port, path: '/api/project', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode < 500);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function init() {
  const target = path.resolve(argv[1] && !argv[1].startsWith('--') ? argv[1] : '.');
  const agentsArg = (argv.find((a) => a.startsWith('--agent=')) || '').split('=')[1];
  const profile = flag('profile');
  const extra = (flag('modules') || '').split(',').map((m) => m.trim()).filter(Boolean);
  let r;
  try { r = initLib.runInit({ target, templatesDir: TPL, version: VERSION, agentsArg, profile, modules: extra, commit: !argv.includes('--no-commit') }); }
  catch (e) { return fail(e.message); }
  console.log(logo());
  console.log(`${c.g('✓')} installed in ${c.bold(r.target)}`);
  console.log(`  ${c.dim('.spectoflow/')}   framework — brain, workflow, agents, skills, policy, config ${c.dim(`(${r.install.profile}: ${r.install.files} files, ${(r.install.bytes / 1024).toFixed(0)} KB)`)}`);
  console.log(`  ${c.dim('specs/ plans/')}  markdown artifacts (your source of truth)`);
  r.written.forEach((w) => console.log(`  ${c.cy('+')} ${w}`));
  r.notes.forEach((n) => console.log(`  ${c.y('!')} ${c.dim(n)}`));
  const port = resolvePort(argv);
  console.log(`\n${c.bold('Next')}`);
  console.log(`  ${c.dim('1)')} Open your agent here — or just say what you want to build.`);
  console.log(`  ${c.dim('2)')} ${c.g('spectoflow dashboard')}  ${c.dim('→ http://localhost:' + port)}`);
  console.log(`  ${c.dim('3)')} ${c.g('spectoflow list')}       ${c.dim('see the agents, skills & workflow you got')}`);
  console.log('');
}

// ---- modules: list / add / remove ---------------------------------------------------------------------------
function projectOrFail() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow'))) { fail('No spectoflow project here. Run: spectoflow init'); return null; }
  return root;
}
function modulesCmd() {
  const root = projectOrFail(); if (!root) return;
  const m = require('../lib/modules').list(root, TPL);
  console.log(wordmark());
  console.log(`  ${c.bold('profile')} ${m.profile}${m.legacy ? c.dim(' (no profile in config.json — everything is installed)') : ''}\n`);
  for (const x of m.modules) {
    const mark = x.installed ? c.g('●') : c.dim('○');
    console.log(`  ${mark} ${c.bold(x.name.padEnd(14))} ${c.dim(String(x.files).padStart(2) + ' files')}  ${x.description}`);
  }
  console.log(`\n  ${c.g('spectoflow add <module>')}   ${c.g('spectoflow remove <module>')}   ${c.dim('(remove keeps any file you modified)')}\n`);
}
function moduleChange(kind) {
  const root = projectOrFail(); if (!root) return;
  const names = argv.slice(1).filter((a) => !a.startsWith('-'));
  if (!names.length) return fail(`Usage: spectoflow ${kind} <module> [<module>…] — see: spectoflow modules`);
  const lib = require('../lib/modules');
  for (const name of names) {
    let r;
    try { r = lib[kind](root, TPL, name); } catch (e) { return fail(e.message); }
    if (kind === 'add') {
      console.log(`${c.g('✓')} ${r.already ? `${name} was already installed` : `added ${c.bold(name)}`}${r.created.length ? c.dim(` — ${r.created.length} file(s) created`) : ''}`);
      r.kept.forEach((f) => console.log(`  ${c.y('!')} ${c.dim(`${f} differs from the kit — kept as yours`)}`));
      if (r.enabledSteps.length) console.log(`  ${c.cy('+')} ${c.dim('workflow step(s) switched on: ' + r.enabledSteps.join(', '))}`);
    } else {
      console.log(`${c.g('✓')} ${r.already ? `${name} was not installed` : `removed ${c.bold(name)}`}${r.removed.length ? c.dim(` — ${r.removed.length} file(s) deleted`) : ''}`);
      r.kept.forEach((f) => console.log(`  ${c.y('!')} ${c.dim(`${f} kept — you modified it, delete it yourself when ready`)}`));
      if (r.disabledSteps.length) console.log(`  ${c.y('!')} ${c.dim('workflow step(s) switched off (they need this module): ' + r.disabledSteps.join(', '))}`);
    }
    r.notes.forEach((n) => console.log(`  ${c.dim('·')} ${c.dim(n)}`));
  }
}

async function update() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow'))) {
    return console.log('No spectoflow project here. Run: spectoflow init');
  }
  const dryRun = argv.includes('--dry-run');
  const force = argv.includes('--force') || argv.includes('-f');
  const r = require('../lib/update').runUpdate({ projectRoot: root, templatesDir: TPL, version: VERSION, dryRun, force });

  const from = r.fromVersion || 'unknown';
  const changed = r.refreshed.length + r.created.length + r.adopted.length + r.newSidecar.length + r.forced.length + r.removed.length + r.migration.movedViews.length + r.pointers.appended.length + r.pointers.repointed.length + r.pointers.refreshed.length + r.commands.created.length + r.commands.refreshed.length + r.prefsMoved.length + r.migration.gitignoreAdded.length + (r.commands.alias ? 1 : 0) + r.migration.repointedUserFiles.length + (r.migration.renamedBrain ? 1 : 0);
  const row = (sym, label, list, painter, note) => {
    if (!list.length) return;
    const n = c.dim(String(list.length).padStart(2));
    const detail = note ? c.dim(note) : c.dim(list.slice(0, 6).join(', ') + (list.length > 6 ? ` +${list.length - 6} more` : ''));
    console.log(`  ${sym}  ${painter(label.padEnd(9))} ${n}   ${detail}`);
  };
  console.log(logo());
  console.log(`  ${c.bold('spectoflow update')}   ${c.dim(from)} ${c.amber('→')} ${c.bold(r.toVersion)}${dryRun ? c.dim('   (dry-run)') : ''}${force ? c.y('   (force)') : ''}`);
  console.log('');
  row(c.g('✓'), 'refreshed', r.refreshed, c.g);
  row(c.cy('+'), 'created', r.created, c.cy);
  row(c.b('~'), 'adopted', r.adopted, c.b);
  row(c.y('!'), 'forced', r.forced, c.y, 'overwrote a diverged file — its previous content is gone');
  row(c.y('!'), '.new', r.newSidecar, c.y, 'you edited these — new version saved as *.new, merge by hand (or re-run with --force)');
  row(c.dim('−'), 'removed', r.removed, c.dim, 'no longer part of the kit (the dashboard lives in the spectoflow package now)');
  row(c.y('!'), 'kept', r.kept, c.y, 'you modified these and they are no longer part of the kit — delete them yourself when ready');
  if (r.migration.renamedBrain) console.log(`  ${c.cy('→')}  ${c.cy('renamed'.padEnd(9))} ${c.dim(' 1')}   ${c.dim('.spectoflow/AGENTS.md → .spectoflow/SPECTOFLOW.md (the brain; your edits, if any, came along)')}`);
  row(c.cy('→'), 'repointed', [...r.pointers.repointed, ...r.migration.repointedUserFiles.map((f) => '.spectoflow/' + f)], c.cy, null);
  row(c.cy('→'), 'prefs', r.prefsMoved, c.cy, `${r.prefsMoved.join(', ')} moved out of config.json to your dashboard workspace (per-viewer preferences)`);
  row(c.cy('+'), 'ignored', r.migration.gitignoreAdded, c.cy, `${r.migration.gitignoreAdded.join(', ')} added to .gitignore (volatile, machine-local state)`);
  row(c.cy('~'), 'commands', [...r.commands.created.map((f) => f + ' (new)'), ...r.commands.refreshed], c.cy, null);
  if (r.commands.alias) console.log(`  ${c.cy('→')}  ${c.cy('alias'.padEnd(9))}      ${c.dim('.claude/commands/spectoflow.md is now an alias of /sf')}`);
  row(c.cy('~'), 'pointers', r.pointers.refreshed, c.cy, 'the spectoflow section of these files now lists the five commands');
  row(c.cy('+'), 'linked', r.pointers.appended, c.cy, `${r.pointers.appended.join(', ')} existed without a pointer — a spectoflow section was appended`);
  if (r.migration.movedViews.length) console.log(`  ${c.cy('→')}  ${c.cy('views'.padEnd(9))} ${c.dim(String(r.migration.movedViews.length).padStart(2))}   ${c.dim('custom views moved to .spectoflow/dashboards/')}`);
  r.migration.conflicts.forEach((f) => console.log(`  ${c.y('!')}  ${c.y('conflict'.padEnd(9))}      ${c.dim(`dashboards/${f} already exists — the old copy stays in dashboard/custom/ for you to merge`)}`));
  if (r.legacyLeftovers.length) console.log(`  ${c.y('!')}  ${c.dim('this project has no install manifest, so nothing was deleted. Safe to remove by hand: ' + r.legacyLeftovers.map((p) => '.spectoflow/' + p).join(', '))}`);
  if (r.unchanged.length) console.log(`  ${c.dim('·')}  ${c.dim('unchanged'.padEnd(9))} ${c.dim(String(r.unchanged.length).padStart(2))}`);
  console.log(`  ${c.dim('=')}  ${c.dim('preserved'.padEnd(9))}      ${c.dim('config.json · workflow.md · specs/ · plans/ · your custom agents & skills')}`);
  console.log('');
  if (dryRun) console.log(`  ${c.dim('(dry-run — nothing was written)')}`);
  else console.log(`  ${changed ? c.g('✓ Done') : c.dim('Already up to date')}${changed ? c.dim(` · ${changed} file(s) changed`) : ''}`);
  if (r.newSidecar.length && !dryRun) console.log(`  ${c.y('→')} ${c.dim(`${r.newSidecar.length} *.new file(s) to review and merge — or re-run: spectoflow update --force`)}`);
  console.log('');

  // A running hub has the OLD framework code loaded into memory (Node caches `require()`d modules
  // per project on first open) — new bytes on disk change nothing until that project's cached code
  // is invalidated. Do that via a surgical per-project reload so an update always actually takes
  // effect, without restarting the whole hub (which would disturb every other project open in it).
  if (!dryRun && changed) {
    const info = workspace.readLock();
    if (info && info.port && (await probeDashboard(info.port, 2000))) {
      const entry = registry.findByPath(root);
      if (entry) {
        try {
          const res = await fetch(`http://localhost:${info.port}/api/hub/reload/${entry.id}`, { method: 'POST' });
          const body = await res.json().catch(() => ({}));
          console.log(`  ${c.dim(body.reloaded
            ? 'Hub is running — reloaded this project (other open projects unaffected).'
            : 'Hub is running, but this project wasn\'t loaded in it yet — nothing to reload.')}`);
        } catch {
          console.log(`  ${c.y('!')} Hub is running on port ${info.port} but the reload request failed — restart it yourself if changes don't seem to take effect: ${c.g('spectoflow dashboard restart')}`);
        }
      }
    }
  }
}

// `spectoflow dashboard validate <file>` — the generate-dashboard skill's verification step (it used
// to require() a lib file vendored in the project; the validator lives in this package now).
function validateDashboardFile(file) {
  if (!file) { console.log('Usage: spectoflow dashboard validate <file.json>'); process.exitCode = 1; return; }
  let spec;
  try { spec = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); }
  catch (e) { console.log(`${c.y('invalid')} — cannot read/parse ${file}: ${e.message}`); process.exitCode = 1; return; }
  const r = require('../lib/custom-dashboard').validateSpec(spec);
  if (r.valid) { console.log(`${c.g('valid')} — ${spec.id} (${(spec.blocks || []).length} block(s))`); return; }
  console.log(`${c.y('invalid')} — ${file}`);
  (r.errors || []).forEach((e) => console.log(`  ${c.y('!')} ${e}`));
  process.exitCode = 1;
}

// `spectoflow dashboard init [--path <dir>] [--port N] [--name "…"] [--design <id>]` — create (or
// move) the dashboard workspace from the command line, mirroring what `startDashboard()` does lazily
// on first `spectoflow dashboard`, but explicit and inspectable.
function dashboardInit() {
  try {
    const r = workspace.init({ path: flag('path'), port: flag('port'), name: flag('name'), design: flag('design') });
    console.log(logo());
    console.log(`${c.g('✓')} dashboard workspace ${r.created ? 'created' : 'updated'} at ${c.bold(r.dir)}`);
    if (r.registryCarried) console.log(`  ${c.dim('your project list was carried over from the previous workspace')}`);
    const s = workspace.settings();
    console.log(`  ${c.dim('name')} ${s.name}   ${c.dim('port')} ${s.port}   ${c.dim('design')} ${s.design}`);
    console.log(`\n  start it:  ${c.g('spectoflow dashboard')}\n`);
  } catch (e) { console.log(`${c.y('!')} ${e.message}`); process.exitCode = 1; }
}

function isLocalUrl(u) { try { return ['localhost', '127.0.0.1', '::1'].includes(new URL(u).hostname); } catch { return true; } }
// The one-time question every dashboard-starting command answers before doing anything else: which
// dashboard should this project talk to? `--url` answers it without prompting. Otherwise, only when
// dashboard.url has never been set AND both stdin/stdout are a real TTY do we ask (Enter keeps the
// local default) — any non-interactive invocation (tests spawn with stdio:'pipe', CI, scripts) must
// never block waiting on stdin that will never arrive, so it silently keeps the local default instead.
// The answer (typed, defaulted, or flagged) is saved via globalConfig.set so it is asked at most once.
// Returns the resolved URL on success, or null on validation error (error message already printed).
async function resolveDashboardUrl() {
  const fromFlag = flag('url');
  if (fromFlag) {
    try {
      globalConfig.set('dashboard.url', fromFlag);
    } catch (e) {
      console.log(`${c.y('!')} ${e.message}`);
      process.exitCode = 1;
      return null;
    }
  }
  else if (globalConfig.get('dashboard.url').source === 'default') {
    let answer = '';
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      answer = await new Promise((r) => rl.question(`Dashboard URL [${globalConfig.get('dashboard.url').value}]: `, (a) => { rl.close(); r(a.trim()); }));
    }
    globalConfig.set('dashboard.url', answer || globalConfig.get('dashboard.url').value);
  }
  const url = globalConfig.get('dashboard.url').value;
  return url;
}

// THE launch command — routes the subcommands, then starts. Starting spawns the server DETACHED and
// hands the prompt straight back (no foreground blocking), then prints the commands to drive it.
async function dashboard() {
  const sub = argv[1];
  if (sub === 'init') return dashboardInit();
  if (sub === 'login') return dashboardLogin();
  if (sub === 'logout') return dashboardLogout();
  if (sub === 'publish') return dashboardPublish(true);
  if (sub === 'unpublish') return dashboardPublish(false);
  if (sub === 'stop') return stopDashboard();
  if (sub === 'status') return dashboardStatus();
  if (sub === 'restart') return restartDashboard();
  if (sub === 'create') return runCustomize('dashboard');
  if (sub === 'validate') return validateDashboardFile(argv[2]);
  return startDashboard();
}

// ---- online dashboard (C1): login / logout / publish / unpublish ----
// The machine token authenticates this machine to a hosted dashboard (server/). `login` checks it
// against POST /connector/whoami, stores it in the workspace's remote.json (0600) and points
// dashboard.url at the server; the hub — running or next started — opens the outbound connection.
async function fetchJSON(url, init = {}, timeoutMs = 10000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  let data = {}; try { data = await res.json(); } catch {}
  return { status: res.status, ok: res.ok, data };
}
// Best-effort call on the running local hub; null when no hub is up (the caller says "next start will").
async function hubCall(pathname, payload) {
  const info = workspace.readLock();
  if (!info || !info.port || !(await probeDashboard(info.port))) return null;
  try { return await fetchJSON(`http://localhost:${info.port}${pathname}`, payload === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); }
  catch { return null; }
}
function fail(msg) { console.log(`${c.y('!')} ${msg}`); process.exitCode = 1; }
async function dashboardLogin() {
  const url = flag('url'), token = flag('token'), transport = 'ws';
  if (!url || !token) { console.log(`Usage: spectoflow dashboard login --url=<https://…> --token=<spf_…> ${c.dim('[--name=<machine name>]')}`); process.exitCode = 1; return; }
  let base;
  try { base = new URL(url); if (!/^https?:$/.test(base.protocol)) throw new Error(); } catch { return fail('--url must be an http(s) URL, e.g. https://dashboard.example.com'); }
  // The machine token travels in the clear over http://: only this very machine (a local server) may use it.
  const host = base.hostname.replace(/^\[|\]$/g, '');
  if (base.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(host)) return fail('--url must be https:// — a machine token must not travel over plain http (http:// is only accepted for localhost).');
  const clean = base.toString().replace(/\/+$/, '');
  let who;
  try { who = await fetchJSON(`${clean}/connector/whoami`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }); }
  catch (e) { return fail(`could not reach ${clean} (${e.cause && e.cause.code ? e.cause.code : e.name === 'TimeoutError' ? 'timeout' : e.message})`); }
  if (who.status === 401) return fail(`${clean} rejected this token — create one on the server: node cli.js token create --name="${os.hostname()}"`);
  if (!who.ok) return fail(`${clean} answered HTTP ${who.status} — is that the spectoflow server?`);
  const machineName = flag('name') || os.hostname();
  workspace.migrateLegacyHome(); if (!workspace.exists()) workspace.init({});
  workspace.writeRemote({ url: clean, token, machineName, transport });
  globalConfig.set('dashboard.url', clean);
  console.log(`${c.g('✓')} logged in to ${c.bold(clean)} as ${c.bold(machineName)} ${c.dim(`(machine ${who.data.machineId || '?'}, ${transport})`)}`);
  const r = await hubCall('/api/hub/remote/reconnect', {});
  console.log(`  ${c.dim(r ? 'the running hub is connecting now' : 'the next `spectoflow dashboard` will connect')}`);
  console.log(`  publish a project from inside it:  ${c.g('spectoflow dashboard publish')}`);
}
async function dashboardLogout() {
  const had = workspace.clearRemote();
  globalConfig.set('dashboard.url', `http://localhost:${resolvePort(argv)}`);
  await hubCall('/api/hub/remote/reconnect', {});
  console.log(had ? `${c.g('✓')} logged out — this machine no longer connects to an online dashboard` : `${c.dim('○')} not logged in to any online dashboard`);
}
async function dashboardPublish(published) {
  let id = flag('id');
  if (!id) {
    const entry = registry.findByPath(process.cwd());
    if (!entry) return fail(`this folder isn't registered in the dashboard yet — run ${c.g('spectoflow dashboard')} here first, or pass --id=<id> (see ${c.g('spectoflow projects')})`);
    id = entry.id;
  }
  const meta = workspace.setPublished(id, published);
  if (!meta) return fail(`no project registered with id ${id}`);
  await hubCall(`/api/hub/projects/${encodeURIComponent(id)}/publish`, { published });
  if (!published) return console.log(`${c.g('✓')} ${id} is no longer published`);
  console.log(`${c.g('✓')} ${id} is published`);
  const remote = workspace.readRemote();
  if (remote) console.log(`  online: ${c.bold(remote.url)}`);
  else console.log(`  ${c.dim('not logged in yet —')} ${c.g('spectoflow dashboard login --url=… --token=…')}`);
}
// The one-line "online" status under the local one — used by `dashboard` and `dashboard status`.
async function printOnlineLine(port, running) {
  const remote = workspace.readRemote();
  if (remote) {
    let s = null;
    if (running) { try { s = (await fetchJSON(`http://localhost:${port}/api/hub/remote`)).data; } catch {} }
    if (s && s.connected) return console.log(`${c.g('●')} online → ${c.bold(remote.url)} ${c.dim(`(connected via ${s.transport}, machine "${remote.machineName}")`)}`);
    const why = !running ? 'hub not running' : s && s.lastError ? `not connected: ${s.lastError}` : 'connecting…';
    return console.log(`${c.dim('○')} online → ${c.bold(remote.url)} ${c.dim(`(${why})`)}`);
  }
  const url = globalConfig.get('dashboard.url').value;
  if (!isLocalUrl(url)) console.log(`${c.dim('○')} online → ${url} ${c.dim('— not logged in:')} ${c.g('spectoflow dashboard login --url=… --token=…')}`);
}

// ---- projects: the multi-project registry's CLI surface (the workspace's projects.json) ----
function projectsCmd() {
  const sub = argv[1];
  if (sub === 'remove') return projectsRemove(argv[2]);
  return projectsList();
}
function projectsList() {
  console.log(wordmark());
  const rows = registry.listProjects();
  if (!rows.length) {
    console.log(c.dim('  no projects registered yet — run `spectoflow dashboard` inside one'));
    return;
  }
  const w = Math.max(4, ...rows.map((r) => r.name.length));
  rows.forEach((r) => console.log(`  ${c.g(r.id)}  ${r.name.padEnd(w)}  ${c.dim(r.path)}`));
}
function projectsRemove(id) {
  if (!id) { console.log('Usage: spectoflow projects remove <id>'); return; }
  const ok = registry.removeProject(id);
  console.log(ok ? `${c.g('✓')} removed ${id}` : `${c.y('!')} no project registered with id ${id}`);
}

// ---- config: global settings (~/.spectoflow/config.json), editable from anywhere ----
function configCmd() {
  const sub = argv[1];
  try {
    if (sub === 'get') { if (!argv[2]) throw new Error('Usage: spectoflow config get <key>'); console.log(globalConfig.get(argv[2]).value); return; }
    if (sub === 'set') { if (!argv[2] || argv[3] === undefined) throw new Error('Usage: spectoflow config set <key> <value>'); const v = globalConfig.set(argv[2], argv[3]); console.log(`${c.g('✓')} ${argv[2]} = ${v}`); return; }
    console.log(wordmark());
    const rows = globalConfig.list();
    const w = Math.max(...rows.map((r) => r.key.length));
    rows.forEach((r) => console.log(`  ${c.g(r.key.padEnd(w))}  ${String(r.value).padEnd(28)}  ${c.dim('(' + r.source + ')')}`));
    console.log(c.dim(`\n  file: ${globalConfig.configPath()}   ·   spectoflow config set <key> <value>`));
  } catch (e) { console.log(`${c.y('!')} ${e.message}`); process.exitCode = 1; }
}

// ---- workflow enable: switch steps on by name — a step whose module is missing brings it (D89) ----
function workflowEnable() {
  const root = projectOrFail(); if (!root) return;
  const names = argv.slice(2).filter((a) => !a.startsWith('-'));
  if (!names.length) return fail('Usage: spectoflow workflow enable <step> [<step>…]   (the steps: spectoflow workflow)');
  const r = require('../lib/modules').enableSteps(root, TPL, names);
  r.installed.forEach((m) => console.log(`${c.g('✓')} installed the ${c.bold(m)} module ${c.dim('(markdown files only: an agent persona and a skill)')}`));
  r.enabled.forEach((n) => console.log(`${c.g('✓')} switched on ${c.bold(n)} ${c.dim('in .spectoflow/workflow.md')}`));
  // Work already done (D97d): the step does not wait for a new request — a run in progress takes it as a catch-up, a finished one gets a catch-up run at the next `spectoflow next`.
  for (const n of r.enabled) {
    let cu = null; try { cu = require('../lib/flow/catchup').info(root, n); } catch { cu = null; }
    if (!cu) continue;
    const say = { 'in-run': `${n} will run in the current run, right after the step in progress (a catch-up: the steps that already ran are not repeated)`, 'next-turn': `${n} will run for the current code at your agent's next turn — spectoflow next starts it, no new request needed`, 'next-request': `${n} comes too late for the run it concerns: it will run with your next request` }[cu.mode];
    if (say) console.log(`${c.amber('↻')} ${say}`);
  }
  r.already.forEach((n) => console.log(`${c.dim('·')} ${n} was already on`));
  r.unknown.forEach((n) => console.log(`${c.y('!')} no step called "${n}" — the steps: ${require('../lib/store').readWorkflow(root).map((s) => s.name).join(', ')}`));
  if (r.unknown.length) process.exitCode = 1;
}

// ---- workflow: show it, or suggest the steps that fit the project now (D75) ----
function workflowCmd() {
  if (argv[1] === 'enable') return workflowEnable();
  if (argv[1] !== 'suggest') { console.log(wordmark()); printWorkflow(false); return; }
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow', 'workflow.md'))) { console.log('No spectoflow project here. Run: spectoflow init'); process.exitCode = 1; return; }
  const wd = require('../lib/workflow-detect');
  const cfg = store.readConfig(root);
  const s = wd.suggest(root, { projectType: cfg.projectType });
  const apply = argv.includes('--apply');
  console.log(wordmark());
  console.log(`  ${c.bold('spectoflow workflow suggest')}${apply ? c.dim('   (apply)') : ''}`);
  console.log(`  ${c.dim('detected:')} ${s.projectType} project · ${s.phase === 'design' ? 'design phase (no code yet)' : s.phase === 'new' ? 'new project (nothing yet)' : 'has code'}${s.truncated ? c.dim('  (large project: scan stopped early)') : ''}\n`);
  if (!s.changes.length) { console.log(`  ${c.g('✓')} The workflow already matches the project.\n`); return; }
  const w = Math.max(...s.changes.map((ch) => ch.name.length));
  for (const ch of s.changes) console.log(`  ${ch.to ? c.g('●') : c.dim('○')} ${ch.name.padEnd(w)}  ${ch.from ? 'on' : 'off'} ${c.amber('→')} ${ch.to ? c.g('on ') : c.y('off')}  ${c.dim(wd.REASONS[ch.reason])}`);
  if (!apply) { console.log(`\n  ${c.dim('apply them:')} ${c.g('spectoflow workflow suggest --apply')}   ${c.dim('— or pick in the dashboard: Workflow → Analyze the project')}\n`); return; }
  const changed = wd.applySteps(root, Object.fromEntries(s.changes.map((ch) => [ch.name, ch.to])));
  console.log(`\n  ${c.g('✓')} ${changed.length} step(s) updated in .spectoflow/workflow.md\n`);
}

// ---- context: the project card, kept in .spectoflow/memory.md (D81) ----
function contextCmd() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { console.log('No spectoflow project here. Run: spectoflow init'); process.exitCode = 1; return; }
  const card = require('../lib/project-card');
  const refresh = argv.includes('--refresh'), asJson = argv.includes('--json');
  const before = card.status(root);
  const r = refresh ? card.write(root) : null;
  const d = r ? { facts: r.facts, fingerprint: r.fingerprint, empty: r.empty } : card.detect(root);
  const after = refresh ? card.status(root) : before;
  if (asJson) {
    console.log(JSON.stringify({ file: '.spectoflow/memory.md', saved: after.saved, stale: after.stale, refreshed: !!(r && r.changed), fingerprint: d.fingerprint, bytes: card.cardBytes(d.facts), facts: d.facts }, null, 2));
    return;
  }
  console.log(wordmark());
  console.log(`  ${c.bold('spectoflow context')}${refresh ? c.dim('   (refresh)') : ''}   ${c.dim('— the project card, section "Project" of .spectoflow/memory.md')}\n`);
  for (const f of d.facts) console.log(`  ${c.amber('•')} ${f.text}`);
  console.log('');
  if (refresh) console.log(`  ${c.g('✓')} ${r.changed ? 'Card written to .spectoflow/memory.md' : 'Card already up to date'} ${c.dim('(lines you or your agent added are never touched)')}\n`);
  else if (!before.saved) console.log(`  ${c.y('!')} Not saved yet — run ${c.g('spectoflow context --refresh')} to write it to .spectoflow/memory.md\n`);
  else if (before.stale) console.log(`  ${c.y('!')} The saved card is out of date — run ${c.g('spectoflow context --refresh')}\n`);
  else console.log(`  ${c.g('✓')} The saved card is up to date.\n`);
}

// ---- next / done / flow: the flow engine for an agent working in its own session (phase 3, D83) ----
function flowCli() {
  require('../lib/flow/cli').main(argv, { c }).then((code) => { process.exitCode = code; });
}

// ---- ask: a question put to the user in a terminal is also shown in the dashboard (D93) ----
function askCli() {
  require('../lib/ask-cli').main(argv.slice(1), { c }).then((code) => { process.exitCode = code; });
}

// ---- task: move a plan task (start / finish / done...), one line edit (D91) ----
function taskCli() {
  process.exitCode = require('../lib/task-cli').main(argv.slice(1), { c });
}

// ---- bring: the work an agent did in its own git worktree comes back into the user's project (D94) ----
function bringCli() {
  process.exitCode = require('../lib/follow-cli').main(argv.slice(1), { c });
}

// ---- tab: switch a dashboard tab on or off (D91) ----
function tabCli() {
  process.exitCode = require('../lib/tab-cli').main(argv.slice(1), { c });
}

// ---- model: which model an agent runs (D97a) ----
function modelCli() {
  require('../lib/model-cli').main(argv.slice(1), { c }).then((code) => { process.exitCode = code; });
}

// ---- policy: what the engine reads from .spectoflow/policy.md (D87) ----
function policyCli() {
  process.exitCode = require('../lib/policy-cli').main(argv.slice(1), { c });
}

// ---- import: bring issues from another tracker into the plan (Jira Cloud, D88) ----
function importCmd() {
  require('../lib/jira-cli').main(argv, { c }).then((code) => { process.exitCode = code; });
}

// ---- deliver / env: local delivery — Docker on this machine or a VPS over ssh (D83) ----
function deliverCli() {
  require('../lib/deliver-cli').main(argv, { c }).then((code) => { process.exitCode = code; });
}

// ---- repo / ci: publish the project to GitHub or GitLab, write its CI (D100a) ----
function repoCli() {
  require('../lib/repo-cli').main(argv, { c }).then((code) => { process.exitCode = code; });
}

// ---- runners: the commands that launch agents, and which custom ones are allowed on this machine (D76) ----
function runnersCmd() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { console.log('No spectoflow project here. Run: spectoflow init'); process.exitCode = 1; return; }
  const trust = require('../lib/runner-trust');
  const runners = store.readConfig(root).runners || {};
  if (argv[1] === 'allow') {
    const which = argv[2];
    if (!which || typeof runners[which] !== 'string') { console.log(`${c.y('!')} Usage: spectoflow runners allow <agent>   ${c.dim('— one of: ' + (Object.keys(runners).join(', ') || 'none'))}`); process.exitCode = 1; return; }
    if (trust.isDefault(which, runners[which])) { console.log(`${c.dim('·')} ${which} uses the default command — nothing to allow.`); return; }
    trust.trust(root, which, runners[which]);
    console.log(`${c.g('✓')} allowed on this machine for this project: ${c.bold(which)} → ${runners[which]}`);
    return;
  }
  console.log(wordmark());
  const w = Math.max(4, ...Object.keys(runners).map((k) => k.length));
  for (const [which, cmd] of Object.entries(runners)) {
    const state = trust.isDefault(which, cmd) ? c.dim('default') : trust.isTrusted(root, which, cmd) ? c.g('allowed') : c.y('needs your OK');
    console.log(`  ${which.padEnd(w)}  ${state.padEnd(24)}  ${cmd}`);
  }
  if (!Object.keys(runners).length) console.log(c.dim('  (no runners in config.json)'));
  if (trust.untrusted(root, { runners }).length) console.log(`\n  ${c.dim('a custom command only runs once allowed:')} ${c.g('spectoflow runners allow <agent>')}\n`);
}

// ---- brain: the user's second brain (~/.spectoflow/brain.md), shared by every project ----
function brainCmd() {
  const brain = require('../lib/brain');
  const brainSetup = require('../lib/brain-setup');
  const tilde = (p) => (p.startsWith(os.homedir()) ? '~' + p.slice(os.homedir().length) : p);
  if (argv[1] === 'setup') {
    const dryRun = argv.includes('--dry-run');
    const rows = brainSetup.setup({ binPath: __filename, dryRun });
    console.log(wordmark());
    console.log(`  ${c.bold('spectoflow brain setup')}${dryRun ? c.dim('   (dry-run)') : ''}   ${c.dim('registers the spectoflow MCP server in each installed agent (user level, once per machine)')}\n`);
    if (!rows.length) { console.log(`  ${c.y('!')} No supported coding agent found on PATH.\n`); return; }
    const w = Math.max(...rows.map((r) => r.label.length));
    const sym = { created: c.cy('+'), added: c.g('✓'), exists: c.dim('·'), skipped: c.y('!'), manual: c.y('!'), failed: c.y('✗') };
    for (const r of rows) {
      console.log(`  ${sym[r.status] || '?'}  ${r.label.padEnd(w)}  ${r.status.padEnd(8)}  ${c.dim(r.via || tilde(r.file))}`);
      if (r.status === 'skipped') console.log(c.dim(`       couldn't parse this file (comments?) — left untouched; add a "spectoflow" server running: spectoflow mcp`));
      if (r.status === 'manual') console.log(c.dim(r.id === 'goose' ? `       YAML isn't edited automatically — add this to ${tilde(r.file)}:\n` : `       this file already mentions spectoflow in a form we can't read safely — check it, and add this if it's missing:\n`) + r.manual.split('\n').map((l) => '         ' + l).join('\n'));
      if (r.status === 'failed') console.log(c.dim(`       ${r.detail || 'failed'}${r.manual ? `\n       run it yourself: ${r.manual}` : ''}`));
    }
    const changed = rows.filter((r) => ['created', 'added'].includes(r.status)).length;
    console.log(`\n  ${dryRun ? c.dim('(dry-run — nothing was written)') : changed ? c.g(`✓ ${changed} agent(s) wired`) + c.dim(' — start a new agent session to load it') : c.dim('Nothing to change')}\n`);
    return;
  }
  const r = brain.read();
  console.log(wordmark());
  console.log(`  ${c.bold('Second brain')}   ${c.dim(tilde(brain.brainPath()))}`);
  console.log(`  ${r.entries.length} entr${r.entries.length === 1 ? 'y' : 'ies'}${r.pending.length ? c.y(` · ${r.pending.length} to confirm`) : ''}   ${c.dim('learned facts: ' + (r.autoAdd ? 'added directly' : 'wait for your confirmation') + ' (spectoflow config set brain.autoAdd true|false)')}\n`);
  const agents = brainSetup.status();
  if (!agents.length) console.log(`  ${c.y('!')} No supported coding agent found on PATH.`);
  agents.forEach((a) => console.log(`  ${a.wired ? c.g('●') : c.dim('○')} ${a.label}${a.wired ? '' : c.dim('  not wired')}`));
  if (agents.some((a) => !a.wired)) console.log(`\n  ${c.dim('wire them:')} ${c.g('spectoflow brain setup')} ${c.dim('[--dry-run]')}`);
  console.log('');
}

// ---- Customize: `spectoflow skill/agent/dashboard create` — the CLI mirror of the dashboard's
// Settings → Customize UI. Both surfaces build the same natural-language prompt (customize-prompts.js)
// and post it through the same pipeline (runner.js's startRun — the function /api/run itself calls),
// so a generation triggered from the terminal behaves identically to one triggered from a click.
function requireProjectRoot() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, '.spectoflow'))) {
    console.log('No spectoflow project here. Run: spectoflow init');
    return null;
  }
  return root;
}
// "create <description words…> [--auto] [--agent=name]" → { description, auto, agentOverride }.
// Words are re-joined with spaces so an unquoted multi-word description works the same as a quoted one.
function parseCreateArgs(args) {
  return {
    auto: args.includes('--auto'),
    print: args.includes('--print'),
    agentOverride: (args.find((a) => a.startsWith('--agent=')) || '').split('=')[1] || undefined,
    description: args.filter((a) => !a.startsWith('--')).join(' ').trim(),
  };
}
function printCreateUsage(kind) {
  console.log(`Usage: spectoflow ${kind} create "<description>" ${c.dim('[--agent=name]')}`);
  console.log(`   or: spectoflow ${kind} create --auto ${c.dim('[--agent=name]')}`);
  console.log(`   or: spectoflow ${kind} create "<description>" --print  ${c.dim('(show the instructions an agent would get; start nothing)')}`);
}
// Streams the same events the dashboard's SSE feed would show: raw output lines as-is, and
// structured ::spectoflow sentinel messages as "[role] text" (skip the echoed user prompt — printed
// separately, up front, so it isn't shown twice).
function cliEmit(evt) {
  if (evt.type === 'run-line') process.stdout.write(evt.chunk);
  else if (evt.type === 'message' && evt.message && evt.message.role !== 'user') {
    console.log(`${c.cy('[' + evt.message.role + ']')} ${evt.message.text}`);
  }
}
async function runCustomize(kind) {
  const root = requireProjectRoot();
  if (!root) return;
  if (argv[1] !== 'create') return printCreateUsage(kind);
  const { auto, agentOverride, description, print } = parseCreateArgs(argv.slice(2));
  let prompt;
  try { prompt = buildCustomizePrompt(kind, { auto, description }); }
  catch (e) { console.log(c.y(e.message)); console.log(''); return printCreateUsage(kind); }
  // --print: the full instructions the agent would get (the exact format, the check), without starting an agent — for one that wants to do it itself.
  if (print) { console.log(require('../lib/customize-prompts').expand(prompt)); return; }
  console.log(c.dim(`→ ${prompt}`));
  const before = kind === 'dashboard' ? dashboardFiles(root) : null;
  const code = await new Promise((resolve) => {
    const r = startRun(root, { prompt, agent: agentOverride }, cliEmit);
    if (r.error) { console.log(c.y(r.error)); return resolve(1); }
    if (!r.child) return resolve(1); // spawn failed — cliEmit already printed the error
    r.child.on('close', (exitCode) => resolve(exitCode == null ? 1 : exitCode));
  });
  process.exitCode = code;
  // A generated dashboard is checked by code, whatever the agent said: a spec the validator rejects would simply never show (D91).
  if (before) {
    const bad = checkNewDashboards(root, before);
    if (bad) process.exitCode = process.exitCode || 1;
  }
}
// .spectoflow/dashboards/*.json → { file: mtimeMs }
function dashboardFiles(root) {
  const dir = path.join(root, '.spectoflow', 'dashboards'), out = {};
  try { for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) out[f] = fs.statSync(path.join(dir, f)).mtimeMs; } catch { /* none yet */ }
  return out;
}
// Validates what the run created or changed → true when something is invalid. Says what it found, one line each.
function checkNewDashboards(root, before) {
  const now = dashboardFiles(root);
  const touched = Object.keys(now).filter((f) => before[f] === undefined || now[f] !== before[f]);
  let bad = false;
  if (!touched.length) { console.log(`${c.y('!')} No dashboard file was written (.spectoflow/dashboards/). If you asked for something a built-in tab already shows, ${c.g('spectoflow tab list')} tells which one.`); return false; }
  for (const f of touched) {
    let spec, errs;
    try { spec = JSON.parse(fs.readFileSync(path.join(root, '.spectoflow', 'dashboards', f), 'utf8')); errs = require('../lib/custom-dashboard').validateSpec(spec).errors; } catch (e) { errs = [`cannot read or parse: ${e.message}`]; }
    if (!errs.length) console.log(`${c.g('✓')} ${f} is valid — it shows in the dashboard menu as "${spec.title}".`);
    else { bad = true; console.log(`${c.y('!')} ${f} is NOT valid and will not show:`); errs.forEach((e) => console.log(`    ${e}`)); }
  }
  return bad;
}

// Start in the background and return control. Registers (or touches) the current folder in the
// global registry first, then either joins an already-running hub or spawns a new one — probing first
// so a second start just reports the running one instead of spawning a duplicate.
async function startDashboard() {
  // --foreground (D86): the hub in THIS process, for a container (the team runner image) whose main process must not return.
  // No registration, no detaching, no prompt: configured by SPECTOFLOW_HOME / SPECTOFLOW_PORT / SPECTOFLOW_SERVER_URL … only.
  if (argv.includes('--foreground')) {
    process.env.SPECTOFLOW_PORT = String(resolvePort(argv));
    require(path.join(KIT, 'lib', 'dashboard', 'hub-server.js'));
    return;
  }
  if (!(await resolveDashboardUrl())) return;
  const root = process.cwd();
  workspace.migrateLegacyHome();
  if (!workspace.exists()) workspace.init({});
  const hasProject = fs.existsSync(path.join(root, '.spectoflow'));
  const entry = hasProject ? workspace.registerProject(root) : null;
  const boardUrl = (p) => (entry ? `http://localhost:${p}/p/${entry.id}/board` : `http://localhost:${p}/`);
  const info = workspace.readLock();
  if (info && info.port && await probeDashboard(info.port)) {
    // A hub started by an older spectoflow keeps running that old code: replace it (D77).
    if (info.version !== VERSION) {
      console.log(`${c.cy('↻')} the running hub is ${info.version ? 'spectoflow v' + info.version : 'an older spectoflow'} — restarting it on v${VERSION}`);
      return restartDashboard();
    }
    console.log(`${c.g('●')} hub already running → ${c.bold(boardUrl(info.port))}`);
    await printOnlineLine(info.port, true);
    return printDashboardCommands();
  }
  const port = resolvePort(argv);
  const hubPath = path.join(KIT, 'lib', 'dashboard', 'hub-server.js');
  const env = Object.assign({}, process.env, { SPECTOFLOW_PORT: String(port) });
  const child = spawn('node', [hubPath], { detached: true, stdio: 'ignore', env });
  child.unref();                                   // let this CLI exit while the hub keeps running
  // Confirm it actually came up (a still-releasing port from a just-stopped instance, or any other
  // startup error, would otherwise print a false "started" while the detached process silently died).
  let up = false;
  for (let i = 0; i < 20 && !up; i++) { await new Promise((r) => setTimeout(r, 250)); up = await probeDashboard(port, 300); }
  if (up) console.log(`${c.g('✓')} hub started → ${c.bold(boardUrl(port))}  ${c.dim('(pid ' + child.pid + ')')}`);
  else console.log(`${c.y('!')} spawned (pid ${child.pid}) but it isn't responding on http://localhost:${port} yet — check ${c.g('spectoflow dashboard status')} in a moment, or its own output if something's wrong.`);
  await printOnlineLine(port, up);
  printDashboardCommands();
}

function printDashboardCommands() {
  console.log('');
  console.log(`  ${c.dim('status ')}  ${c.g('spectoflow dashboard status')}   ${c.dim('is it up? (url + pid)')}`);
  console.log(`  ${c.dim('stop   ')}  ${c.g('spectoflow dashboard stop')}     ${c.dim('(alias: spectoflow stop)')}`);
  console.log(`  ${c.dim('restart')}  ${c.g('spectoflow dashboard restart')}  ${c.dim('stop then start')}`);
  console.log('');
}

async function dashboardStatus() {
  if (!(await resolveDashboardUrl())) return;
  const info = workspace.readLock();
  const port = (info && info.port) || resolvePort(argv);
  const running = await probeDashboard(port);
  if (running) console.log(`${c.g('●')} hub running → ${c.bold('http://localhost:' + port)}${info && info.pid ? c.dim(' (pid ' + info.pid + ')') : ''}`);
  else console.log(`${c.dim('○')} hub not running`);
  await printOnlineLine(port, running);
}

async function restartDashboard() {
  if (!(await resolveDashboardUrl())) return;
  await stopDashboard();
  // Windows doesn't deliver real signals — process.kill() returns once the request is issued, not
  // once the process (and the port it held) is actually gone. A short gap here, plus startDashboard()
  // now confirming the new one actually came up, keeps a restart honest under load instead of racing
  // a rebind against a socket the OS hasn't finished releasing yet.
  await new Promise((r) => setTimeout(r, 1000));
  return startDashboard();
}

// Stop the running hub: read the global lock it wrote, verify it's actually up, then terminate it
// and clear the lock. Safe against a stale lock (a recycled pid) because it only kills when the port
// still responds.
function unlinkLocks() {
  try { fs.unlinkSync(workspace.lockPath()); } catch {}
  try { fs.unlinkSync(path.join(globalConfig.homeDir(), 'hub.lock')); } catch {}
}
async function stopDashboard() {
  if (!(await resolveDashboardUrl())) return;
  const info = workspace.readLock();
  const port = (info && info.port) || resolvePort(argv);
  const running = await probeDashboard(port);
  if (!running) {
    if (info) unlinkLocks();   // stale lock
    return console.log('No spectoflow hub is running.');
  }
  if (info && info.pid) {
    try {
      process.kill(info.pid);                  // SIGTERM → hub clears its own lock (POSIX)
      unlinkLocks();     // and we clear it too (Windows has no real signals)
      return console.log(`spectoflow hub stopped (pid ${info.pid}, was on http://localhost:${port}).`);
    } catch {}
  }
  console.log(`A hub is responding on http://localhost:${port} but isn't stoppable via the lock file — stop it where you launched it (Ctrl+C).`);
}

async function status() {
  const root = process.cwd();
  const cfg = store.readConfig(root);
  const plansDirName = store.resolvePlansDir(root, cfg);
  if (!fs.existsSync(path.join(root, plansDirName)) && !fs.existsSync(path.join(root, '.spectoflow'))) {
    return console.log('No spectoflow project here. Run: spectoflow init');
  }
  const p = store.readProject(root);
  const tasks = p.plans.flatMap((pl) => pl.phases.flatMap((ph) => ph.tasks));
  const done = tasks.filter((t) => t.status === 'done').length;
  console.log(`${(p.config && p.config.projectType) || 'project'} — mode ${p.config.mode} · lang ${p.config.language}`);
  console.log(`${done}/${tasks.length} tasks done · ${p.specs.length} spec(s) · ${p.agents.length} agents · ${p.skills.length} skills`);
  tasks.filter((t) => t.status === 'in_progress').forEach((t) => console.log(`  > in progress: ${t.id} ${t.title}`));
  const info = workspace.readLock();
  const port = (info && info.port) || resolvePort(argv);
  const running = await probeDashboard(port);
  console.log(`dashboard: ${running ? `running → http://localhost:${port}` : 'not running'}`);
}

function version() { console.log(`spectoflow v${VERSION}`); }

// ---- explore commands -------------------------------------------------------
function printAgents(withBrand = true) {
  const { dir, scope } = frameworkSource();
  const rows = listAgents(dir);
  if (withBrand) console.log(`${brandLine()} ${c.dim('· agents (' + scope + ')')}`);
  const w = Math.max(4, ...rows.map((r) => r.name.length));
  rows.forEach((r) => console.log(`  ${c.g(r.name.padEnd(w))}  ${c.dim((r.capability || '').padEnd(14))} ${r.description}`));
  if (!rows.length) console.log(c.dim('  (none found)'));
}
function printSkills(withBrand = true) {
  const { dir, scope } = frameworkSource();
  const rows = listSkills(dir);
  if (withBrand) console.log(`${brandLine()} ${c.dim('· skills (' + scope + ')')}`);
  const w = Math.max(4, ...rows.map((r) => r.name.length));
  rows.forEach((r) => console.log(`  ${c.cy(r.name.padEnd(w))}  ${c.dim((r.capability || '').padEnd(14))} ${r.description}`));
  if (!rows.length) console.log(c.dim('  (none found)'));
}
function printWorkflow(withBrand = true) {
  const { dir, scope } = frameworkSource();
  const steps = readWorkflowSteps(dir);
  if (withBrand) console.log(`${brandLine()} ${c.dim('· workflow (' + scope + ')')}`);
  steps.forEach((s) => console.log(`  ${s.on ? c.g('●') : c.dim('○')} ${s.on ? s.name : c.dim(s.name + '  (disabled)')}`));
  if (!steps.length) console.log(c.dim('  (no workflow.md)'));
}
function listAll() {
  const { scope } = frameworkSource();
  console.log(wordmark());
  console.log(`${c.bold('Agents')} ${c.dim('— stable team personas (' + scope + ')')}`);
  printAgents(false);
  console.log(`\n${c.bold('Skills')} ${c.dim('— evolving procedures')}`);
  printSkills(false);
  console.log(`\n${c.bold('Workflow')} ${c.dim('— enabled pipeline steps')}`);
  printWorkflow(false);
  console.log('');
}

// ---- help (global + per-command) --------------------------------------------
const help = () => console.log(`${wordmark()}
${c.dim('Usage:')} spectoflow ${c.g('<command>')} ${c.dim('[options]')}   ${c.dim('· append -h to any command for its help')}

${c.bold('Project')}
  ${c.g('init')} ${c.dim('[dir] [--agent=a,b] [--profile=core|standard|full]')}  scaffold a project (core by default; auto-detects agents)
  ${c.g('modules')}                     what you can add — and what is installed
  ${c.g('add')} ${c.dim('<module>')}  ${c.g('remove')} ${c.dim('<module>')}    install / uninstall an optional module (security, e2e, architecture…)
  ${c.g('update')} ${c.dim('[--dry-run|--force]')}  refresh framework files to this kit version
  ${c.g('status')}                      progress + whether the dashboard is running
  ${c.g('config')} ${c.dim('[get <key>|set <key> <value>]')}  global settings for every project (~/.spectoflow/config.json)

${c.bold('Dashboard')}
  ${c.g('dashboard')} ${c.dim('[--port=NNNN]')}     start the control plane in the background (default 4319)
  ${c.g('dashboard init')} ${c.dim('[--path=<dir>] [--port=N] [--name=…]')}  create/move the dashboard workspace ${c.dim('(default ~/.spectoflow/dashboard)')}
  ${c.g('dashboard status')}             is it running? (url + pid)
  ${c.g('dashboard stop')}               stop it ${c.dim('(alias: stop)')}
  ${c.g('dashboard restart')}            stop then start
  ${c.g('dashboard login')} ${c.dim('--url=<u> --token=<t>')}  connect this machine to an online dashboard ${c.dim('(logout · publish · unpublish)')}
  ${c.g('projects')} ${c.dim('[remove <id>]')}     list every project seen so far

${c.bold('Second brain')} ${c.dim('— what spectoflow learns about you, shared by all your projects')}
  ${c.g('brain')}                       what it holds, and which agents can reach it
  ${c.g('brain setup')} ${c.dim('[--dry-run]')}   register the spectoflow MCP server in your installed agents

${c.bold('Customize')} ${c.dim('— same as Settings → Customize, from the terminal')}
  ${c.g('skill create')} ${c.dim('"<description>" | --auto')}      generate a project skill
  ${c.g('agent create')} ${c.dim('"<description>" | --auto')}      generate a project agent
  ${c.g('dashboard create')} ${c.dim('"<description>" | --auto')}  generate a custom dashboard

${c.bold('Explore')}
  ${c.g('list')}                        agents, skills and the workflow at a glance
  ${c.g('agents')}                      list the team personas
  ${c.g('skills')}                      list the procedures
  ${c.g('workflow')}                    show the enabled pipeline steps
  ${c.g('context')} ${c.dim('[--refresh] [--json]')}  the project card: stack, commands, modules, deploy

${c.bold('Flow')} ${c.dim('— the workflow graph, step by step, for an agent in its own session')}
  ${c.g('next')} ${c.dim('[--task T-012] [--facts size=quick,…] [--json]')}  start or continue a run: the steps to do now
  ${c.g('done')} ${c.dim('<step> [--summary "…"] [--artifact <path>] [--reject "…"]')}  report a step
  ${c.g('flow')} ${c.dim('status | resume | abort | approve <step> | skip <step> | add-step "<Name>" --reason "…" | log')}  look at, continue or end the run

  ${c.g('ask')} ${c.dim('"<question>" --option "Label|why" … | --answer "<their choice>" | --wait | --how')}  show a terminal question in the dashboard (then ask it with your own selectable-question tool)

${c.bold('Tasks')} ${c.dim('— keep the dashboard\'s statuses true')}
  ${c.g('task')} ${c.dim('start|finish|done|block|todo <T-001 …|T-001..T-005> [--note "…"] [--by <agent>]')}  move plan tasks (finish = "to validate", or done in autopilot / yolo)
  ${c.g('task')} ${c.dim('[list] [--json]')}  the tasks and their statuses
  ${c.g('bring')} ${c.dim('[--json]')}  merge the work done in the agent's own git worktree back into the user's project
  ${c.g('tab')} ${c.dim('[list | enable <tab> | disable <tab>]')}  switch a dashboard tab on or off (e.g. the Backlog: every task with its status)
  ${c.g('model')} ${c.dim('[show | list [--agent a] [--refresh] | set <agent> <id> [--persona X | --step Y] | unset <agent> …]')}  pick the model an agent runs (the project default, per persona or per step)

${c.bold('Deliver')} ${c.dim('— from "the code is written" to "it runs, is healthy and answers"')}
  ${c.g('deliver')} ${c.dim('[--env=<name>] [--json]')}  build, bring up (Docker), health-check, smoke-test — locally or on a VPS over ssh
  ${c.g('env')} ${c.dim('[list | add <name> … | trust <name> | remove <name>]')}  the environments a project is delivered to (compose, ssh, Coolify, Dokploy, Vercel, Netlify, Cloudflare Pages, Render)

${c.bold('Repository and CI')} ${c.dim('— on GitHub or GitLab, without leaving the terminal')}
  ${c.g('repo')} ${c.dim('[status] | create [--provider github|gitlab] [--name N] [--public] [--commit] [--dry-run]')}  create the GitHub / GitLab repository (private by default) and push — a person at a terminal
  ${c.g('ci init')} ${c.dim('[--provider github|gitlab] [--dry-run] [--new]')}  write the CI file from what the project has (never overwrites)

${c.bold('Import')} ${c.dim('— tasks from Jira Cloud, written here as markdown')}
  ${c.g('import jira')} ${c.dim('[login | projects | filters | --project=KEY | --epic=KEY | --filter=ID | --jql="…"] [--dry-run] [--update]')}  issues → tasks, epics → phases

${c.bold('Govern')} ${c.dim('— what agents may do, spend and touch')}
  ${c.g('policy')} ${c.dim('[--json]')}  the rules the engine enforces from policy.md (gates, required steps, sign-offs, forbidden paths) — and the line of any it cannot read

${c.bold('Options')}
  ${c.g('-v')}, ${c.g('--version')}                print the version
  ${c.g('-h')}, ${c.g('--help')}                   show this help

${c.dim('Docs:')} https://github.com/georgesmomo/spectoflow`);

// Per-command help — shown when -h/--help follows a command (e.g. `spectoflow dashboard -h`).
const HELP = {
  init: `${c.bold('spectoflow init')} ${c.dim('[dir] [--agent=a,b] [--profile=core|standard|full] [--modules=a,b] [--no-commit]')}\n
  Scaffold spectoflow into <dir> (default: current directory). Installs the ${c.bold('core')} by default — the
  spec → plan → build → check workflow and the agents and skills it needs; ${c.g('--profile=standard')} adds
  analysis, architecture, e2e and security, ${c.g('--profile=full')} installs everything, ${c.g('--modules=security,e2e')}
  adds named modules to any profile (later: ${c.g('spectoflow add <module>')}). Also writes the five commands
  (${c.dim('/sf /sf-spec /sf-plan /sf-build /sf-check')}) for each agent that supports project commands.
  Auto-detects installed agents (${c.dim('claude, codex, cursor, gemini, opencode, kiro, antigravity,')}
  ${c.dim('copilot, droid, auggie, goose, kimi')}) and writes their entry shims; override
  with ${c.g('--agent=claude,codex')}. The ${c.bold('e2e')} module wires ${c.bold('Playwright MCP')} into the project's
  ${c.dim('.mcp.json')} (idempotent — never touches an existing entry).
  A project with no git commit yet (or no repository at all) gets ${c.bold('one initial commit')} of spectoflow's own files — an agent working in
  isolation needs a commit to start from; ${c.g('--no-commit')} skips it. Your own files are never committed, and a repository that
  already has commits is never touched.
  ${c.dim('An existing CLAUDE.md is preserved as CLAUDE.md.tomerge for you to merge on first run;')}
  ${c.dim('an existing AGENTS.md/GEMINI.md is kept and gets a spectoflow pointer section appended.')}
  ${c.dim('Full list with docs links: the dashboard\'s Documentation tab, or the README.')}`,
  update: `${c.bold('spectoflow update')} ${c.dim('[--dry-run] [--force|-f]')}\n
  Refresh framework-owned files (engine, default agents & skills, SPECTOFLOW.md, policy…)
  to this CLI's version, ${c.bold('preserving your work')}: config.json, workflow.md, specs/, plans/
  and any agent/skill you edited are never overwritten (an edited file's new version lands as
  ${c.dim('*.new')} for you to merge). ${c.g('--dry-run')} previews without writing.
  ${c.g('--force')} (${c.g('-f')}) overwrites a diverged file in place instead of dropping a ${c.dim('*.new')}
  — use it when you know you have no local edits worth keeping (e.g. a file stuck diverged from an
  earlier update). It never touches config.json, workflow.md, specs/ or plans/.`,
  dashboard: `${c.bold('spectoflow dashboard')} ${c.dim('[--port=NNNN] [--url=<u>] [--foreground] [init|status|stop|restart|create|validate|login|logout|publish|unpublish]')}\n
  Start the local control plane in the ${c.bold('background')} (default ${c.dim('4319')} or
  ${c.dim('$SPECTOFLOW_PORT')}) and hand the prompt back. ${c.g('--url=<u>')} sets which dashboard this
  project talks to (${c.dim('~/.spectoflow/config.json → dashboard.url')}) — asked once, interactively,
  the first time you ever run a dashboard command; answer it up front with this flag instead. ${c.g('--foreground')}
  keeps the hub in this process (a container's main process: the team runner image does this). Subcommands:
    ${c.g('init')}      create/move the dashboard workspace: ${c.dim('[--path=<dir>] [--port=N] [--name=…] [--design=<id>]')}
    ${c.g('status')}    is it running? (url + pid)
    ${c.g('stop')}      stop it            ${c.dim('(alias: spectoflow stop)')}
    ${c.g('restart')}   stop then start
    ${c.g('create')}    generate a custom dashboard, e.g. ${c.dim('spectoflow dashboard create "..." --auto')}
    ${c.g('validate <file>')}  check a custom-view JSON against the block schema
    ${c.g('login')}     connect this machine to an online dashboard: ${c.dim('--url=<https://…> --token=<spf_…> [--name=<machine>]')}
    ${c.g('logout')}    forget it (remote.json removed, dashboard.url back to local)
    ${c.g('publish')}   make the current project (or ${c.dim('--id=<id>')}) visible online — nothing is published by default
    ${c.g('unpublish')} take it back offline`,
  projects: `${c.bold('spectoflow projects')} ${c.dim('[remove <id>]')}\n
  List every registered project in the global registry (the dashboard workspace's projects.json) (stored by
  ${c.g('spectoflow dashboard')}) — id, name, path. ${c.g('remove <id>')} drops one (e.g. a project that moved
  or was deleted) from this list only; it never touches that project's own files.`,
  skill: `${c.bold('spectoflow skill create')} ${c.dim('"<description>" [--agent=name]')}\n${c.bold('spectoflow skill create')} ${c.dim('--auto [--agent=name]')}\n
  Generate a project-specific skill — the CLI mirror of Settings → Customize → ${c.bold('Skills')} →
  ${c.bold('Add skill')} in the dashboard. Describe what it should do, or pass ${c.g('--auto')} to have
  the agent survey the project and propose candidates instead. Runs the configured agent headless
  (${c.dim('config.json → agent')}, or override with ${c.g('--agent=')}), streaming its output live;
  it clarifies first if the ask is ambiguous, and marks what it writes ${c.dim('origin: user-generated')}.`,
  agent: `${c.bold('spectoflow agent create')} ${c.dim('"<description>" [--agent=name]')}\n${c.bold('spectoflow agent create')} ${c.dim('--auto [--agent=name]')}\n
  Generate a project-specific agent — the CLI mirror of Settings → Customize → ${c.bold('Agents')} →
  ${c.bold('Add agent')}. Same behaviour as ${c.g('spectoflow skill create')}, for an agent persona instead.`,
  status: `${c.bold('spectoflow status')}\n
  Print project progress from ${c.dim('plans/*.md')} (tasks done, specs, agents, skills, in-progress
  items) and whether the dashboard is currently running.`,
  list: `${c.bold('spectoflow list')}\n
  Show the ${c.g('agents')}, ${c.cy('skills')} and ${c.bold('workflow')} of the current project
  (or the bundled kit when run outside a project) at a glance.`,
  agents: `${c.bold('spectoflow agents')}\n  List the stable team personas (name · capability · role).`,
  skills: `${c.bold('spectoflow skills')}\n  List the evolving procedures (name · capability · what it does).`,
  workflow: `${c.bold('spectoflow workflow')} ${c.dim('[suggest [--apply]]')}\n  Show the pipeline steps, marking which are enabled (●) or disabled (○).\n    ${c.g('suggest')}          look at the project (is there code yet? tests? an E2E setup? infra or data?) and\n                     list the steps worth switching on or off, with the reason — nothing is written\n    ${c.g('suggest --apply')}  apply them (only those lines of .spectoflow/workflow.md change)`,
  brain: `${c.bold('spectoflow brain')} ${c.dim('[setup [--dry-run]]')}\n
  Your second brain — what spectoflow has learned about you (profile, preferences, working style,
  things to avoid), in ${c.dim('~/.spectoflow/brain.md')}, shared by all your projects and editable in the
  dashboard's ${c.bold('Second brain')} tab. Agents read and grow it through the ${c.g('spectoflow mcp')} server.
    ${c.g('brain')}          show it: entries, entries to confirm, and which installed agents are wired
    ${c.g('brain setup')}    register the MCP server in each installed agent's USER-level config (once
                   per machine; never touches an existing entry; Goose gets a snippet to paste)
  Learned facts are added directly by default: ${c.g('spectoflow config set brain.autoAdd false')} to confirm them first.`,
  context: `${c.bold('spectoflow context')} ${c.dim('[--refresh] [--json]')}\n\n  The project card: language(s) and versions, package manager, the commands to install / run / test / build,\n  how the project is deployed today, and its top-level modules — read from the files, one line each. It lives\n  in the "Project" section of ${c.dim('.spectoflow/memory.md')}; your agent reads it at session start.\n    ${c.g('context')}            show what the files say now, and whether the saved card is up to date\n    ${c.g('context --refresh')}  write it (only the lines spectoflow wrote are replaced — yours stay)\n    ${c.g('context --json')}     the same as JSON`,
  runners: `${c.bold('spectoflow runners')} ${c.dim('[allow <agent>]')}\n\n  The commands that launch each agent (${c.dim('.spectoflow/config.json → runners')}). A command other than the\n  agent's default only runs once you allow it on this machine — config.json is committed, so it can come\n  from a cloned repository, a teammate, or an agent's edit.\n    ${c.g('runners')}                list them: default · allowed · needs your OK\n    ${c.g('runners allow <agent>')}  allow that agent's current command, for this project, on this machine`,
  next: `${c.bold('spectoflow next')} ${c.dim('[--task <id>] [--request "<text>"] [--facts k=v,…] [--json]')}\n
  Start — or continue — the run of the workflow in ${c.dim('.spectoflow/workflow.md')} for the request you are on, and print the
  step(s) to do now: its agent persona, its skill, and a brief of what the steps before reported. Steps whose
  ${c.dim('when:')} condition does not match the facts are skipped, with the reason (tell the user). A step behind a gate
  waits for ${c.g('flow approve')}. Independent steps are listed together.
    ${c.g('--facts')}   what you know about the task: ${c.dim('size=quick|standard|major · type=new|feature|bugfix|refactor|docs · touches=auth|payment|… · target=none|local|vps|platform')}
    ${c.g('--task')}    a task of plans/ (its title is the request, its ~level the size)
    ${c.g('--from')}    start at a step: what it depends on counts as done ${c.dim('(/sf-build starts at develop)')}
  Report each step with ${c.g('spectoflow done <step>')}, then call ${c.g('next')} again until the run is complete.`,
  ask: `${c.bold('spectoflow ask')} ${c.dim('"<question>" --option "Label|why" … [--multi] [--ledger "<topic>"] [--kind approval] [--wait] | --answer "<choice>" | --decided | --status | --cancel | --how')}\n
  For an agent in a TERMINAL session: record the question you are about to put to the user, so the dashboard shows it ${c.dim('("asked in your terminal")')},
  then ask it with your agent's own selectable-question tool (${c.g('spectoflow ask --how')} names it) and, once they answered, record the
  answer with ${c.g('--answer')} — also written to the spec's decision ledger when you gave ${c.g('--ledger')}. The first ${c.g('--option')} is the recommended one.
  ${c.g('--kind approval')} is a yes/no on something you finished (the spec, the plan). ${c.g('--wait')} blocks until the user answers in the DASHBOARD instead
  (only for a user who prefers it; exit 3 on timeout). A run the dashboard started prints an ${c.dim('::spectoflow ask')} line instead.`,
  done: `${c.bold('spectoflow done')} ${c.dim('<step> [--summary "<text>"] [--artifact <path>]… [--reject "<reason>"] [--json]')}\n
  Report a step as finished. ${c.g('--summary')} is what the next steps are briefed with; ${c.g('--artifact')} names a file it
  produced. A step declaring ${c.dim('check:test')} is verified by running the project's tests (the Test line of the project card)
  — if they fail, the step is not done. ${c.g('--reject')} is a negative verdict (a review that found a defect): the work goes
  back to the step named by ${c.dim('on-reject:')}, at most ${c.dim('max:')} times, then the step is blocked.`,
  flow: `${c.bold('spectoflow flow')} ${c.dim('status | resume | abort | approve <step> [--deny] | skip <step> | add-step "<Name>" --reason "…" | log')}\n
    ${c.g('status')}          every step of the run: state, why skipped, loop counters
    ${c.g('resume')}          continue a run that is paused, failed, blocked or interrupted — done steps are never repeated
    ${c.g('abort')}           end the run
    ${c.g('approve <step>')}  the user said yes to a gate (${c.g('--deny')} cancels the run)
    ${c.g('skip <step>')}     the user turned one step down for this run (${c.g('--note')} says why): it is skipped, the run goes on
    ${c.g('add-step "<Name>" --reason "<why>"')}  add a step this run needs and the workflow does not have (a real research phase, say) — NOT lightly:
                    the reason is required and told to the user; at most ${c.dim('maxAddedSteps')} per run (default 2), off with ${c.dim('dynamicSteps: false')}
                    ${c.g('--after <step>')} / ${c.g('--before <step>')}  where (default: right before the next step not started)
                    ${c.g('--cap <capability> --skill <skill>')}  a persona and a procedure of the kit (its module is installed if needed); none = a free step
                    ${c.g('--keep')}  also write it into workflow.md, for future runs
    ${c.g('log')}             the run's transitions, one per line`,
  deliver: `${c.bold('spectoflow deliver')} ${c.dim('[--env=<name>] [--json]')}\n
  Take the project from "the code is written" to "it runs, is healthy and answers" in one environment (default:
  ${c.dim('local')}, else the first configured). For a ${c.bold('compose')} environment, on this machine: check docker and compose,
  ${c.dim('docker compose build')}, ${c.dim('docker compose up -d --wait')}, an HTTP health check (retried with a growing pause), then a
  smoke test — the project's Playwright smoke spec (${c.dim('*smoke*.spec.*')}) when it has one, else an HTTP 200 with a body.
  For an ${c.bold('ssh')} environment: ${c.dim('rsync')} the project to the server, then ${c.dim('docker compose up -d --build --wait')} there,
  and the same checks from here. ssh uses your own keys / agent and never asks for a password; a ${c.dim('.env')} stays on the server.
  Each failure has a code: ${c.dim('docker-missing docker-daemon compose-missing no-compose-file build-failed up-failed health-failed smoke-failed ssh-failed sync-failed no-environment bad-config')}.
  The result is kept for the dashboard (${c.dim('Info → Delivery')}); ${c.g('--json')} prints it for scripts. Exit code 0 only when delivered.
  ${c.dim('Environments:')} ${c.g('spectoflow env')}. A project with a compose file and nothing configured has an implicit ${c.dim('local')}.`,
  repo: `${c.bold('spectoflow repo')} ${c.dim('[status] | create [options]')}\n
  Put the project on GitHub or GitLab with their own command-line tools (${c.dim('gh')}, ${c.dim('glab')}): the login stays in them, spectoflow never sees a token.
    ${c.g('repo')}                       the branch, the remote, what is not pushed yet, what is not committed
    ${c.g('repo create')}                create the repository (${c.bold('private')} unless ${c.g('--public')}) from this project and push the current branch
      ${c.g('--provider github|gitlab')}  default: the only one you are signed in to
      ${c.g('--name <name>')}             default: the folder's name (or owner/name)
      ${c.g('--commit')} ${c.dim('[--message "…"]')}   commit your uncommitted work first (a generated message unless you give one); without it, uncommitted work stops the command
      ${c.g('--dry-run')}                 show what would be run, change nothing (works anywhere)
      ${c.g('--yes')}                     do not ask for the final yes (a terminal is still needed)
  Never a force push, never a second remote, and files that look like secrets (${c.dim('.env')}, keys) are never committed for you.
  Creating needs a ${c.bold('person at a terminal')}: an agent's shell has none and is refused. Later work: ${c.dim('git push')}, or the dashboard's Push button.`,
  ci: `${c.bold('spectoflow ci init')} ${c.dim('[--provider github|gitlab] [--dry-run] [--new] [--json]')}\n
  Write ${c.dim('.github/workflows/ci.yml')} or ${c.dim('.gitlab-ci.yml')} from what the project has: Node (npm / pnpm / yarn: install, lint, build, test), Python (pytest),
  Go, Rust, and a Playwright end-to-end job (browsers installed) when the tests do not already run it. Minimal, parallel jobs, actions pinned to a major version.
  The provider defaults to the one the git remote points at. ${c.bold('It never overwrites')}: an existing file is refused (${c.g('--new')} writes ${c.dim('<file>.new')} beside it);
  ${c.g('--dry-run')} prints the file and writes nothing. Add secrets the CI needs from the dashboard's Connections tab (the value never shows on screen or in a log).`,
  policy: `${c.bold('spectoflow policy')} ${c.dim('[--json]')}\n
  What the engine reads from ${c.dim('.spectoflow/policy.md')}: the fenced ${c.dim('```policy')} block next to the prose. Its rules are enforced in
  every mode, ${c.bold('yolo included')}: ${c.g('gate')} (approval before a step), ${c.g('require')} (a step that cannot be skipped), ${c.g('signoff')} (a person signs
  a step off), ${c.g('forbid path:<glob>')} (agents may not write these) and ${c.g('limit files:<n>')}. A rule that cannot be read refuses every agent run
  until fixed — this command shows the line. Exit code 1 when one cannot be read. The policy file itself is always forbidden for agent writes.
  ${c.dim('Budgets and the sandbox are in .spectoflow/config.json (budgets, sandbox) and the Costs / Info tabs.')}`,
  env: `${c.bold('spectoflow env')} ${c.dim('[list] | add <name> [options] | trust <name> | remove <name>')}\n
  The places a project is delivered to, kept in ${c.dim('.spectoflow/config.json → environments')} (no secret goes there).
    ${c.g('env')}                       list them, and the last delivery
    ${c.g('env add local')} ${c.dim('--url=http://localhost:3000 --health=/health [--file=docker-compose.yml] [--smoke=auto|http|playwright|none] [--timeout=<sec>]')}
    ${c.g('env add vps')}   ${c.dim('--host=app.example.com --user=deploy --path=/srv/app --url=https://app.example.com [--health=/health] [--port=22]')}
    ${c.g('env add prod')}  ${c.dim('--api=https://coolify.example.com --uuid=<resource uuid>')}                 ${c.dim('Coolify — token in $COOLIFY_TOKEN')}
    ${c.g('env add prod')}  ${c.dim('--api=https://dokploy.example.com --application=<id> | --compose=<id>')}      ${c.dim('Dokploy — key in $DOKPLOY_API_KEY')}
    ${c.g('env add web')}   ${c.dim('--type=vercel [--prod] [--org=team_… --project=prj_…]')}                      ${c.dim('Vercel — token in $VERCEL_TOKEN')}
    ${c.g('env add site')}  ${c.dim('--type=netlify [--prod] [--site=<name|id>] [--dir=<folder>] [--no-build]')}      ${c.dim('Netlify — its own login, or $NETLIFY_AUTH_TOKEN')}
    ${c.g('env add pages')} ${c.dim('--type=cloudflare-pages --project=<name> [--prod] [--branch=<b>] [--account=<id>]')} ${c.dim('Cloudflare — wrangler login, or $CLOUDFLARE_API_TOKEN')}
    ${c.g('env add api')}   ${c.dim('--type=render --service=srv-… [--clear-cache]')}                              ${c.dim('Render — key in $RENDER_API_KEY')}
    ${c.g('env trust <name>')}        allow a platform environment to use its token on this machine (${c.g('env add')} does it; a clone's does not)
    ${c.g('env remove <name>')}
  A name is lowercase letters, digits, - and _. Every value is checked before it is written (a host cannot be an ssh option,
  a path cannot climb out, a compose file is a relative path). ${c.dim('--host')} makes the type ssh; otherwise it is compose.`,
  import: `${c.bold('spectoflow import jira')} ${c.dim('[login | logout | projects | filters] | (--project=KEY | --epic=KEY | --filter=ID | --jql="…" | --pick) [--all] [--as=task|request] [--update] [--dry-run] [--limit=N] [--json]')}\n
  Bring Jira Cloud issues into this project, on this machine (the markdown is written here, nothing goes through a server):
    ${c.g('import jira login')} ${c.dim('--site=https://your-team.atlassian.net --email=you@example.com')}  the API token comes from ${c.dim('$JIRA_API_TOKEN')}, ${c.dim('--token-stdin')} or a hidden prompt — never an argument; kept in ${c.dim('~/.spectoflow/jira.json')} (mode 0600)
    ${c.g('import jira projects')} / ${c.g('filters')}   what this account can see (the JQL picker); ${c.dim('--pick')} chooses from a numbered list
    ${c.g('import jira --project=PROJ')}    open issues of a project → tasks in ${c.dim('plans/jira.md')}; an Epic parent → the plan phase; the description → ${c.dim('specs/jira/<KEY>.md')}; a note ${c.dim('source: PROJ-12 <url>')} links back
  Run it again any time: an issue already imported is never duplicated (${c.dim('--update')} refreshes its title and status, forward only). ${c.dim('--as=request')} files not-started issues in the Requests tab.`,
  model: `${c.bold('spectoflow model')} ${c.dim('[show | list [--agent <a>] [--refresh] | set <agent> <id> [--persona <name> | --step <id>] | unset <agent> [--persona <name> | --step <id>]]')}\n
  Nothing used to pick a model: an agent ran on the account's default, which can be the most expensive one. ${c.g('config.json → models')} sets one:
    ${c.g('model set claude sonnet')}                    the project default — for every run the dashboard starts, and (for Claude Code, Gemini, OpenCode) the agent's own
                                           project file, so a terminal session follows it (Claude: ${c.dim('.claude/settings.local.json')}, personal; Codex: the line to add is printed)
    ${c.g('model set claude haiku --step develop')}      one workflow step (its id, as ${c.dim('spectoflow flow status')} shows it)
    ${c.g('model set claude opus --persona security-engineer')}   one persona (an agent of ${c.dim('.spectoflow/agents/')})
  For a dashboard run: the model chosen for that message > step > persona > default > the agent's own default. Only the agent's own registry command takes it
  (a custom runner string is run as written). Agents that can be given one: claude, codex, cursor, gemini, opencode, copilot. ${c.g('model list')} shows what to pick from — a
  custom id works too. Online dashboard callers cannot change it (it decides what a run costs).`,
  modules: `${c.bold('spectoflow modules')}\n  List the optional modules (analysis, architecture, security, e2e, governance, customization, devops, coolify, dokploy, vercel, netlify, cloudflare-pages, render, ux): installed ● or not ○.`,
  add: `${c.bold('spectoflow add')} ${c.dim('<module> [<module>…]')}\n  Install an optional module: its agents and skills, the Playwright MCP wiring for ${c.bold('e2e')}; workflow steps it\n  unlocks are switched on when the project fits them. Idempotent; a file of yours that differs is kept.`,
  remove: `${c.bold('spectoflow remove')} ${c.dim('<module> [<module>…]')}\n  Uninstall a module. A file you modified is never deleted (reported as kept); workflow steps that needed the\n  module are switched off.`,
  stop: `${c.bold('spectoflow stop')}\n  Stop the running dashboard (alias for ${c.g('spectoflow dashboard stop')}).`,
  config: `${c.bold('spectoflow config')} ${c.dim('[get <key> | set <key> <value>]')}\n
  Global settings that apply to every project on this machine, stored in ${c.dim('~/.spectoflow/config.json')}:
    ${c.g('dashboard.url')}     the dashboard projects talk to (default http://localhost:4319)
    ${c.g('dashboard.path')}    where the dashboard workspace lives (default ~/.spectoflow/dashboard)
    ${c.g('defaults.agent')}    ${c.g('defaults.language')}  ${c.g('defaults.mode')}  ${c.g('defaults.design')}   seeds for ${c.g('spectoflow init')}
  A project's own .spectoflow/config.json always wins over these defaults.`,
};
const showHelp = (name) => console.log('\n' + HELP[name].trim() + '\n');

// ---- dispatch ---------------------------------------------------------------
const fns = {
  init, update, dashboard, stop: stopDashboard, modules: modulesCmd, add: () => moduleChange('add'), remove: () => moduleChange('remove'), status, list: listAll, help, version,
  projects: projectsCmd,
  config: configCmd,
  mcp: () => require('../lib/mcp-server').serve({ version: VERSION }),
  brain: brainCmd,
  runners: runnersCmd,
  deliver: deliverCli, env: deliverCli,
  repo: repoCli, ci: repoCli,
  import: importCmd,
  policy: policyCli,
  task: taskCli,
  bring: bringCli,
  ask: askCli,
  tab: tabCli,
  model: modelCli,
  agents: () => { console.log(wordmark()); printAgents(false); },
  skills: () => { console.log(wordmark()); printSkills(false); },
  workflow: workflowCmd,
  context: contextCmd,
  next: () => flowCli(), done: () => flowCli(), flow: () => flowCli(),
  skill: () => runCustomize('skill'),
  agent: () => runCustomize('agent'),
};
const wantsHelp = argv.slice(1).some((a) => a === '-h' || a === '--help');

if (['-v', '-V', '--version', 'version'].includes(cmd)) version();
else if (['-h', '--help', 'help'].includes(cmd)) help();
else if (fns[cmd] && wantsHelp && HELP[cmd]) showHelp(cmd);
else if (fns[cmd]) fns[cmd]();
else help();
