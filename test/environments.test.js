'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const environments = require('../lib/environments');
const flow = require('../lib/flow');
const { tmpDir } = require('./helpers/tmp');

function project(config = {}, files = {}) {
  const d = tmpDir('stf-env-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude', ...config }, null, 2));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), text); }
  return d;
}
const cfg = (d) => JSON.parse(fs.readFileSync(path.join(d, '.spectoflow', 'config.json'), 'utf8'));
const SSH = { type: 'ssh', host: 'app.example.com', user: 'deploy', path: '/srv/app', url: 'https://app.example.com', health: '/health' };

test('normalize: a compose and an ssh environment get their defaults', () => {
  const c = environments.normalize('local', { type: 'compose', url: 'http://localhost:3000/', health: '/health' }).env;
  assert.deepStrictEqual(c, { name: 'local', type: 'compose', file: 'docker-compose.yml', url: 'http://localhost:3000', health: '/health', smoke: 'auto' });
  const s = environments.normalize('vps', SSH).env;
  assert.strictEqual(s.host, 'app.example.com'); assert.strictEqual(s.path, '/srv/app'); assert.strictEqual(s.file, 'docker-compose.yml');
  assert.strictEqual(environments.normalize('x', { type: 'compose', url: 'http://localhost:3000' }).env.health, '/', 'a url without a health path is checked on /');
});

