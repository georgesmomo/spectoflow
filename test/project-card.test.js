'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

process.env.SPECTOFLOW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-card-home-'));
const card = require('../lib/project-card');
const pm = require('../lib/project-memory');
const { ops } = require('../lib/dashboard/ops');
const globalConfig = require('../lib/global-config');

const BIN = path.join(__dirname, '..', 'bin', 'spectoflow.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stf-card-'));
const put = (root, rel, text) => { const fp = path.join(root, rel); fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, text); };
const find = (d, key) => (d.facts.find((f) => f.key === key) || {}).text;

function nodeProject() {
  const r = tmp();
  put(r, 'package.json', JSON.stringify({ name: 'shop', engines: { node: '>=20' }, packageManager: 'pnpm@9.1.0', scripts: { dev: 'next dev', build: 'next build', test: 'vitest run' }, dependencies: { next: '14', react: '18' }, devDependencies: { typescript: '5' } }));
  put(r, 'pnpm-lock.yaml', 'lockfileVersion: 9\n');
  put(r, 'tsconfig.json', '{}');
  put(r, 'src/app/page.tsx', 'export default function P(){return null}');
  put(r, 'src/lib/db.ts', 'export {}');
  put(r, 'prisma/schema.prisma', 'model A {}');
  put(r, 'vercel.json', '{}');
  put(r, '.github/workflows/ci.yml', 'name: ci\njobs:\n  test:\n    runs-on: ubuntu-latest\n');
  put(r, '.github/workflows/deploy.yml', 'name: deploy\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n');
  return r;
}

test('a Node project: runtime, package manager, frameworks, commands, deploy, modules', () => {
  const d = card.detect(nodeProject());
  assert.strictEqual(d.empty, false);
  assert.match(find(d, 'stack'), /^Stack: Node\.js >=20 \+ TypeScript \(pnpm\) — Next\.js, React$/);
  assert.strictEqual(find(d, 'install'), 'Install: pnpm install');
  assert.strictEqual(find(d, 'run'), 'Run: pnpm dev');
  assert.strictEqual(find(d, 'test'), 'Test: pnpm test');
  assert.strictEqual(find(d, 'build'), 'Build: pnpm build');
  assert.match(find(d, 'deploy'), /Vercel/);
  assert.match(find(d, 'deploy'), /CI deploy job \(deploy\.yml\)/);
  assert.match(find(d, 'ci'), /GitHub Actions \(ci\.yml, deploy\.yml\)/);
  assert.match(find(d, 'mod-src'), /`src\/` — application source/);
  assert.match(find(d, 'mod-prisma'), /database schema/);
});

test('npm: scripts keep their plain form, and "no test specified" is not a test command', () => {
  const r = tmp();
  put(r, 'package.json', JSON.stringify({ scripts: { start: 'node .', test: 'echo "Error: no test specified" && exit 1' } }));
  const d = card.detect(r);
  assert.strictEqual(find(d, 'run'), 'Run: npm start');
  assert.strictEqual(find(d, 'test'), undefined);
  assert.strictEqual(find(d, 'deploy'), 'Deploy: nothing set up yet');
});

test('a Python project: version, tool, framework, test command, manage.py', () => {
  const r = tmp();
  put(r, 'pyproject.toml', '[project]\nname="x"\nrequires-python = ">=3.12"\ndependencies=["django>=5","pytest"]\n[tool.uv]\n');
  put(r, 'uv.lock', '');
  put(r, 'manage.py', 'print(1)');
  put(r, 'app/models.py', 'x=1');
  const d = card.detect(r);
  assert.strictEqual(find(d, 'stack'), 'Stack: Python >=3.12 (uv) — Django');
  assert.strictEqual(find(d, 'install'), 'Install: uv sync');
  assert.strictEqual(find(d, 'run'), 'Run: uv run python manage.py runserver');
  assert.strictEqual(find(d, 'test'), 'Test: uv run pytest');
});

