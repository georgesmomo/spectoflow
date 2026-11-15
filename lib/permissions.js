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
const BUILD_COMMANDS = [
  'npm test', 'npm run test', 'npm run build', 'npm run lint', 'npm run typecheck', 'npm run check', 'npm install', 'npm ci',
  'pnpm test', 'pnpm run test', 'pnpm run build', 'pnpm run lint', 'pnpm run typecheck', 'pnpm install',
  'yarn test', 'yarn build', 'yarn lint', 'yarn install',
  'bun test', 'bun run test', 'bun run build', 'bun run lint', 'bun install',
  'node --test', 'npx tsc', 'npx eslint', 'npx prettier', 'npx vitest', 'npx jest', 'npx playwright test',
  'pytest', 'python -m pytest', 'python3 -m pytest', 'uv run pytest', 'uv sync', 'poetry run pytest', 'poetry install',
  'go test', 'go build', 'go vet', 'go mod',
  'cargo test', 'cargo build', 'cargo check', 'cargo clippy', 'cargo fmt',
  'mvn test', 'mvn verify', 'mvn package', './gradlew test', './gradlew build', 'gradle test', 'gradle build',
  'dotnet test', 'dotnet build', 'dotnet restore',
  'bundle exec rspec', 'bundle install', 'bin/rails test', 'composer install', 'composer test', 'vendor/bin/phpunit',
  'make test', 'make build', 'make check', 'make lint',
  // spectoflow's own local, file-only commands an extension or task update needs (D91): the check of a generated dashboard, a tab, a task's status,
  // the lists that prove a new skill / agent exists. None of them reaches further than the Edit tool already does.
  'spectoflow dashboard validate', 'spectoflow tab', 'spectoflow task', 'spectoflow skills', 'spectoflow agents',
  ...READ_COMMANDS,
];
const DELIVER_COMMANDS = ['docker', 'docker-compose', 'spectoflow deliver', 'spectoflow env', 'spectoflow context'];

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

// The argument list (runner command parts + profile arguments) for one run → { parts, profile, requested, reason, applied }.
// `parts` is the runner command split into words; the profile's arguments are appended (the caller adds the prompt
// after them). `applied:false` = the command ran as registered (custom runner, or an agent with no mapping).
function forRun({ root, agent, command, parts, mode, profile, cwd, remote = false, sandbox }) {
  const isolated = !remote && mode === 'yolo' && !!cwd && worktree.isIsolated(cwd);
  const r = resolveProfile({ mode, profile, isolated, remote, sandbox });
  const known = adapters.knownAgents().find((a) => a.id === agent);
  if (!known || !known.runner || command !== known.runner) return { parts, ...r, applied: false };
  const extra = adapters.permissionArgs(agent, r.profile, { read: READ_COMMANDS, build: [...new Set([...BUILD_COMMANDS, ...projectCommands(root)])], deliver: DELIVER_COMMANDS });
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

module.exports = { resolveProfile, forRun, projectCommands, STEP_PROFILES, READ_COMMANDS, BUILD_COMMANDS, DELIVER_COMMANDS, TOOLCHAINS };
