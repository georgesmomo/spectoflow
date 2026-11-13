'use strict';
// The per-run sandbox (D87): what each setting means, how each agent's own sandbox is driven, the docker wrapper, and the pipeline —
// yolo needs a sandbox, a remote run gets one when it can, and "no sandbox here" is said plainly, never a silent downgrade.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
require('./helpers/allow-runners'); // (an isolated SPECTOFLOW_HOME for this process)
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sandbox = require('../lib/sandbox');
const permissions = require('../lib/permissions');
const worktree = require('../lib/worktree');
const store = require('../lib/store');
const { startRun } = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');
const { tmpDir } = require('./helpers/tmp');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const OK = { ok: true, reason: 'stub sandbox' };
const NO = { ok: false, code: 'sandbox-unavailable', reason: 'stub: nothing here' };
const avail = (agent, docker) => { sandbox.testing.avail = { agent, docker }; };
afterEach(() => { sandbox.testing.avail = null; sandbox.clearCache(); });

// ---- settings --------------------------------------------------------------------------------------------------------------

test('settings: defaults, and only valid values survive; validate refuses the rest', () => {
  const d = sandbox.settings({});
  assert.deepStrictEqual([d.mode, d.network, d.allowDomains, d.docker.image, d.docker.network, d.docker.shareLogin], ['auto', 'restricted', [], 'spectoflow-runner', 'default', true]);
  const s = sandbox.settings({ sandbox: 'docker', sandboxNetwork: 'open', sandboxAllowDomains: ['ok.example.com', 'not a host', 7], sandboxDocker: { image: 'my/img:1', network: 'none', memory: '2g', cpus: 2, mounts: ['/a:/a:ro', 'relative:/b', '/c:/c'], shareLogin: false } });
  assert.deepStrictEqual([s.mode, s.network, s.allowDomains, s.docker.image, s.docker.network, s.docker.memory, s.docker.cpus, s.docker.mounts, s.docker.shareLogin], ['docker', 'open', ['ok.example.com'], 'my/img:1', 'none', '2g', 2, ['/a:/a:ro', '/c:/c'], false]);
  assert.strictEqual(sandbox.settings({ sandbox: 'whatever', sandboxNetwork: 'x' }).mode, 'auto');
  assert.strictEqual(sandbox.validate({ sandbox: 'docker', sandboxNetwork: 'open', sandboxAllowDomains: ['*.npmjs.org'], sandboxDocker: { image: 'x', mounts: ['/a:/b'] } }), null);
  for (const bad of [{ sandbox: 'yes' }, { sandboxNetwork: 'wide' }, { sandboxAllowDomains: ['a b'] }, { sandboxAllowDomains: 'x' }, { sandboxDocker: [] }, { sandboxDocker: { image: '-rm -rf' } }, { sandboxDocker: { network: 'host' } }, { sandboxDocker: { mounts: ['/a'] } }, { sandboxDocker: { mounts: ['/a:/b:rw,x'] } }]) assert.ok(sandbox.validate(bad), JSON.stringify(bad));
});