test('other ecosystems: Go, Rust, PHP, Ruby; a Makefile fills the gaps', () => {
  let r = tmp(); put(r, 'go.mod', 'module x\n\ngo 1.22\n'); put(r, 'main.go', 'package main');
  let d = card.detect(r);
  assert.strictEqual(find(d, 'stack'), 'Stack: Go 1.22'); assert.strictEqual(find(d, 'test'), 'Test: go test ./...'); assert.strictEqual(find(d, 'run'), 'Run: go run .');
  r = tmp(); put(r, 'Cargo.toml', '[package]\nedition = "2021"\n');
  d = card.detect(r); assert.strictEqual(find(d, 'stack'), 'Stack: Rust (edition 2021)'); assert.strictEqual(find(d, 'build'), 'Build: cargo build');
  r = tmp(); put(r, 'composer.json', JSON.stringify({ require: { php: '^8.2', 'laravel/framework': '^11' }, scripts: { test: 'phpunit' } }));
  d = card.detect(r); assert.strictEqual(find(d, 'stack'), 'Stack: PHP ^8.2 (composer) — Laravel'); assert.strictEqual(find(d, 'test'), 'Test: composer test');
  r = tmp(); put(r, 'Gemfile', "gem 'rails'\n"); put(r, 'spec/a_spec.rb', '');
  d = card.detect(r); assert.match(find(d, 'stack'), /Ruby \(bundler\) — Rails/); assert.strictEqual(find(d, 'test'), 'Test: bundle exec rspec');
  r = tmp(); put(r, 'Makefile', 'test:\n\techo\nbuild:\n\techo\n.PHONY: test\n'); put(r, 'a.sh', 'echo');
  d = card.detect(r); assert.match(find(d, 'stack'), /Shell \(no package manifest found\)/); assert.strictEqual(find(d, 'test'), 'Test: make test'); assert.strictEqual(find(d, 'build'), 'Build: make build');
});

test('Docker: a Dockerfile and a compose file give the build, run and deploy facts', () => {
  const r = tmp();
  put(r, 'Dockerfile', 'FROM node:22\n'); put(r, 'compose.yaml', 'services: {}\n'); put(r, 'server.py', 'x = 1\n');
  const d = card.detect(r);
  assert.strictEqual(find(d, 'run'), 'Run: docker compose up');
  assert.strictEqual(find(d, 'build'), 'Build: docker build .');
  assert.strictEqual(find(d, 'deploy'), 'Deployed with: Docker (Dockerfile + compose)');
});

test('Delivery: a compose file implies a local environment; configured environments are listed and change the fingerprint', () => {
  const r = tmp();
  put(r, 'Dockerfile', 'FROM node:22\n'); put(r, 'docker-compose.yml', 'services: {}\n'); put(r, 'server.py', 'x = 1\n');
  assert.strictEqual(find(card.detect(r), 'deliver'), 'Deliver: `spectoflow deliver` — local: compose docker-compose.yml');
  put(r, '.spectoflow/config.json', JSON.stringify({ environments: { local: { type: 'compose', url: 'http://localhost:3000', health: '/health' } } }));
  const one = card.detect(r);
  assert.strictEqual(find(one, 'deliver'), 'Deliver: `spectoflow deliver` — local: compose docker-compose.yml → http://localhost:3000/health');
  put(r, '.spectoflow/config.json', JSON.stringify({ environments: { local: { type: 'compose', url: 'http://localhost:3000', health: '/health' }, vps: { type: 'ssh', host: 'app.example.com', user: 'deploy', path: '/srv/app', url: 'https://app.example.com' } } }));
  const two = card.detect(r);
  assert.match(find(two, 'deliver'), /^Deliver: `spectoflow deliver --env=<name>` — local: .*; vps: ssh deploy@app\.example\.com:\/srv\/app → https:\/\/app\.example\.com$/);
  assert.notStrictEqual(one.fingerprint, two.fingerprint, 'a new environment makes the saved card stale');
  const plain = tmp(); put(plain, 'server.py', 'x = 1\n');
  assert.strictEqual(find(card.detect(plain), 'deliver'), undefined, 'no environment, no Deliver line');
});

