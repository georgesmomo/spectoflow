'use strict';
/*
 * Permission profiles (D83): how much an agent run may do, derived from the autonomy mode × what the step is.
 *
 *   step profile (workflow.md `profile:`; default build)   read | build | deliver
 *   autonomy mode (config.json `mode`)                      manual | semi | autopilot | yolo
 *
 *   read     no file writes.
 *   build    edits + running the project's own test / build / install commands.
 *   deliver  build + docker / compose + `spectoflow deliver`.
 *   yolo     full trust — ONLY when the run's folder is an isolated worktree (lib/worktree.js, checked on the real
 *            path) AND the run can be sandboxed (lib/sandbox.js: the agent's own OS sandbox, or docker; unless the owner set
 *            `sandbox: "off"`); otherwise yolo falls back to deliver — with the reason `sandbox-unavailable` when the
 *            sandbox is what is missing. A `read` step stays read: a step that declares it must not write is never made
 *            writable by a mode.
 *   A remote caller (the online relay) never gets more than build — no yolo, no deliver (remote deploys are phase 6).
 *   manual / semi / autopilot do not change the profile: the mode decides whether a step runs unasked (gates), the
 *   profile decides what it may do once it runs.
 *
 * The extra command-line arguments come from the agent REGISTRY (lib/adapters.js `permissions`) — code, not config —
 * and are added only when the command being run IS the registry's command for that agent: a custom runner from
 * config.json (already behind runner-trust) is run exactly as written. Agents without a mapping run as registered.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const adapters = require('./adapters');
const worktree = require('./worktree');
const projectCard = require('./project-card');

const STEP_PROFILES = ['read', 'build', 'deliver'];
const RANK = { read: 0, build: 1, deliver: 2, yolo: 3 };

// → { profile, requested, reason }: the profile a run gets.
// `sandbox`: lib/sandbox.js decide() for this run — only consulted for yolo (undefined = no sandbox layer, the older behaviour).
function resolveProfile({ mode, profile, isolated = false, remote = false, sandbox } = {}) {
  const requested = STEP_PROFILES.includes(profile) ? profile : 'build';
  const m = ['manual', 'semi', 'autopilot', 'yolo'].includes(mode) ? mode : 'semi';
  let out = requested, reason = `step profile ${requested}`;
  if (m === 'yolo' && requested !== 'read') {
    const contained = !sandbox || sandbox.mode === 'off' || sandbox.ok;
    if (isolated && contained) { out = 'yolo'; reason = sandbox && sandbox.ok ? `yolo mode in an isolated worktree, sandboxed (${sandbox.reason})` : 'yolo mode in an isolated worktree'; }
    else if (isolated) { out = 'deliver'; reason = `sandbox-unavailable: yolo needs an OS sandbox and none can be used (${sandbox.reason}) — falls back to deliver`; }
    else { out = 'deliver'; reason = 'yolo mode outside an isolated worktree falls back to deliver'; }
  }
  if (remote && RANK[out] > RANK.build) { out = 'build'; reason = 'a remote caller never gets more than build'; }
  return { profile: out, requested, reason };
}

// ---- what each profile may run (claude expresses them as Bash allow rules; codex does not need them) ----------------
const READ_COMMANDS = ['git diff', 'git log', 'git status', 'git show'];
// Local git an agent needs to keep its own work (D97b): staging, committing, switching or creating a branch, listing branches, a stash.
// Nothing that reaches a remote (`git push` stays denied below yolo) and no history rewriting (no reset / rebase / clean / checkout of files).
const GIT_LOCAL_COMMANDS = ['git add', 'git commit', 'git switch', 'git checkout -b', 'git branch', 'git stash'];
// The spectoflow CLI an agent is told to use by the brain (templates/SPECTOFLOW.md), in a dashboard run as in a terminal (D97b): the flow
// (`next` / `done` / `flow`), tasks, structured questions, project facts, bringing a worktree back, the workflow and its modules, tabs, policy lint.
// The others stay refused by omission (`dashboard login|publish`, `env trust`, `runners allow`, `update`, `init`…) and what is an APPROVAL is
// denied explicitly below: an agent never approves a gate for the person (D88, D90).
const SPECTOFLOW_AGENT_COMMANDS = [
  'spectoflow next', 'spectoflow done', 'spectoflow flow', 'spectoflow task', 'spectoflow ask', 'spectoflow status', 'spectoflow context',
  'spectoflow bring', 'spectoflow workflow', 'spectoflow modules', 'spectoflow add', 'spectoflow tab', 'spectoflow policy',
  'spectoflow dashboard validate', 'spectoflow skills', 'spectoflow agents',
];
const REMOTE_WITHHELD = new Set(['spectoflow add', 'spectoflow modules', 'spectoflow workflow']);
// What is denied whatever else allows it (a deny rule wins over an allow rule): pushing, deleting a branch by force, and every way an agent could
// answer for the person or widen its own trust. `spectoflow flow approve` is the only approval the CLI offers an agent shell (it is refused there
// for a policy gate; a plain user gate is "the agent relays the user's yes" — in a dashboard run the person clicks Approve instead).
const DENY_COMMANDS = [
  'git push', 'git branch -D',
  'spectoflow flow approve', 'spectoflow dashboard login', 'spectoflow dashboard publish', 'spectoflow dashboard logout', 'spectoflow dashboard unpublish',
  'spectoflow env trust', 'spectoflow runners allow',
];
const BUILD_COMMANDS = [
  'npm test', 'npm run test', 'npm run build', 'npm run lint', 'npm run typecheck', 'npm run check', 'npm install', 'npm ci',
  'pnpm test', 'pnpm run test', 'pnpm run build', 'pnpm run lint', 'pnpm run typecheck', 'pnpm install',
  'yarn test', 'yarn build', 'yarn lint', 'yarn install',
  'bun test', 'bun run test', 'bun run build', 'bun run lint', 'bun install',
  'node --test', 'npx tsc', 'npx eslint', 'npx prettier', 'npx vitest', 'npx jest', 'npx playwright test', 'npx playwright install',
  'pytest', 'python -m pytest', 'python3 -m pytest', 'uv run pytest', 'uv sync', 'poetry run pytest', 'poetry install',
  'go test', 'go build', 'go vet', 'go mod',
  'cargo test', 'cargo build', 'cargo check', 'cargo clippy', 'cargo fmt',
  'mvn test', 'mvn verify', 'mvn package', './gradlew test', './gradlew build', 'gradle test', 'gradle build',
  'dotnet test', 'dotnet build', 'dotnet restore',
  'bundle exec rspec', 'bundle install', 'bin/rails test', 'composer install', 'composer test', 'vendor/bin/phpunit',
  'make test', 'make build', 'make check', 'make lint',
  // spectoflow's own commands (D91, D97b): file-only for the most part, none reaches further than the Edit tool and the project's own commands do.
  ...SPECTOFLOW_AGENT_COMMANDS,
  ...READ_COMMANDS, ...GIT_LOCAL_COMMANDS,
];
// Harmless "which version?" probes, allowed EXACTLY as written, in every profile that has a shell (D101). A compound command like
// `node -v; npm -v; docker --version` needs every part allowed, and one refused part refused the whole line (rc.9 test).
const VERSION_PROBES = [
  'node -v', 'node --version', 'npm -v', 'npm --version', 'npx --version', 'pnpm --version', 'yarn --version', 'bun --version',
  'git --version', 'docker --version', 'docker compose version', 'docker-compose --version',
  'python3 --version', 'python --version', 'pip --version', 'pip3 --version', 'go version', 'cargo --version', 'rustc --version',
  'java -version', 'dotnet --version', 'ruby --version', 'php --version',
];
// A deliver step may also install the project's declared Python dependencies for the whole machine, run docker and deliver.
const DELIVER_COMMANDS = [
  'docker', 'docker-compose', 'spectoflow deliver', 'spectoflow env',
  'pip install -r requirements.txt', 'pip3 install -r requirements.txt', 'python3 -m pip install -r requirements.txt', 'python -m pip install -r requirements.txt',
];

// ---- the stack, from the files that are there (D97b) ----------------------------------------------------------------------
// A fresh project has no manifest the project card could read: the tests the agent just wrote could not be run. So the test runners and
// virtual-environment tools of a language are added as soon as its files exist. Bounded (400 directory entries, depth 2), never reads a
// file's content, never follows a link out of the project. Node, Go, Rust, JVM, .NET, Ruby and PHP are already in BUILD_COMMANDS.
const PYTHON_MARKERS = new Set(['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', 'Pipfile', 'poetry.lock', 'uv.lock', 'conftest.py']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.spectoflow', '.claude']);
const PYTHON_COMMANDS = [
  'python3 -m unittest', 'python -m unittest', 'PYTHONPATH=. pytest', 'PYTHONPATH=. python3 -m pytest', 'PYTHONPATH=. python3 -m unittest',
  'PYTHONPATH=src pytest', 'PYTHONPATH=src python3 -m pytest', 'PYTHONPATH=src python3 -m unittest',
  'python3 -m venv', 'python -m venv', 'python3 -m ruff', 'python3 -m mypy', 'python3 -m flake8', 'python3 -m black', 'ruff', 'mypy', 'flake8', 'black',
  // a virtual environment of the project itself: its pytest, its python, and its pip for the declared requirements only
  '.venv/bin/pytest', '.venv/bin/python -m pytest', '.venv/bin/python -m unittest', '.venv/bin/python3 -m pytest', '.venv/bin/python3 -m unittest',
  'venv/bin/pytest', 'venv/bin/python -m pytest', 'venv/bin/python -m unittest',
  '.venv/bin/pip install -r requirements.txt', '.venv/bin/pip install -e .', 'venv/bin/pip install -r requirements.txt',
  '.venv/bin/python -m pip install -r requirements.txt', 'venv/bin/python -m pip install -r requirements.txt',
];
function detectStacks(root) {
  const found = new Set();
  let seen = 0;
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > 400) return;
      if (e.isDirectory()) { if (depth < 2 && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1); continue; }   // a symlink is not a directory entry here: never followed
      if (PYTHON_MARKERS.has(e.name) || /\.py$/.test(e.name)) found.add('python');
    }
  };
  walk(root, 0);
  return found;
}
// → the extra build-profile command prefixes the project's stack calls for.
function stackCommands(root) { return detectStacks(root).has('python') ? [...PYTHON_COMMANDS, ...PYTHON_LAUNCHERS] : []; }

// The project's own install / test / build commands, read from its manifests (project card detection — never from
// the committed memory file, which anyone can edit). Only plain words and only the usual toolchain programs: a rule is
// built from each, and an allow rule must never come from something that merely looks like a command.
const TOOLCHAINS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'node', 'npx', 'pytest', 'python', 'python3', 'uv', 'poetry', 'pipenv', 'go', 'cargo', 'mvn', './gradlew', 'gradle', 'dotnet', 'bundle', 'bin/rails', 'composer', 'make', 'vendor/bin/phpunit']);
function projectCommands(root) {
  const out = [];
  try {
    for (const f of projectCard.detect(root).facts.filter((x) => ['install', 'test', 'build'].includes(x.key))) {
      for (const raw of f.text.replace(/^[A-Za-z]+:\s*/, '').split(';')) {
        const words = raw.replace(/`/g, '').trim().split(/\s+/).filter(Boolean);
        if (words.length && words.length <= 5 && TOOLCHAINS.has(words[0]) && words.every((w) => /^[\w@%+=:,./-]+$/.test(w)) && !words.includes('..')) out.push(words.join(' '));
      }
    }
  } catch { /* nothing detectable */ }
  return [...new Set(out)];
}

// ---- trying the app that was built (D101) ---------------------------------------------------------------------------------------------
// In the rc.9 test the agent could not start its own server (`node src/server.js`, `timeout 5 node src/server.js`) nor probe it (`curl localhost:3917/…`):
// every smoke test was refused, so the app was handed over unseen. What a build / deliver run may now do:
//  - start the project's OWN start scripts, read from the manifest (never from memory.md): `npm start`, `npm run dev|start|preview|serve` when package.json has that
//    script (pnpm / yarn / bun forms when their lockfile is there), and `node <file>` for the one file `main` or the start script names (a plain relative path,
//    not `node:*`: `node -e` is arbitrary code). Claude Code strips `timeout` / `nohup` first, so `timeout 5 npm start` matches too.
//  - the usual launchers of the other stacks (below), which run the project's own code and nothing downloaded.
//  - `curl` to the machine itself and nowhere else: http://localhost, http://127.0.0.1, http://[::1] followed by a port. A Claude Code rule is a
//    wildcard over the command text, so a rule alone could be talked past (`http://localhost:1@evil.example/`, a second URL, `-o ~/.bashrc`, `-d @.env`):
//    the deny rules below close the forms we know. It stays a speed bump, not a wall: the agent already runs the project's own scripts, which can
//    do more than a curl can. 
const START_SCRIPTS = ['start', 'dev', 'preview', 'serve'];
const STACK_LAUNCHERS = ['cargo run', 'dotnet run', 'mvn spring-boot:run', './gradlew bootRun', 'bin/rails server', 'bundle exec rails server', 'php artisan serve'];
const PYTHON_LAUNCHERS = ['flask run', 'python3 -m flask', 'python -m flask', 'uvicorn', 'python3 -m uvicorn', 'python -m uvicorn', 'gunicorn', 'python3 manage.py runserver', 'python manage.py runserver', 'python3 -m http.server', 'python -m http.server'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
// A port starts with 1-9: `http://localhost:1*` … `:9*`. (Written `:*` the rule would read as "and anything after", `:**` makes Claude Code print a warning at every start.)
const CURL_LOOPBACK_RULES = LOOPBACK_HOSTS.flatMap((h) => '123456789'.split('').flatMap((d) => [`curl http://${h}:${d}*`, `curl -* http://${h}:${d}*`]));
const CURL_DENY_RULES = [
  'curl *@*',                                      // user:pass@host — the host after the "@" is not the machine
  'curl *://* *://*', 'curl *--next*',             // a second address, in the same call
  'curl * -o *', 'curl * --output*', 'curl * -O *', 'curl * -O', 'curl * --remote-name*', 'curl * -T *', 'curl * --upload-file*', // writing or sending files
  'curl * -K *', 'curl * --config*', 'curl * -x *', 'curl * --proxy*', // another configuration, a proxy
];
const PLAIN_PATH = /^(?![-/])(?!.*\.\.)[\w@%+=:,./-]{1,120}$/;
const readJson = (f) => { try { if (fs.statSync(f).size > 256 * 1024) return null; const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } };
// → the command prefixes that start the project, from package.json (the project root and the folder the agent runs in).
function startCommands(root, cwd) {
  const out = [];
  const seen = new Set();
  for (const dir of [cwd, root].filter(Boolean)) {
    if (seen.has(dir)) continue; seen.add(dir);
    const pkg = readJson(path.join(dir, 'package.json'));
    const scripts = pkg && pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts : {};
    const has = (f) => { try { return fs.existsSync(path.join(dir, f)); } catch { return false; } };
    const nodeFile = (p) => { const f = p.replace(/^\.\//, ''); if (PLAIN_PATH.test(f)) out.push(`node ${f}`, `node ./${f}`); };
    const runners = ['npm run'];
    if (has('pnpm-lock.yaml')) runners.push('pnpm run', 'pnpm');
    if (has('yarn.lock')) runners.push('yarn run', 'yarn');
    if (has('bun.lock') || has('bun.lockb')) runners.push('bun run');
    for (const name of START_SCRIPTS) {
      if (typeof scripts[name] !== 'string') continue;
      if (name === 'start') out.push('npm start');
      for (const r of runners) out.push(`${r} ${name}`);
      // `node <file>` — the file the start script (or "main") names, when it is a plain relative path
      const m = /^(?:node|nodemon)\s+([\w@%+=:,./-]+\.(?:js|mjs|cjs))(?:\s|$)/.exec(scripts[name].trim());
      if (m) nodeFile(m[1]);
    }
    const main = pkg && typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//, '') : '';
    if (main && /\.(?:js|mjs|cjs)$/.test(main)) nodeFile(main);
  }
  return [...new Set(out)];
}

// ---- the project's own MCP tools (D100c) --------------------------------------------------------------------------------------------
// `init` wires a `playwright` server into the project's `.mcp.json` and the E2E skill drives a real browser through it; a dashboard run (dontAsk /
// acceptEdits, nobody to answer) refused every `mcp__playwright__*` call. A build / deliver run now allows THAT server's tools — the one named
// `playwright` in the project's own `.mcp.json` (the folder the agent runs in first, then the project root: the file `leanArgs` passes), nothing
// else: not the person's other servers (a lean run does not load them) and not another server of the same file. `.mcp.json` cannot be written
// from the online dashboard (files.js EXEC_CONFIG), so a remote caller gets the rule too. Claude's rule for a whole server is `mcp__<server>`.
const PROJECT_MCP_SERVERS = ['playwright'];
function projectMcpTools(root, cwd) {
  for (const dir of [cwd, root].filter(Boolean)) {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8')); } catch { continue; }
    const servers = doc && typeof doc === 'object' && doc.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers) ? doc.mcpServers : {};
    return PROJECT_MCP_SERVERS.filter((n) => Object.prototype.hasOwnProperty.call(servers, n)).map((n) => `mcp__${n}`);
  }
  return [];
}

// The argument list (runner command parts + profile arguments) for one run → { parts, profile, requested, reason, applied }.
// `parts` is the runner command split into words; the profile's arguments are appended (the caller adds the prompt
// after them). `applied:false` = the command ran as registered (custom runner, or an agent with no mapping).
function forRun({ root, agent, command, parts, mode, profile, cwd, remote = false, sandbox }) {
  const isolated = !remote && mode === 'yolo' && !!cwd && worktree.isIsolated(cwd);
  const r = resolveProfile({ mode, profile, isolated, remote, sandbox });
  const known = adapters.knownAgents().find((a) => a.id === agent);
  if (!known || !known.runner || command !== known.runner) return { parts, ...r, applied: false };
  // A remote caller (the online relay) cannot install a module from the dashboard (D95a); its agent does not get the CLI that does it either.
  const build = [...new Set([...BUILD_COMMANDS, ...STACK_LAUNCHERS, ...stackCommands(cwd || root), ...projectCommands(root), ...startCommands(root, cwd)])].filter((c) => !(remote && REMOTE_WITHHELD.has(c)));
  const extra = adapters.permissionArgs(agent, r.profile, { read: READ_COMMANDS, build, deliver: DELIVER_COMMANDS, deny: DENY_COMMANDS, exact: VERSION_PROBES, rules: CURL_LOOPBACK_RULES, denyRules: CURL_DENY_RULES, mcp: projectMcpTools(root, cwd) });
  if (!extra) return { parts, ...r, applied: false };
  // Remove the flags the profile's arguments own (the runner string has its own --permission-mode / --sandbox).
  const kept = [];
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i].split('=')[0];
    if (extra.replaces.includes(name)) { if (!parts[i].includes('=')) i++; continue; }
    kept.push(parts[i]);
  }
  return { parts: [...kept, ...extra.args], ...r, applied: true };
}

// ---- lean runs (D97b) ---------------------------------------------------------------------------------------------------------------
// `claude -p` started by the dashboard reads the person's WHOLE global Claude Code setup on every call: all the MCP servers (plugin and
// connector tool names alone were ~440 of them here), the skills and agents of every plugin, the user-level hooks. Measured on 2.1.322 with
// "say hi" on haiku: 469 tools and 42,000 prompt tokens, against 24 tools and 18,800 with the two flags below. A dashboard run needs the
// PROJECT's setup (`.claude/`, `CLAUDE.md`, `.mcp.json`) and spectoflow's own brain server, nothing of the person's other work.
//   --setting-sources project,local   user-level settings (plugins, hooks, skills, agents, memory) stay out; the login is not a setting
//                                     (OAuth lives in the credentials file) — verified with a real run
//   --strict-mcp-config + --mcp-config  only the project's `.mcp.json` (the Playwright server of the E2E step) and the `spectoflow mcp` server
//                                     when `spectoflow brain setup` registered it (the second brain keeps working)
// `--mcp-config` takes several values: it is always followed by `--strict-mcp-config` (a flag), never by the prompt.
// Not applied when the person's login lives in their user settings (an `apiKeyHelper`, a cloud-provider block, auth variables in `env`):
// dropping that file would drop the way to sign in — then only the MCP part is applied. `config.json → leanRuns: false` turns all of it off.
const AUTH_SETTING_KEYS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'forceLoginMethod', 'forceLoginOrgUUID'];
const AUTH_ENV_RE = /^(ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|AWS_|GOOGLE_|GCLOUD|CLOUD_ML|VERTEX|AZURE|OPENAI)/i;
function userSettingsHoldLogin(env = process.env) {
  try {
    const dir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    if (!s || typeof s !== 'object') return false;
    if (AUTH_SETTING_KEYS.some((k) => s[k] !== undefined)) return true;
    return !!(s.env && typeof s.env === 'object' && Object.keys(s.env).some((k) => AUTH_ENV_RE.test(k)));
  } catch { return false; }
}
// → { args, info } or null (nothing to add). `cwd` is where the agent runs (a followed worktree has its own `.mcp.json`).
function leanArgs({ root, cwd, agent, command, cfg, env = process.env, binPath } = {}) {
  if (agent !== 'claude' || (cfg && cfg.leanRuns === false)) return null;
  const known = adapters.knownAgents().find((a) => a.id === agent);
  if (!known || !known.runner || command !== known.runner) return null;
  const args = [];
  const info = { sources: false, mcp: [] };
  if (!userSettingsHoldLogin(env)) { args.push('--setting-sources', 'project,local'); info.sources = true; }
  const configs = [];
  for (const dir of [cwd, root].filter(Boolean)) {
    const f = path.join(dir, '.mcp.json');
    try { JSON.parse(fs.readFileSync(f, 'utf8')); configs.push(f); info.mcp.push('.mcp.json'); break; } catch { /* absent or unreadable: no project servers */ }
  }
  try {
    const brainSetup = require('./brain-setup');
    if (brainSetup.isWired('claude') === true) {
      const c = brainSetup.serverCommand({ binPath: binPath || path.join(__dirname, '..', 'bin', 'spectoflow.js'), env });
      configs.push(JSON.stringify({ mcpServers: { [brainSetup.NAME]: { command: c.command, args: c.args, ...(c.env ? { env: c.env } : {}) } } }));
      info.mcp.push('spectoflow');
    }
  } catch { /* the brain server is optional */ }
  if (configs.length) args.push('--mcp-config', ...configs);
  args.push('--strict-mcp-config');
  return { args, info };
}

module.exports = { resolveProfile, forRun, projectCommands, startCommands, VERSION_PROBES, CURL_LOOPBACK_RULES, CURL_DENY_RULES, STACK_LAUNCHERS, PYTHON_LAUNCHERS, projectMcpTools, stackCommands, detectStacks, leanArgs, userSettingsHoldLogin, STEP_PROFILES, READ_COMMANDS, BUILD_COMMANDS, DELIVER_COMMANDS, DENY_COMMANDS, SPECTOFLOW_AGENT_COMMANDS, GIT_LOCAL_COMMANDS, PYTHON_COMMANDS, TOOLCHAINS };
