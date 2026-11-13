'use strict';
// The runner image's files (D86), checked as text — building the image is a manual, networked step (see server/docs/runner.md):
// pinned agent versions, an unprivileged user, nothing secret baked in, every COPY source real, the compose service behind its own
// profile with its own env file, and an entry point that refuses to start without its settings.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('the Dockerfile pins the agents, runs as the unprivileged node user, and bakes in no secret', () => {
  const d = read('runner/Dockerfile');
  assert.match(d, /^ARG CLAUDE_CODE_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(d, /^ARG CODEX_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(d, /npm install -g [^\n]*"@anthropic-ai\/claude-code@\$\{CLAUDE_CODE_VERSION\}" "@openai\/codex@\$\{CODEX_VERSION\}"/);
  assert.match(d, /^USER node$/m);
  assert.ok(d.indexOf('USER node') < d.indexOf('RUN npm install -g'), 'the CLIs are installed as the unprivileged user, never with sudo');
  assert.ok(!/sudo/.test(d.replace(/never with sudo/g, '')));
  // Nothing sensitive in ENV / ARG: no token, key or password.
  for (const line of d.split('\n').filter((l) => /^\s*(ENV|ARG)\b|^\s{4}[A-Z_]+=/.test(l))) assert.ok(!/TOKEN|SECRET|PASSWORD|API_KEY/i.test(line), `a secret-looking variable in the image: ${line}`);
  assert.match(d, /ENV[\s\S]*SPECTOFLOW_RUNNER=1/);
  assert.match(d, /ENTRYPOINT \["\/usr\/bin\/tini"/);
  assert.match(d, /HEALTHCHECK[\s\S]*\/api\/hub\/remote[\s\S]*connected/, 'healthy means connected to the server');
  assert.match(d, /\/opt\/npm-global/);
  assert.ok(!/docker\.sock|docker-ce|docker\.io/.test(d), 'no Docker daemon or socket in the image');
});

test('every file the Dockerfile copies exists, and the packed tarball has what the hub needs', () => {
  const d = read('runner/Dockerfile');
  const sources = d.split('\n').filter((l) => /^COPY /.test(l) && !/--from=/.test(l)).map((l) => l.replace(/^COPY (--[a-z]+=\S+ )*/, '').replace(/ \S+$/, ''));
  for (const src of sources.flatMap((s) => s.split(' '))) assert.ok(fs.existsSync(path.join(ROOT, src)), `COPY source ${src} is missing`);
  const dockerignore = read('.dockerignore').split('\n');
  for (const needed of ['bin', 'lib', 'templates', 'package.json']) assert.ok(!dockerignore.includes(needed), `.dockerignore hides ${needed} from the build`);
  const pkg = JSON.parse(read('package.json'));
  for (const f of ['bin', 'lib', 'templates']) assert.ok(pkg.files.includes(f), `${f} is published in the package`);
  assert.ok(fs.existsSync(path.join(ROOT, 'lib', 'dashboard', 'hub-server.js')));
});

test('the entry point needs the server address and the machine token, marks the machine a runner, and keeps the hub in the foreground', () => {
  const e = read('runner/entrypoint.sh');
  assert.match(e, /\[ -z "\$SPECTOFLOW_SERVER_URL" \] \|\| \[ -z "\$SPECTOFLOW_MACHINE_TOKEN" \]/);
  assert.match(e, /exit 1/);
  assert.match(e, /export SPECTOFLOW_RUNNER=1/);
  assert.match(e, /exec spectoflow dashboard --foreground/);
  assert.ok(!/echo[^\n]*\$SPECTOFLOW_MACHINE_TOKEN/.test(e), 'the token is never printed');
});

test('the compose service is opt-in (a profile), reads only its own env file, mounts no Docker socket, and the token file is git-ignored', () => {
  const c = read('docker-compose.yml');
  const svc = c.slice(c.indexOf('\n  runner:'), c.indexOf('\nvolumes:'));
  assert.match(svc, /profiles: \["runner"\]/);
  assert.match(svc, /dockerfile: runner\/Dockerfile/);
  assert.match(svc, /env_file:\s*\n\s*- \.\/runner\/runner\.env/);
  assert.ok(!/server\/\.env|server\/vault\.env/.test(svc), 'the runner never receives the server\'s database, SMTP or vault settings');
  assert.ok(!/docker\.sock/.test(svc), 'no Docker socket');
  assert.match(svc, /SPECTOFLOW_RUNNER: "1"/);
  assert.match(svc, /runner-workspace:\/workspace/);
  assert.match(svc, /runner-home:\/home\/node/);
  assert.match(c, /\n  runner-workspace:\n  runner-home:/);
  assert.ok(read('.gitignore').split('\n').includes('runner/runner.env'));
  assert.ok(fs.existsSync(path.join(ROOT, 'runner', 'runner.env.example')));
  const example = read('runner/runner.env.example');
  assert.match(example, /^SPECTOFLOW_SERVER_URL=https:\/\//m);
  assert.match(example, /^SPECTOFLOW_MACHINE_TOKEN=spf_CHANGE_ME$/m);
});