test('normalize: nothing that could end up as a command-line option, a path escape or a secret gets through', () => {
  const bad = (name, raw, re) => { const r = environments.normalize(name, raw); assert.ok(r.error && re.test(r.error), `${name} ${JSON.stringify(raw)} -> ${r.error}`); };
  bad('local', { type: 'compose', file: '../outside.yml' }, /relative path inside the project/);
  bad('local', { type: 'compose', file: '/etc/passwd' }, /relative path/);
  bad('local', { type: 'compose', file: 'a b.yml' }, /relative path/);
  bad('local', { type: 'compose', url: 'file:///etc/passwd' }, /http\(s\)/);
  bad('local', { type: 'compose', url: 'http://user:pw@localhost' }, /credentials/);
  bad('local', { type: 'compose', health: 'health' }, /starting with \//);
  bad('local', { type: 'compose', smoke: 'rm -rf' }, /smoke must be/);
  bad('local', { type: 'docker' }, /type must be/);
  bad('Bad Name', { type: 'compose' }, /not a valid environment name/);
  bad('vps', { ...SSH, host: '-oProxyCommand=touch /tmp/pwned' }, /host is required/);
  bad('vps', { ...SSH, host: 'a;b' }, /host is required/);
  bad('vps', { ...SSH, user: 'root; id' }, /user is required/);
  bad('vps', { ...SSH, path: '/srv/../etc' }, /path is required/);
  bad('vps', { ...SSH, path: '/' }, /path is required/);
  bad('vps', { ...SSH, path: "/srv/app'; rm -rf /; '" }, /path is required/);
  bad('vps', { ...SSH, port: 99999 }, /port must be/);
  bad('vps', { ...SSH, host: undefined }, /host is required/);
  bad('local', null, /must be an object/);
});

test('read: configured environments, plus an implicit local one when a compose file exists', () => {
  const none = environments.read(project());
  assert.deepStrictEqual(none.order, []);
  const implicit = environments.read(project({}, { 'compose.yaml': 'services: {}\n' }));
  assert.deepStrictEqual(implicit.order, ['local']);
  assert.strictEqual(implicit.envs.local.implicit, true); assert.strictEqual(implicit.envs.local.file, 'compose.yaml'); assert.strictEqual(implicit.envs.local.url, null);
  const set = environments.read(project({ environments: { local: { type: 'compose', url: 'http://localhost:8080' }, vps: SSH, broken: { type: 'ssh' } } }, { 'docker-compose.yml': '' }));
  assert.deepStrictEqual(set.order, ['local', 'vps']);
  assert.ok(!set.envs.local.implicit);
  assert.deepStrictEqual(set.errors.map((e) => e.name), ['broken']);
  assert.strictEqual(environments.read(project({ environments: 'nope' })).errors.length, 1);
});

test('defaultTarget: local before vps before none (the `target` fact)', () => {
  assert.strictEqual(environments.defaultTarget(project()), 'none');
  assert.strictEqual(environments.defaultTarget(project({}, { 'docker-compose.yml': '' })), 'local');
  assert.strictEqual(environments.defaultTarget(project({ environments: { vps: SSH } })), 'vps');
  assert.strictEqual(environments.defaultTarget(project({ environments: { vps: SSH, local: { type: 'compose' } } })), 'local');
  assert.strictEqual(environments.defaultTarget(project({ environments: { x: { type: 'ssh' } } })), 'none', 'an invalid environment is not a target');
});

test('pick: a named environment, else local, else the first; a clear error otherwise', () => {
  const d = project({ environments: { vps: SSH, staging: { ...SSH, host: 'staging.example.com' } } });
  assert.strictEqual(environments.pick(d).env.name, 'vps');
  assert.strictEqual(environments.pick(d, 'staging').env.host, 'staging.example.com');
  const missing = environments.pick(d, 'prod');
  assert.strictEqual(missing.code, 'no-environment'); assert.match(missing.error, /have: vps, staging/);
  assert.strictEqual(environments.pick(project()).code, 'no-environment');
  assert.strictEqual(environments.pick(project({ environments: { local: { type: 'nope' } } })).code, 'bad-config');
});

test('add / remove edit config.json, keep everything else, and never write an invalid environment', () => {
  const d = project({ language: 'fr', kanbanPageSize: 20 });
  environments.add(d, 'local', { type: 'compose', url: 'http://localhost:3000', health: '/health', junk: 'ignored' });
  assert.deepStrictEqual(cfg(d).environments.local, { type: 'compose', url: 'http://localhost:3000', health: '/health' });
  assert.strictEqual(cfg(d).language, 'fr'); assert.strictEqual(cfg(d).kanbanPageSize, 20);
  assert.throws(() => environments.add(d, 'vps', { type: 'ssh', host: '-bad', user: 'u', path: '/srv/x' }), /host is required/);
  assert.deepStrictEqual(Object.keys(cfg(d).environments), ['local']);
  assert.deepStrictEqual(environments.remove(d, 'local'), { removed: true });
  assert.strictEqual(cfg(d).environments, undefined);
  assert.deepStrictEqual(environments.remove(d, 'local'), { removed: false });
});

test('a flow run takes its `target` fact from the environments unless told otherwise', () => {
  const wf = '- [x] Ship {cap:x when:target!=none}\n';
  const mk = (config, files) => { const d = project(config, files); fs.mkdirSync(path.join(d, '.spectoflow', 'agents'), { recursive: true }); fs.writeFileSync(path.join(d, '.spectoflow', 'workflow.md'), wf); return d; };
  const bare = mk();
  assert.strictEqual(flow.startRun(bare, { request: 'x' }).state.facts.target, 'none');
  assert.strictEqual(flow.startRun(bare, { request: 'x' }).state.nodes.ship.state, 'skipped');
  const withEnv = mk({ environments: { local: { type: 'compose' } } });
  const s = flow.startRun(withEnv, { request: 'x' }).state;
  assert.strictEqual(s.facts.target, 'local'); assert.notStrictEqual(s.nodes.ship.state, 'skipped');
  assert.strictEqual(flow.startRun(withEnv, { request: 'x', facts: 'target=none' }).state.facts.target, 'none');
  assert.strictEqual(flow.startRun(mk({}, { 'docker-compose.yml': '' }), { request: 'x' }).state.facts.target, 'local');
});

test('read: an environment that names no compose file uses the one that is in the project (compose.yaml), not a guessed docker-compose.yml', () => {
  const d = project({ environments: { local: { type: 'compose', url: 'http://localhost:3000', health: '/health' }, other: { type: 'compose', file: 'deploy/x.yml' } } }, { 'compose.yaml': 'services: {}\n' });
  const { envs } = environments.read(d);
  assert.strictEqual(envs.local.file, 'compose.yaml');
  assert.strictEqual(envs.other.file, 'deploy/x.yml', 'a file named in config.json is kept');
  const none = project({ environments: { local: { type: 'compose' } } });
  assert.strictEqual(environments.read(none).envs.local.file, 'docker-compose.yml', 'no compose file at all: the old default');
});