test('settings.save: sandbox settings are set locally, validated (400), reset to defaults by "auto"/"restricted"/null — and a remote caller cannot touch them', async () => {
  const d = tmpDir('stf-sbx-set-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), '{"mode":"semi","agent":"claude"}');
  const read = () => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
  const ctx = { emit: () => {} };
  await ops['settings.save'](d, { sandbox: 'docker', sandboxNetwork: 'open', sandboxAllowDomains: ['a.example.com'], sandboxDocker: { image: 'x/y' } }, ctx);
  assert.deepStrictEqual([read().sandbox, read().sandboxNetwork, read().sandboxAllowDomains, read().sandboxDocker], ['docker', 'open', ['a.example.com'], { image: 'x/y' }]);
  await assert.rejects(() => ops['settings.save'](d, { sandbox: 'nope' }, ctx), (e) => e.status === 400);
  await ops['settings.save'](d, { sandbox: 'off' }, { emit: () => {}, remote: true });
  assert.strictEqual(read().sandbox, 'docker', 'a remote caller cannot switch the sandbox off');
  await ops['settings.save'](d, { sandbox: 'auto', sandboxNetwork: 'restricted', sandboxAllowDomains: null, sandboxDocker: null }, ctx);
  assert.deepStrictEqual([read().sandbox, read().sandboxNetwork, read().sandboxAllowDomains, read().sandboxDocker], [undefined, undefined, undefined, undefined]);
  const p = await ops['project.read'](d, {}, ctx);
  assert.deepStrictEqual([p.sandbox.setting, p.sandbox.network, p.sandbox.agent], ['auto', 'restricted', 'claude']);
  assert.strictEqual(typeof p.sandbox.available, 'boolean');
  assert.strictEqual(p.policy.exists, false);
  assert.strictEqual(p.policy.builtin[0].paths[0], '.spectoflow/policy.md');
});

// ---- what this machine can do ------------------------------------------------------------------------------------------------

test('agentAvailability: Claude needs bubblewrap + socat + a user namespace on Linux, Seatbelt on macOS, nothing on Windows or WSL1; Codex ships its own', () => {
  const on = (list) => (b) => list.includes(b);
  const linux = (o) => sandbox.agentAvailability('claude', { platform: 'linux', release: '6.1.0', onPath: on(['bwrap', 'socat', 'unshare']), userns: () => ({ ok: true }), ...o });
  assert.strictEqual(linux().ok, true);
  assert.match(linux({ onPath: on(['socat']) }).reason, /needs bwrap on Linux \(apt install bubblewrap socat\)/);
  assert.match(linux({ onPath: on([]) }).reason, /needs bwrap and socat/);
  const noNs = linux({ userns: () => ({ ok: false }) });
  assert.strictEqual(noNs.ok, false);
  assert.match(noNs.reason, /does not let a process create the user namespace/, 'found with a real run: bwrap and socat were installed, every command was refused');
  assert.strictEqual(noNs.code, 'sandbox-unavailable');
  assert.match(linux({ release: '4.4.0-19041-Microsoft' }).reason, /WSL1/);
  assert.strictEqual(linux({ release: '5.15.0-microsoft-standard-WSL2' }).ok, true);
  assert.strictEqual(sandbox.agentAvailability('claude', { platform: 'darwin' }).ok, true);
  assert.match(sandbox.agentAvailability('claude', { platform: 'win32' }).reason, /no agent sandbox on native Windows/);
  assert.strictEqual(sandbox.agentAvailability('codex', { platform: 'linux', probe: () => ({ ok: true }) }).ok, true);
  const cx = sandbox.agentAvailability('codex', { platform: 'linux', probe: () => ({ ok: false, why: 'bwrap: no permissions' }) });
  assert.match(cx.reason, /Codex's sandbox cannot start here \(bwrap: no permissions\)/);
  assert.match(sandbox.agentAvailability('cursor', { platform: 'linux' }).reason, /cursor has no sandbox spectoflow can drive/);
});

test('dockerAvailability: installed, daemon reachable, image present — each missing piece says so', () => {
  const exec = (fail) => (cmd, args) => { const key = args.slice(0, 2).join(' '); if (fail === 'enoent') { const e = new Error('x'); e.code = 'ENOENT'; throw e; } if (fail === 'daemon' && args[0] === 'info') throw new Error('down'); if (fail === 'image' && args[0] === 'image') throw new Error('none'); return key; };
  assert.deepStrictEqual(sandbox.dockerAvailability('img', { exec: exec() }), { ok: true, reason: 'docker (img)' });
  assert.match(sandbox.dockerAvailability('img', { exec: exec('enoent') }).reason, /docker is not installed/);
  assert.match(sandbox.dockerAvailability('img', { exec: exec('daemon') }).reason, /Docker daemon is not reachable/);
  assert.match(sandbox.dockerAvailability('img', { exec: exec('image') }).reason, /the image "img" is not on this machine \(build it: docker build -f runner\/Dockerfile -t spectoflow-runner \.\)/);
});

// ---- the decision ------------------------------------------------------------------------------------------------------------

test('decide: which runs deserve a sandbox, and what happens when none can be used', () => {
  const d = (o) => sandbox.decide({ agent: 'claude', projectMode: 'semi', profile: 'build', avail: { agent: OK, docker: OK }, ...o });
  // auto: only remote and yolo runs
  assert.deepStrictEqual([d({ cfg: {} }).want, d({ cfg: {} }).kind], [false, 'none']);
  assert.deepStrictEqual([d({ cfg: {}, remote: true }).want, d({ cfg: {}, remote: true }).kind, d({ cfg: {}, remote: true }).ok], [true, 'agent', true]);
  assert.deepStrictEqual([d({ cfg: {}, profile: 'yolo' }).kind], ['agent']);
  // explicit settings apply to every run
  assert.strictEqual(d({ cfg: { sandbox: 'agent' } }).kind, 'agent');
  assert.strictEqual(d({ cfg: { sandbox: 'docker' } }).kind, 'docker');
  // off: never
  assert.deepStrictEqual([d({ cfg: { sandbox: 'off' }, remote: true, profile: 'yolo' }).want, d({ cfg: { sandbox: 'off' }, remote: true }).refuse], [false, undefined]);
  // not available
  const none = { avail: { agent: NO, docker: NO } };
  const yoloLocal = d({ cfg: {}, profile: 'yolo', ...none });
  assert.deepStrictEqual([yoloLocal.want, yoloLocal.ok, yoloLocal.code, yoloLocal.refuse], [true, false, 'sandbox-unavailable', undefined], 'a local yolo run is not refused: permissions falls it back to deliver');
  assert.strictEqual(d({ cfg: {}, remote: true, ...none }).refuse, undefined, 'a remote run in a normal mode goes ahead, unsandboxed — and says so');
  assert.match(d({ cfg: {}, remote: true, projectMode: 'yolo', ...none }).refuse, /^sandbox-unavailable: this project runs in yolo mode, so a run started from the online dashboard needs a sandbox — stub: nothing here/);
  assert.match(d({ cfg: { sandbox: 'agent' }, ...none }).refuse, /^sandbox-unavailable: the agent sandbox is set, but stub: nothing here/);
  assert.match(d({ cfg: { sandbox: 'docker' }, ...none }).refuse, /^sandbox-unavailable: the docker sandbox is set, but /);
  // a custom runner command: its own sandbox cannot be driven
  const custom = sandbox.decide({ cfg: {}, agent: 'claude', remote: true, projectMode: 'yolo', profile: 'build', custom: true });
  assert.match(custom.refuse, /custom command from config\.json/);
});

// ---- driving the agent's own sandbox -----------------------------------------------------------------------------------------

test('Claude Code: one --settings JSON — sandbox on, fail closed, no unsandboxed retries, secrets unreadable, a network allow-list', () => {
  const j = JSON.parse(sandbox.claudeSettings({ network: 'restricted', allowDomains: ['x.example.com'], autoAllowBash: false }));
  assert.deepStrictEqual([j.sandbox.enabled, j.sandbox.failIfUnavailable, j.sandbox.allowUnsandboxedCommands, j.sandbox.autoAllowBashIfSandboxed], [true, true, false, false]);
  assert.ok(j.sandbox.filesystem.denyRead.includes('~/.ssh') && j.sandbox.filesystem.denyRead.includes('~/.aws') && j.sandbox.filesystem.denyRead.includes('~/.claude'));
  assert.ok(j.sandbox.network.allowedDomains.includes('registry.npmjs.org') && j.sandbox.network.allowedDomains.includes('x.example.com'));
  assert.ok(!j.sandbox.network.allowedDomains.includes('github.com'), 'github.com is a way to push code out');
  assert.strictEqual(j.sandbox.network.strictAllowlist, true);
  assert.strictEqual(JSON.parse(sandbox.claudeSettings({ network: 'open', autoAllowBash: true })).sandbox.network, undefined);
  assert.strictEqual(JSON.parse(sandbox.claudeSettings({ network: 'open', autoAllowBash: true })).sandbox.autoAllowBashIfSandboxed, true);
  const a = sandbox.agentArgs({ agent: 'claude', profile: 'yolo', network: 'restricted' });
  assert.strictEqual(a.args[0], '--settings');
  assert.strictEqual(JSON.parse(a.args[1]).sandbox.autoAllowBashIfSandboxed, true, 'yolo: nothing left to ask');
  assert.strictEqual(JSON.parse(sandbox.agentArgs({ agent: 'claude', profile: 'build', network: 'restricted' }).args[1]).sandbox.autoAllowBashIfSandboxed, false, 'build: the profile\'s allow-list stays the authority');
});

test('Codex: yolo stays "no questions asked" but contained (workspace-write), instead of --dangerously-bypass-approvals-and-sandbox', () => {
  const y = sandbox.agentArgs({ agent: 'codex', profile: 'yolo', network: 'restricted' });
  assert.deepStrictEqual(y.args, ['--sandbox', 'workspace-write', '-c', 'approval_policy="never"']);
  assert.ok(y.replaces.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.deepStrictEqual(sandbox.agentArgs({ agent: 'codex', profile: 'yolo', network: 'open' }).args.slice(-2), ['-c', 'sandbox_workspace_write.network_access=true']);
  assert.deepStrictEqual(sandbox.agentArgs({ agent: 'codex', profile: 'build', network: 'restricted' }), { args: [], replaces: [] }, 'build is workspace-write already');
  assert.strictEqual(sandbox.agentArgs({ agent: 'cursor', profile: 'build', network: 'open' }), null);
});

test('prepare: the registry command with the sandbox arguments added (and the flags they replace removed); the decision says what ran', () => {
  // a hand-made yolo permission, to show the replacement
  const yolo = { parts: ['codex', 'exec', '--json', '--dangerously-bypass-approvals-and-sandbox'], profile: 'yolo', applied: true };
  const dec = sandbox.decide({ cfg: {}, agent: 'codex', remote: false, profile: 'yolo', avail: { agent: OK } });
  const sb = sandbox.prepare({ decision: dec, agent: 'codex', perm: yolo, cwd: '/x' });
  assert.deepStrictEqual(sb.parts, ['codex', 'exec', '--json', '--sandbox', 'workspace-write', '-c', 'approval_policy="never"']);
  assert.deepStrictEqual([sb.record.kind, sb.record.reason], ['agent', 'stub sandbox']);
  // nothing in question: untouched, no record
  const plain = sandbox.prepare({ decision: sandbox.decide({ cfg: {}, agent: 'claude', profile: 'build' }), agent: 'claude', perm: { parts: ['claude', '-p'], profile: 'build', applied: true }, cwd: '/x' });
  assert.deepStrictEqual([plain.parts, plain.record], [['claude', '-p'], null]);
  // wanted and impossible: kept as is, with the code
  const miss = sandbox.prepare({ decision: sandbox.decide({ cfg: {}, agent: 'claude', remote: true, profile: 'build', avail: { agent: NO } }), agent: 'claude', perm: { parts: ['claude', '-p'], profile: 'build', applied: true }, cwd: '/x' });
  assert.deepStrictEqual([miss.parts, miss.record.kind, miss.record.code, miss.refuse], [['claude', '-p'], 'none', 'sandbox-unavailable', undefined]);
});

// ---- docker -------------------------------------------------------------------------------------------------------------------

test('dockerRun: the worktree only, the repository read-only except this worktree\'s own git folder, named variables only, host user, no socket', () => {
  const ds = sandbox.settings({ sandboxDocker: { image: 'img:1', network: 'none', memory: '1g', cpus: 1.5, mounts: ['/extra:/extra:ro'] } }).docker;
  const home = tmpDir('stf-sbx-home-');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude.json'), '{}');
  const r = sandbox.dockerRun({ parts: ['claude', '-p', 'do it'], cwd: '/w/T-1', repo: { commonDir: '/repo/.git', gitDir: '/repo/.git/worktrees/T-1' }, settings: ds, env: ['ANTHROPIC_API_KEY', 'TERM'], agent: 'claude', uid: 1000, gid: 1001, name: 'stf-run-x', home });
  const a = r.args;
  assert.strictEqual(r.command, 'docker');
  assert.deepStrictEqual(a.slice(0, 6), ['run', '--rm', '-i', '--init', '--cap-drop=ALL', '--security-opt=no-new-privileges']);
  const has = (...seq) => a.some((_, i) => seq.every((x, j) => a[i + j] === x));
  assert.ok(has('--user', '1000:1001') && has('--network', 'none') && has('--memory', '1g') && has('--cpus', '1.5') && has('--name', 'stf-run-x'));
  assert.ok(has('-v', '/w/T-1:/w/T-1') && has('-w', '/w/T-1'));
  assert.ok(has('-v', '/repo/.git:/repo/.git:ro') && has('-v', '/repo/.git/worktrees/T-1:/repo/.git/worktrees/T-1'));
  assert.ok(has('-v', `${path.join(home, '.claude')}:/home/sandbox/.claude`) && has('-v', `${path.join(home, '.claude.json')}:/home/sandbox/.claude.json`), 'the agent\'s own login, when it is shared');
  assert.ok(has('-v', '/extra:/extra:ro'));
  assert.ok(has('-e', 'ANTHROPIC_API_KEY') && has('-e', 'TERM'));
  assert.ok(!a.some((x) => /docker\.sock/.test(x)), 'no Docker socket');
  assert.ok(!a.some((x) => /=sk-/.test(x)), 'a variable is named, its value never travels on the command line');
  assert.deepStrictEqual(a.slice(-4), ['img:1', 'claude', '-p', 'do it']);
  const noLogin = sandbox.dockerRun({ parts: ['claude'], cwd: '/w', settings: { ...ds, shareLogin: false }, agent: 'claude', home }).args;
  assert.ok(!noLogin.some((x) => /\.claude/.test(x) && x.startsWith('/')), 'no login mounted when it is not shared');
});

test('repoMounts: a linked worktree needs its git folder and the repository\'s; a plain repository needs neither', () => {
  const top = fs.realpathSync(tmpDir('stf-sbx-repo-'));
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'a@b.c'); git(top, 'config', 'user.name', 'A');
  fs.writeFileSync(path.join(top, 'f'), 'x'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'i');
  assert.strictEqual(sandbox.repoMounts(top), null);
  const made = worktree.create(top, 'T-1');
  const m = sandbox.repoMounts(made.path);
  assert.strictEqual(fs.realpathSync(m.commonDir), fs.realpathSync(path.join(top, '.git')));
  assert.ok(m.gitDir.endsWith(path.join('worktrees', 'T-1')));
  assert.strictEqual(sandbox.repoMounts(tmpDir('stf-sbx-nogit-')), null);
});

// ---- through the runner -------------------------------------------------------------------------------------------------------

function withStubAgents(fn) {
  const bin = tmpDir('stf-sbx-bin-');
  const out = path.join(bin, 'argv.json');
  for (const name of ['claude', 'codex']) {
    const f = path.join(bin, name);
    fs.writeFileSync(f, `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\nconsole.log('ok');\n`);
    fs.chmodSync(f, 0o755);
  }
  // a stub `docker`: records what it was asked to run, answers `info` / `image inspect`, and runs nothing
  const dk = path.join(bin, 'docker');
  fs.writeFileSync(dk, `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nif (a[0] === 'run') { require('fs').writeFileSync(${JSON.stringify(path.join(bin, 'docker-argv.json'))}, JSON.stringify(a)); console.log('from the container'); }\nprocess.exit(0);\n`);
  fs.chmodSync(dk, 0o755);
  const prev = process.env.PATH;
  process.env.PATH = bin + path.delimiter + prev;
  return Promise.resolve(fn(out, path.join(bin, 'docker-argv.json'))).finally(() => { process.env.PATH = prev; });
}
function repoWithWorktree(cfg) {
  const top = fs.realpathSync(tmpDir('stf-sbx-wt-'));
  fs.mkdirSync(path.join(top, '.spectoflow'));
  fs.writeFileSync(path.join(top, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', ...cfg }));
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'a@b.c'); git(top, 'config', 'user.name', 'A');
  fs.writeFileSync(path.join(top, 'f.txt'), 'x\n'); git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'i');
  return { top, made: worktree.create(top, 'T-5') };
}
function project(agent, cfg = {}) {
  const root = tmpDir('stf-sbx-run-');
  fs.mkdirSync(path.join(root, '.spectoflow'));
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify({ agent, ...cfg }));
  return root;
}
const runToEnd = (root, o) => new Promise((resolve) => { const events = []; const r = startRun(root, o, (e) => { events.push(e); if (e.type === 'run-end') resolve({ r, events }); }); if (r.error) resolve({ r, events }); });
const argvOf = (out) => JSON.parse(fs.readFileSync(out, 'utf8'));
const lastRun = (root) => store.readRuntime(root).agents.at(-1);

test('startRun: yolo in an isolated worktree runs with full trust INSIDE the agent\'s sandbox when there is one', () => withStubAgents(async (out) => {
  const { top, made } = repoWithWorktree({ mode: 'yolo' });
  avail(OK);
  const { r } = await runToEnd(top, { prompt: 'x', agent: 'claude', task: 'T-5', cwd: made.cwd });
  assert.ifError(r.error);
  const argv = argvOf(out);
  const i = argv.indexOf('--settings');
  assert.ok(i > 0, 'the sandbox settings are on the command line');
  const settings = JSON.parse(argv[i + 1]);
  assert.deepStrictEqual([settings.sandbox.enabled, settings.sandbox.failIfUnavailable, settings.sandbox.autoAllowBashIfSandboxed], [true, true, true]);
  assert.ok(argv.includes('bypassPermissions'), 'yolo: full trust');
  assert.strictEqual(argv.at(-1), 'x', 'the prompt is still last');
  const run = lastRun(top);
  assert.strictEqual(run.profile, 'yolo');
  assert.deepStrictEqual([run.sandbox.kind, run.sandbox.reason], ['agent', 'stub sandbox']);
}));

test('startRun: yolo with NO sandbox available falls back to deliver — said once, with the code — never a silent yolo', () => withStubAgents(async (out) => {
  const { top, made } = repoWithWorktree({ mode: 'yolo' });
  avail(NO);
  const events = [];
  const first = await runToEnd(top, { prompt: 'x', agent: 'claude', task: 'T-5', cwd: made.cwd });
  events.push(...first.events);
  const argv = argvOf(out);
  assert.ok(!argv.includes('bypassPermissions') && !argv.includes('--settings'), argv.join(' '));
  assert.ok(argv.includes('acceptEdits') && argv.includes('Bash(docker *)'), 'the deliver profile');
  const run = lastRun(top);
  assert.strictEqual(run.profile, 'deliver');
  assert.deepStrictEqual([run.sandbox.kind, run.sandbox.code, run.sandbox.reason], ['none', 'sandbox-unavailable', 'stub: nothing here']);
  await runToEnd(top, { prompt: 'again', agent: 'claude', task: 'T-5', cwd: made.cwd });
  const notes = store.readRuntime(top).messages.filter((m) => m.role === 'sandbox');
  assert.strictEqual(notes.length, 1, 'said once');
  assert.match(notes[0].text, /yolo mode needs a sandbox and none can be used here \(sandbox-unavailable: stub: nothing here\) — runs use the deliver profile/);
  // sandbox "off" is the owner's choice: yolo is back, no note
  const off = repoWithWorktree({ mode: 'yolo', sandbox: 'off' });
  await runToEnd(off.top, { prompt: 'x', agent: 'claude', task: 'T-5', cwd: off.made.cwd });
  assert.ok(argvOf(out).includes('bypassPermissions'));
}));

test('startRun: a remote run in a yolo project is REFUSED when no sandbox is available; in a normal mode it runs unsandboxed and says so; with one it is sandboxed', () => withStubAgents(async (out) => {
  const yolo = project('claude', { mode: 'yolo' });
  avail(NO);
  const refused = startRun(yolo, { prompt: 'x', agent: 'claude', remote: true }, () => {});
  assert.match(refused.error, /^sandbox-unavailable: this project runs in yolo mode, so a run started from the online dashboard needs a sandbox/);
  assert.strictEqual(refused.sandboxUnavailable, true);
  assert.strictEqual((store.readRuntime(yolo).agents || []).length, 0, 'nothing was started');
  // normal mode, nothing to contain it: it runs as before (build profile) and the run says it was not sandboxed
  const semi = project('claude', { mode: 'semi' });
  const a = await runToEnd(semi, { prompt: 'x', agent: 'claude', remote: true });
  assert.ifError(a.r.error);
  assert.ok(!argvOf(out).includes('--settings'));
  assert.deepStrictEqual([lastRun(semi).sandbox.kind, lastRun(semi).sandbox.code], ['none', 'sandbox-unavailable']);
  assert.ok(store.readRuntime(semi).messages.some((m) => m.role === 'sandbox' && /Runs from the online dashboard are not sandboxed here/.test(m.text)));
  // with a sandbox: remote runs get it, whatever the mode, and never more than build
  avail(OK);
  const b = await runToEnd(yolo, { prompt: 'x', agent: 'claude', remote: true });
  assert.ifError(b.r.error);
  const argv = argvOf(out);
  assert.ok(argv.includes('--settings') && !argv.includes('bypassPermissions'));
  assert.strictEqual(JSON.parse(argv[argv.indexOf('--settings') + 1]).sandbox.autoAllowBashIfSandboxed, false, 'the build profile\'s allow-list stays in charge');
  assert.strictEqual(lastRun(yolo).sandbox.kind, 'agent');
}));

test('startRun: Codex remote runs get workspace-write (network off unless sandboxNetwork is open); yolo becomes contained instead of bypassing the sandbox', () => withStubAgents(async (out) => {
  const { top, made } = repoWithWorktree({ mode: 'yolo', agent: 'codex' });
  avail(OK);
  await runToEnd(top, { prompt: 'x', agent: 'codex', task: 'T-5', cwd: made.cwd });
  const a = argvOf(out);
  assert.ok(a.includes('workspace-write') && !a.includes('--dangerously-bypass-approvals-and-sandbox'), a.join(' '));
  assert.strictEqual(lastRun(top).profile, 'yolo');
  const open = repoWithWorktree({ mode: 'yolo', agent: 'codex', sandboxNetwork: 'open' });
  await runToEnd(open.top, { prompt: 'x', agent: 'codex', task: 'T-5', cwd: open.made.cwd });
  assert.ok(argvOf(out).includes('sandbox_workspace_write.network_access=true'));
}));

test('startRun: an explicit "agent" or "docker" setting that cannot be honoured refuses EVERY run — never quietly ignored', () => withStubAgents(async () => {
  avail(NO, NO);
  for (const setting of ['agent', 'docker']) {
    const d = project('claude', { mode: 'semi', sandbox: setting });
    const r = startRun(d, { prompt: 'x', agent: 'claude' }, () => {});
    assert.match(r.error, new RegExp(`^sandbox-unavailable: the ${setting} sandbox is set`), setting);
  }
}));

test('startRun with sandbox "docker": the whole agent process runs in `docker run` — the worktree mounted, the prompt last, the container named for cleanup', () => withStubAgents(async (out, dockerOut) => {
  const { top, made } = repoWithWorktree({ mode: 'semi', sandbox: 'docker', sandboxDocker: { image: 'my-agent-image' } });
  avail(undefined, { ok: true, reason: 'docker (my-agent-image)' });
  const { r, events } = await runToEnd(top, { prompt: 'build it', agent: 'claude', task: 'T-5', cwd: made.cwd });
  assert.ifError(r.error);
  assert.ok(!fs.existsSync(out), 'the agent was not started on the host');
  const a = JSON.parse(fs.readFileSync(dockerOut, 'utf8'));
  assert.strictEqual(a[0], 'run');
  const has = (...seq) => a.some((_, i) => seq.every((x, j) => a[i + j] === x));
  assert.ok(has('-v', `${made.cwd}:${made.cwd}`) && has('-w', made.cwd));
  assert.ok(a.some((x) => /^stf-run-r/.test(x)), 'named, so a stop can remove it');
  const k = a.indexOf('my-agent-image');
  assert.ok(k > 0);
  assert.strictEqual(a[k + 1], 'claude');
  assert.strictEqual(a.at(-1), 'build it');
  assert.ok(has('-v', `${path.join(top, '.git')}:${path.join(top, '.git')}:ro`), 'the repository read-only');
  assert.deepStrictEqual([lastRun(top).sandbox.kind, lastRun(top).sandbox.image], ['docker', 'my-agent-image']);
  assert.ok(events.some((e) => e.type === 'run-end' && e.sandbox && e.sandbox.kind === 'docker'));
  assert.ok(events.some((e) => e.type === 'run-line' && /from the container/.test(e.chunk)));
}));

test('permissions.resolveProfile: yolo needs a sandbox unless the owner turned it off; a read step stays read', () => {
  const r = (o) => permissions.resolveProfile({ mode: 'yolo', profile: 'build', isolated: true, ...o });
  assert.strictEqual(r({}).profile, 'yolo', 'no sandbox layer asked: the older behaviour');
  assert.strictEqual(r({ sandbox: { ok: true, mode: 'auto', reason: 'x' } }).profile, 'yolo');
  assert.match(r({ sandbox: { ok: true, mode: 'auto', reason: 'Claude Code sandbox (bubblewrap)' } }).reason, /sandboxed \(Claude Code sandbox/);
  const miss = r({ sandbox: { ok: false, mode: 'auto', reason: 'nothing here' } });
  assert.strictEqual(miss.profile, 'deliver');
  assert.match(miss.reason, /^sandbox-unavailable: yolo needs an OS sandbox and none can be used \(nothing here\)/);
  assert.strictEqual(r({ sandbox: { ok: false, mode: 'off', reason: 'off' } }).profile, 'yolo');
  assert.strictEqual(r({ profile: 'read', sandbox: { ok: false, mode: 'auto', reason: 'x' } }).profile, 'read');
  assert.strictEqual(r({ isolated: false, sandbox: { ok: true, mode: 'auto', reason: 'x' } }).profile, 'deliver');
  assert.strictEqual(r({ remote: true, sandbox: { ok: true, mode: 'auto', reason: 'x' } }).profile, 'build');
});