test('an empty repo yields the minimal card, and writing it twice changes nothing', () => {
  const r = tmp();
  put(r, 'README.md', '# idea\n');
  const d = card.detect(r);
  assert.strictEqual(d.empty, true);
  assert.deepStrictEqual(d.facts.map((f) => f.key), ['state']);
  assert.match(d.facts[0].text, /^New project, no code yet/);
  assert.strictEqual(card.write(r).changed, true);
  const file = pm.fileFor(r), before = fs.readFileSync(file, 'utf8');
  assert.match(before, /^# Project memory\n\n## Project\n<!-- spectoflow:card fp:\w+ v:1 -->\n- New project, no code yet.*<!-- id:pc-state by:code at:\d{4}-\d{2}-\d{2} -->\n/);
  assert.strictEqual(card.write(r).changed, false);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'byte for byte');
});

test('the card stays under its size cap, even for a big project', () => {
  const r = tmp();
  const deps = {}; for (const n of ['next', 'react', 'vue', 'express', 'fastify']) deps[n] = '1';
  put(r, 'package.json', JSON.stringify({ engines: { node: '>=20' }, scripts: { dev: 'x', build: 'b', test: 't' }, dependencies: deps, workspaces: ['packages/*'] }));
  for (let i = 0; i < 20; i++) put(r, `mod${i}-with-a-quite-long-folder-name/index.js`, 'x');
  for (const n of ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbb', 'cccccccccccccccccc', 'dddddddddddddddd', 'eeeeeeeeeeeee', 'ffffffffffffff', 'gggggggggggg']) put(r, `packages/${n}/index.js`, 'x');
  const d = card.detect(r);
  assert.ok(card.cardBytes(d.facts) <= card.CARD_BYTES, `card is ${card.cardBytes(d.facts)} bytes`);
  assert.strictEqual(d.facts[0].key, 'stack', 'the first fact survives');
  assert.ok(d.facts.length >= 4);
  assert.ok(d.facts.every((f) => Buffer.byteLength(f.text) <= 300));
  // the cap really cuts: with many more modules than fit, the tail is dropped
  assert.ok(d.facts.filter((f) => f.key.startsWith('mod-')).length <= 6);
});

test('a refresh replaces the lines code wrote and leaves the others exactly as they are', () => {
  const r = nodeProject();
  card.write(r);
  const file = pm.fileFor(r);
  pm.add({ category: 'project', text: "Hosted on the client's own VPS, behind their VPN", by: 'agent' }, file);
  pm.add({ category: 'pitfalls', text: 'Never run the seed against staging' }, file);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\n## Notes\nfree text — kept\n');
  const mine = fs.readFileSync(file, 'utf8').split('\n').filter((l) => /VPS|seed|free text/.test(l));
  assert.strictEqual(mine.length, 3);
  put(r, 'package.json', JSON.stringify({ scripts: { dev: 'next dev', test: 'jest' }, dependencies: { next: '14' } }));
  fs.rmSync(path.join(r, 'pnpm-lock.yaml'));
  put(r, 'api/index.ts', 'export {}');
  assert.strictEqual(card.status(r).stale, true);
  assert.strictEqual(card.write(r).changed, true);
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /Test: npm test/);
  assert.doesNotMatch(after, /vitest|pnpm/);
  assert.match(after, /Module `api\/`/);
  for (const l of mine) assert.ok(after.split('\n').includes(l), `kept: ${l}`);
  assert.match(after, /\n## Notes\nfree text — kept\n$/);
  assert.strictEqual(card.status(r).stale, false);
  assert.strictEqual((after.match(/spectoflow:card/g) || []).length, 1);
  assert.strictEqual((after.match(/^## Project$/gm) || []).length, 1);
});

test('a line the user edited is theirs: a refresh no longer rewrites it', () => {
  const r = nodeProject(); card.write(r);
  const file = pm.fileFor(r);
  assert.strictEqual(pm.read(file).entries.find((e) => e.id === 'pc-stack').by, 'code');
  pm.update('pc-stack', { text: 'Stack: Node 20 on Alpine (our base image)' }, file);
  put(r, 'package.json', JSON.stringify({ scripts: { dev: 'x' } }));
  card.write(r);
  const all = pm.read(file).entries.map((e) => e.text);
  assert.ok(all.includes('Stack: Node 20 on Alpine (our base image)'));
  assert.ok(all.some((t) => /^Stack: Node\.js/.test(t)), 'and the fresh one sits next to it');
});

test('a memory written before the card existed gets the Project section on top, nothing else moves', () => {
  const r = tmp(); put(r, 'package.json', '{"scripts":{"test":"t"}}');
  const tail = '## Conventions\n- Tabs, not spaces <!-- id:m1 by:user -->\n\n## Pitfalls\n- hand written\n';
  put(r, '.spectoflow/memory.md', '# Project memory\n\n' + tail);
  card.write(r);
  const after = fs.readFileSync(pm.fileFor(r), 'utf8');
  assert.match(after, /^# Project memory\n\n## Project\n<!-- spectoflow:card/);
  assert.ok(after.endsWith(tail));
});

test('ensure: writes when there is no card or it is stale, otherwise does nothing', () => {
  const r = nodeProject();
  assert.strictEqual(card.ensure(r).changed, true);
  assert.deepStrictEqual(card.ensure(r), { changed: false, fresh: true });
  put(r, 'Dockerfile', 'FROM node\n');
  assert.strictEqual(card.ensure(r).changed, true);
});

test('memory.read surfaces the card, and its staleness', async () => {
  const r = nodeProject();
  put(r, '.spectoflow/config.json', '{"mode":"semi"}\n');
  card.write(r);
  const ctx = { emit: () => {} };
  const res = await ops['memory.read'](r, {}, ctx);
  assert.strictEqual(res.entries[0].category, 'project');
  assert.ok(res.entries.some((e) => e.id === 'pc-stack'));
  assert.deepStrictEqual({ saved: res.card.saved, stale: res.card.stale }, { saved: true, stale: false });
  put(r, 'go.mod', 'module x\n');
  assert.strictEqual((await ops['memory.read'](r, {}, ctx)).card.stale, true);
});

test('init writes the card; an empty folder gets the minimal one', () => {
  const env = { ...process.env, SPECTOFLOW_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'stf-card-h-')) };
  const empty = tmp();
  execFileSync('node', [BIN, 'init', empty, '--agent=claude'], { env, stdio: 'pipe' });
  assert.match(fs.readFileSync(pm.fileFor(empty), 'utf8'), /## Project\n<!-- spectoflow:card[^\n]*\n- New project, no code yet/);
  const app = nodeProject();
  execFileSync('node', [BIN, 'init', app, '--agent=claude'], { env, stdio: 'pipe' });
  assert.match(fs.readFileSync(pm.fileFor(app), 'utf8'), /- Stack: Node\.js >=20 \+ TypeScript \(pnpm\)/);
});

test('spectoflow context: --json, --refresh, and a stale warning', () => {
  const env = { ...process.env, SPECTOFLOW_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'stf-card-h-')) };
  const r = nodeProject();
  execFileSync('node', [BIN, 'init', r, '--agent=claude'], { env, stdio: 'pipe' });
  const run = (...a) => execFileSync('node', [BIN, 'context', ...a], { cwd: r, env, encoding: 'utf8' });
  const j = JSON.parse(run('--json'));
  assert.strictEqual(j.saved, true); assert.strictEqual(j.stale, false);
  assert.ok(j.bytes <= card.CARD_BYTES); assert.ok(j.facts.some((f) => f.key === 'stack'));
  put(r, 'Dockerfile', 'FROM node\n');
  assert.match(run(), /out of date/);
  assert.strictEqual(JSON.parse(run('--json')).stale, true);
  assert.match(run('--refresh'), /Card written/);
  assert.match(run(), /up to date/);
  assert.match(execFileSync('node', [BIN, 'context', '-h'], { env, encoding: 'utf8' }), /--refresh/);
});

test('yolo is an accepted mode: project settings and global defaults', async () => {
  const r = tmp();
  put(r, '.spectoflow/config.json', '{"mode":"semi"}\n');
  await ops['settings.save'](r, { mode: 'yolo' }, { emit: () => {} });
  const cfg = JSON.parse(fs.readFileSync(path.join(r, '.spectoflow', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.mode, 'yolo');
  assert.strictEqual(globalConfig.set('defaults.mode', 'yolo'), 'yolo');
  assert.throws(() => globalConfig.set('defaults.mode', 'turbo'), /autopilot, semi, manual, yolo/);
});
