'use strict';
/*
 * Per-run sandbox (D87): the agent process of a run that deserves it — started by a remote caller (the online dashboard), or in
 * `yolo` mode — runs contained, on top of the isolated worktree it already works in (lib/worktree.js, lib/permissions.js).
 *
 *   config.json → sandbox        "auto" (default) | "agent" | "docker" | "off"        (this machine only — never writable online)
 *                  sandboxNetwork  "restricted" (default) | "open"                       package registries only, or anything
 *                  sandboxAllowDomains  ["host", "*.host"]                               added to the registries a restricted run may reach
 *                  sandboxDocker   { image, network: "default"|"none", memory, cpus, mounts: ["host:container[:ro]"], shareLogin }
 *
 *   agent    the agent's OWN OS sandbox — what its vendor ships and documents, driven with flags verified against the CLI's
 *            `--help` and official docs (never a re-implementation):
 *              Claude Code  `--settings '{"sandbox":{"enabled":true,"failIfUnavailable":true,…}}'` — Bash commands run under
 *                           bubblewrap (Linux, WSL2) or Seatbelt (macOS): writes only in the working folder, a deny list of the
 *                           places credentials live, a network allow-list. Needs `bwrap` + `socat` on Linux.
 *              Codex        `--sandbox workspace-write` (Landlock / bubblewrap / Seatbelt) — also what its `build` profile
 *                           already is; `yolo` becomes "no questions asked, still contained" instead of
 *                           `--dangerously-bypass-approvals-and-sandbox`.
 *   docker   the whole agent process in a container: `docker run --rm` with only the worktree mounted (plus the repository's git
 *            data read-only), only the environment variables the run needs, a configurable network, as the host user, no Docker
 *            socket. The image holds the agent CLI — the team runner image (runner/Dockerfile, `spectoflow-runner`) by default.
 *   off      the owner opted out: nothing added.
 *
 * "auto" sandboxes remote runs and yolo runs with the agent's own sandbox when it can be used. When it cannot — Windows, no
 * bubblewrap, an agent with no sandbox, a custom runner command — the answer is `sandbox-unavailable`, said plainly:
 *   yolo (local)        falls back to the `deliver` profile (what yolo meant before a sandbox existed for a non-isolated run)
 *   a remote run        in a project set to yolo: refused. Otherwise it runs as before (profile build, allow-listed commands),
 *                       unsandboxed, and the run record says so.
 *   "agent" or "docker" set explicitly and not usable: every run is refused — an explicit request is never quietly ignored.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const detect = require('./detect');

// Tests pin what the machine can do: `testing.avail = { agent: { ok, reason }, docker: { ok, reason } }` (null = ask the machine).
const testing = { avail: null };
const MODES = ['auto', 'agent', 'docker', 'off'];
const NETWORKS = ['restricted', 'open'];
const DEFAULT_IMAGE = 'spectoflow-runner';
// What a restricted run may reach: the package registries a build needs. Not github.com: that is a way to push code out.
const REGISTRY_DOMAINS = [
  'registry.npmjs.org', '*.npmjs.org', 'registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'static.crates.io', 'index.crates.io',
  'proxy.golang.org', 'sum.golang.org', 'repo.maven.apache.org', 'rubygems.org', 'index.rubygems.org', 'repo.packagist.org',
];
// The places credentials live: a command run by the agent must not be able to read them (a prompt-injected `cat ~/.ssh/id_ed25519`).
const SECRET_PATHS = ['~/.ssh', '~/.aws', '~/.gnupg', '~/.azure', '~/.kube', '~/.netrc', '~/.git-credentials', '~/.config/gcloud', '~/.config/gh', '~/.docker', '~/.claude', '~/.codex'];

// ---- settings --------------------------------------------------------------------------------------------------------

const DOMAIN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,199}$/;

// A settings patch's sandbox keys → null when fine, else why not (config.json is also edited by hand: read() is tolerant).
function validate(patch) {
  if (patch.sandbox !== undefined && patch.sandbox !== null && !MODES.includes(patch.sandbox)) return `sandbox must be one of ${MODES.join(', ')}.`;
  if (patch.sandboxNetwork !== undefined && patch.sandboxNetwork !== null && !NETWORKS.includes(patch.sandboxNetwork)) return `sandboxNetwork must be ${NETWORKS.join(' or ')}.`;
  if (patch.sandboxAllowDomains !== undefined && patch.sandboxAllowDomains !== null && !(Array.isArray(patch.sandboxAllowDomains) && patch.sandboxAllowDomains.length <= 50 && patch.sandboxAllowDomains.every((d) => typeof d === 'string' && DOMAIN_RE.test(d.toLowerCase())))) return 'sandboxAllowDomains must be a list of host names like "registry.example.com" or "*.example.com".';
  if (patch.sandboxDocker !== undefined && patch.sandboxDocker !== null) {
    const d = patch.sandboxDocker;
    if (typeof d !== 'object' || Array.isArray(d)) return 'sandboxDocker must be an object.';
    if (d.image !== undefined && !(typeof d.image === 'string' && IMAGE_RE.test(d.image))) return 'sandboxDocker.image is not a valid image name.';
    if (d.network !== undefined && !['default', 'none'].includes(d.network)) return 'sandboxDocker.network must be "default" or "none".';
    if (d.mounts !== undefined && !(Array.isArray(d.mounts) && d.mounts.every((m) => mountOk(m)))) return 'sandboxDocker.mounts must be a list of "/absolute/host/path:/absolute/container/path[:ro]".';
  }
  return null;
}
function mountOk(m) { return typeof m === 'string' && /^\/[^:\0\s,]*:\/[^:\0\s,]*(:ro)?$/.test(m); }

// config.json → { mode, network, allowDomains, docker } with defaults and only valid values.
function settings(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const d = c.sandboxDocker && typeof c.sandboxDocker === 'object' ? c.sandboxDocker : {};
  return {
    mode: MODES.includes(c.sandbox) ? c.sandbox : 'auto',
    network: NETWORKS.includes(c.sandboxNetwork) ? c.sandboxNetwork : 'restricted',
    allowDomains: Array.isArray(c.sandboxAllowDomains) ? c.sandboxAllowDomains.filter((x) => typeof x === 'string' && DOMAIN_RE.test(x.toLowerCase())).slice(0, 50) : [],
    docker: {
      image: typeof d.image === 'string' && IMAGE_RE.test(d.image) ? d.image : DEFAULT_IMAGE,
      network: d.network === 'none' ? 'none' : 'default',
      memory: typeof d.memory === 'string' && /^\d{1,6}[bkmg]$/i.test(d.memory) ? d.memory : null,
      cpus: typeof d.cpus === 'number' && d.cpus > 0 && d.cpus <= 128 ? d.cpus : null,
      mounts: Array.isArray(d.mounts) ? d.mounts.filter(mountOk).slice(0, 20) : [],
      shareLogin: d.shareLogin !== false,
    },
  };
}

// ---- what can be used on this machine ----------------------------------------------------------------------------------

const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}
const clearCache = () => cache.clear();

function isWsl1(release = os.release()) { return /microsoft/i.test(release) && !/wsl2/i.test(release); }

// Can `agent`'s own sandbox be used here? → { ok, reason, code? }. Injectable for tests: { platform, onPath, release, probe }.
function agentAvailability(agent, o = {}) {
  const platform = o.platform || process.platform;
  const onPath = o.onPath || ((b) => detect.binOnPath(b));
  if (platform === 'win32') return { ok: false, code: 'sandbox-unavailable', reason: 'no agent sandbox on native Windows (run in WSL2 or use the docker sandbox)' };
  if (agent === 'claude') {
    if (platform === 'linux') {
      if (isWsl1(o.release)) return { ok: false, code: 'sandbox-unavailable', reason: 'Claude Code sandboxing does not work on WSL1' };
      const missing = ['bwrap', 'socat'].filter((b) => !onPath(b));
      if (missing.length) return { ok: false, code: 'sandbox-unavailable', reason: `Claude Code's sandbox needs ${missing.join(' and ')} on Linux (apt install bubblewrap socat)` };
      // bwrap and socat being installed is not enough: Claude's helper makes its own user namespace, which Ubuntu 24.04+
      // (AppArmor) and some container runtimes forbid — found with a real run, where every command was then refused. Try the same.
      const userns = o.userns || (() => cached('userns', 60000, () => {
        if (!onPath('unshare')) return { ok: true, unknown: true };
        const r = spawnSync('unshare', ['-Ur', 'true'], { timeout: 5000, windowsHide: true, stdio: 'ignore' });
        return { ok: r.status === 0 };
      }));
      if (!userns().ok) return { ok: false, code: 'sandbox-unavailable', reason: "this machine does not let a process create the user namespace Claude Code's sandbox needs (kernel.apparmor_restrict_unprivileged_userns / user.max_user_namespaces)" };
    } else if (platform !== 'darwin') return { ok: false, code: 'sandbox-unavailable', reason: `no Claude Code sandbox on ${platform}` };
    return { ok: true, reason: platform === 'darwin' ? 'Claude Code sandbox (Seatbelt)' : 'Claude Code sandbox (bubblewrap)' };
  }
  if (agent === 'codex') {
    if (platform === 'darwin') return { ok: true, reason: 'Codex sandbox (Seatbelt)' };
    if (platform !== 'linux') return { ok: false, code: 'sandbox-unavailable', reason: `no Codex sandbox on ${platform}` };
    // Codex bundles its Linux sandbox: ask it to run something (`codex sandbox -- true`), once a minute at most.
    const probe = o.probe || (() => cached('codex-sandbox', 60000, () => {
      const r = spawnSync('codex', ['sandbox', '--', 'true'], { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      return r.status === 0 ? { ok: true } : { ok: false, why: String(r.stderr || r.error || '').trim().split('\n').pop().slice(0, 160) };
    }));
    const p = probe();
    return p.ok ? { ok: true, reason: 'Codex sandbox (Landlock / bubblewrap)' } : { ok: false, code: 'sandbox-unavailable', reason: `Codex's sandbox cannot start here${p.why ? ` (${p.why})` : ''}` };
  }
  return { ok: false, code: 'sandbox-unavailable', reason: `${agent} has no sandbox spectoflow can drive (use the docker sandbox)` };
}

// Is Docker usable, and is the image there? → { ok, reason }. Injectable: { exec(cmd, args) → stdout, throws }.
function dockerAvailability(image, o = {}) {
  const exec = o.exec || ((cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
  const run = () => {
    try { exec('docker', ['info', '--format', '{{.ServerVersion}}']); } catch (e) { return { ok: false, code: 'sandbox-unavailable', reason: e && e.code === 'ENOENT' ? 'docker is not installed' : 'the Docker daemon is not reachable' }; }
    try { exec('docker', ['image', 'inspect', '--format', '{{.Id}}', image]); } catch { return { ok: false, code: 'sandbox-unavailable', reason: `the image "${image}" is not on this machine (build it: docker build -f runner/Dockerfile -t ${DEFAULT_IMAGE} .)` }; }
    return { ok: true, reason: `docker (${image})` };
  };
  return o.exec ? run() : cached('docker:' + image, 30000, run);
}

// ---- the decision ---------------------------------------------------------------------------------------------------------

// What the sandbox setting means for ONE run. in: { cfg, agent, remote, profile (what permissions.resolveProfile would pick without
// a sandbox), isolated, avail? (tests) }. → { mode, want, kind: 'agent'|'docker'|'none', ok, code?, reason, refuse?:string }
//   want    the run deserves a sandbox (remote, yolo, or one asked for explicitly)
//   ok      a sandbox is there to use (kind says which); not ok + want = sandbox-unavailable
function decide({ cfg, agent, remote = false, profile, projectMode, avail, custom = false } = {}) {
  const s = settings(cfg);
  const yolo = profile === 'yolo';
  const explicit = s.mode === 'agent' || s.mode === 'docker';
  const want = s.mode !== 'off' && (explicit || remote || yolo);
  const out = { mode: s.mode, want, kind: 'none', ok: false, reason: '', settings: s };
  if (s.mode === 'off') { out.reason = 'sandbox is off in config.json'; return out; }
  if (!want) { out.reason = 'not needed for this run'; return out; }
  const a = avail || testing.avail || {};
  if (s.mode === 'docker') {
    const d = a.docker || dockerAvailability(s.docker.image);
    if (d.ok) return { ...out, kind: 'docker', ok: true, reason: d.reason };
    return { ...out, code: 'sandbox-unavailable', reason: d.reason, refuse: `sandbox-unavailable: the docker sandbox is set, but ${d.reason}.` };
  }
  const g = a.agent || (custom ? { ok: false, code: 'sandbox-unavailable', reason: 'this agent runs a custom command from config.json, whose own sandbox spectoflow cannot drive (use the docker sandbox)' } : agentAvailability(agent));
  if (g.ok) return { ...out, kind: 'agent', ok: true, reason: g.reason };
  const res = { ...out, code: 'sandbox-unavailable', reason: g.reason };
  if (s.mode === 'agent') res.refuse = `sandbox-unavailable: the agent sandbox is set, but ${g.reason}.`;
  else if (remote && projectMode === 'yolo') res.refuse = `sandbox-unavailable: this project runs in yolo mode, so a run started from the online dashboard needs a sandbox — ${g.reason}.`;
  return res;
}

// ---- applying it: the agent's own sandbox ----------------------------------------------------------------------------------

// Claude Code's settings JSON (one `--settings` value). autoAllowBash: false keeps the profile's Bash allow-list the authority
// (with the sandbox on, Claude would otherwise auto-approve ANY command it can contain).
function claudeSettings({ network, allowDomains, autoAllowBash }) {
  const sb = {
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: !!autoAllowBash,
    filesystem: { denyRead: SECRET_PATHS },
  };
  if (network === 'restricted') sb.network = { allowedDomains: [...new Set([...REGISTRY_DOMAINS, ...(allowDomains || [])])], strictAllowlist: true, allowLocalBinding: false };
  return JSON.stringify({ sandbox: sb });
}

// Extra arguments for the registry's own command → { args, replaces } or null (this agent's sandbox is not driven by flags).
//   `args` go after the permission arguments and before the prompt; `replaces` = flags to remove from the command first.
function agentArgs({ agent, profile, network, allowDomains }) {
  if (agent === 'claude') return { args: ['--settings', claudeSettings({ network, allowDomains, autoAllowBash: profile === 'yolo' })], replaces: [] };
  if (agent === 'codex') {
    const net = network === 'open' ? ['-c', 'sandbox_workspace_write.network_access=true'] : [];
    // yolo = approvals never asked, still contained: workspace-write instead of --dangerously-bypass-approvals-and-sandbox.
    if (profile === 'yolo') return { args: ['--sandbox', 'workspace-write', '-c', 'approval_policy="never"', ...net], replaces: ['--dangerously-bypass-approvals-and-sandbox', '--sandbox', '-s'] };
    if (profile === 'build' && net.length) return { args: net, replaces: [] };
    return { args: [], replaces: [] };
  }
  return null;
}

// ---- applying it: docker -------------------------------------------------------------------------------------------------

// The `docker run` that holds one agent process. in: { parts (the whole agent command, prompt last), cwd, worktree?: {gitCommon, gitDir} ,
// settings (settings().docker), env (names to pass through), uid, gid, name, home }. → { command: 'docker', args }
const CONTAINER_HOME = '/home/sandbox';
const LOGIN_PATHS = { claude: ['.claude', '.claude.json'], codex: ['.codex'] };
// The variables the agent's own CLI documents for an API-key or token login — forwarded into the container for a LOCAL run when set.
const AGENT_ENV = { claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'], codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'] };
const passEnv = (agent) => AGENT_ENV[agent] || [];
function dockerRun({ parts, cwd, repo, settings: ds, env = [], agent, uid, gid, name, home = os.homedir() }) {
  const args = ['run', '--rm', '-i', '--init', '--cap-drop=ALL', '--security-opt=no-new-privileges'];
  if (name) args.push('--name', name);
  if (typeof uid === 'number' && typeof gid === 'number') args.push('--user', `${uid}:${gid}`);
  const net = ds.network === 'none' ? 'none' : null;
  if (net) args.push('--network', net);
  if (ds.memory) args.push('--memory', ds.memory);
  if (ds.cpus) args.push('--cpus', String(ds.cpus));
  args.push('--tmpfs', `${CONTAINER_HOME}:rw,exec,mode=1777`, '-e', `HOME=${CONTAINER_HOME}`);
  // The folder the agent works in, at the SAME path inside (a worktree's .git file points at an absolute path).
  args.push('-v', `${cwd}:${cwd}`, '-w', cwd);
  if (repo && repo.commonDir) {
    // A linked worktree keeps its index and HEAD under <common>/worktrees/<id>: that one folder is writable, the rest of the
    // repository (config, hooks, other branches) is read-only — an agent cannot plant a hook that runs on the host later.
    args.push('-v', `${repo.commonDir}:${repo.commonDir}:ro`);
    if (repo.gitDir && repo.gitDir !== repo.commonDir) args.push('-v', `${repo.gitDir}:${repo.gitDir}`);
  } else if (fs.existsSync(path.join(cwd, '.git', 'hooks'))) args.push('-v', `${path.join(cwd, '.git', 'hooks')}:${path.join(cwd, '.git', 'hooks')}:ro`);
  if (ds.shareLogin && LOGIN_PATHS[agent]) {
    for (const rel of LOGIN_PATHS[agent]) if (fs.existsSync(path.join(home, rel))) args.push('-v', `${path.join(home, rel)}:${CONTAINER_HOME}/${rel}`);
  }
  for (const m of ds.mounts || []) args.push('-v', m);
  for (const e of env) args.push('-e', e); // `-e NAME`: the value comes from docker's own environment, never from the command line
  args.push(ds.image, ...parts);
  return { command: 'docker', args };
}

// The git data a linked worktree needs inside a container → { commonDir, gitDir } | null (not a linked worktree).
function repoMounts(cwd) {
  try {
    const [gitDir, common] = execFileSync('git', ['rev-parse', '--absolute-git-dir', '--git-common-dir'], { cwd, encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
    const commonDir = path.resolve(cwd, common);
    return gitDir && fs.realpathSync(gitDir) !== fs.realpathSync(commonDir) ? { gitDir, commonDir } : null;
  } catch { return null; }
}

// Applies a decision to one run. in: { decision (decide()), agent, perm (permissions.forRun), cwd }.
// → { refuse? , record, parts, docker? }   `record` is what the run record keeps ({ kind, reason, code? } or null when no sandbox was in question)
//   `parts`   the agent command with the agent sandbox's arguments added (the prompt is added by the caller)
//   `docker`  when set, the caller wraps the whole command with dockerRun({ …, settings: docker.settings, repo: docker.repo })
function prepare({ decision, agent, perm, cwd }) {
  if (decision.refuse) return { refuse: decision.refuse, record: { kind: 'none', code: 'sandbox-unavailable', reason: decision.reason }, parts: perm.parts };
  if (!decision.want) return { record: null, parts: perm.parts };
  if (!decision.ok) return { record: { kind: 'none', code: decision.code || 'sandbox-unavailable', reason: decision.reason }, parts: perm.parts };
  if (decision.kind === 'docker') return { record: { kind: 'docker', reason: decision.reason, image: decision.settings.docker.image, network: decision.settings.docker.network }, parts: perm.parts, docker: { settings: decision.settings.docker, repo: repoMounts(cwd) } };
  const ex = agentArgs({ agent, profile: perm.profile, network: decision.settings.network, allowDomains: decision.settings.allowDomains });
  if (!ex) return { record: { kind: 'none', code: 'sandbox-unavailable', reason: `${agent} has no sandbox spectoflow can drive` }, parts: perm.parts };
  const kept = [];
  for (let i = 0; i < perm.parts.length; i++) {
    const name = perm.parts[i].split('=')[0];
    if (ex.replaces.includes(name)) { if (!perm.parts[i].includes('=')) i++; continue; }
    kept.push(perm.parts[i]);
  }
  return { record: { kind: 'agent', reason: decision.reason, network: decision.settings.network }, parts: [...kept, ...ex.args] };
}

// Stops a container by name (best effort): killing the `docker run` client alone leaves it running when the signal does not reach it.
function dockerKill(name) {
  if (!name) return;
  try { spawnSync('docker', ['rm', '-f', name], { timeout: 15000, windowsHide: true, stdio: 'ignore' }); } catch { /* already gone */ }
}

module.exports = {
  testing, MODES, NETWORKS, DEFAULT_IMAGE, REGISTRY_DOMAINS, SECRET_PATHS, CONTAINER_HOME,
  validate, settings, passEnv, agentAvailability, dockerAvailability, decide, claudeSettings, agentArgs, dockerRun, prepare, repoMounts, dockerKill, clearCache, isWsl1,
};
