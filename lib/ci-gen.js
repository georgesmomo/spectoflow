'use strict';
/*
 * Writing the project's CI from what is in the project (D100a): `spectoflow ci init`, and the dashboard's "Create the CI" button.
 *
 * Detection is a handful of file reads at the project's root (never a deep walk, never a command run): package.json (scripts, the test /
 * build / lint scripts that really exist, Playwright), the lock file that says npm / pnpm / yarn, pyproject.toml / requirements.txt /
 * uv.lock / poetry.lock, go.mod, Cargo.toml. One job per language, in parallel, with the usual steps: install, lint / typecheck / build when the project
 * has those scripts, the tests; and an end-to-end job (`npx playwright install --with-deps`, the report kept as an artifact) when the
 * project has Playwright and the tests do not already run it. Java, .NET, Ruby and PHP are recognised and named in the notes, not generated:
 * a wrong guess there would be worse than none.
 *
 * What it will not do: overwrite a file (an existing CI is refused; `asNew` writes `<file>.new` beside it), follow a symlink out of the
 * project, put a project value into the YAML that did not pass a fixed pattern (versions are digits and dots; script names come from a fixed list).
 * GitHub actions are pinned to a major version (`actions/checkout@v4`); GitLab images to a major (`node:22`, `python:3.12`).
 */
const fs = require('fs');
const path = require('path');

class CiError extends Error { constructor(code, message, extra = {}) { super(message); this.code = code; this.status = extra.status || 409; Object.assign(this, extra); } }

const FILES = { github: '.github/workflows/ci.yml', gitlab: '.gitlab-ci.yml' };
const ALSO_EXISTS = { github: ['.github/workflows/ci.yaml'], gitlab: [] };
const E2E_SCRIPTS = ['test:e2e', 'e2e', 'test:playwright', 'playwright'];
const DEFAULT_NODE = '22', DEFAULT_PYTHON = '3.12', DEFAULT_GO = '1.23';

const read = (root, f) => { try { const fp = path.join(root, f); return fs.lstatSync(fp).isFile() ? fs.readFileSync(fp, 'utf8') : null; } catch { return null; } };
const has = (root, f) => { try { return fs.lstatSync(path.join(root, f)).isFile(); } catch { return false; } };
const isDir = (root, f) => { try { return fs.lstatSync(path.join(root, f)).isDirectory(); } catch { return false; } };

// ---- detection ----------------------------------------------------------------------------------------------------------
function detectNode(root) {
  const raw = read(root, 'package.json'); if (raw == null) return null;
  let pkg; try { pkg = JSON.parse(raw); } catch { return null; }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return null;
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const real = (n) => typeof scripts[n] === 'string' && scripts[n].trim() && !(n === 'test' && /no test specified/.test(scripts[n]));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const pmField = typeof pkg.packageManager === 'string' ? /^(npm|pnpm|yarn|bun)@(\d+)/.exec(pkg.packageManager) : null;
  let pm = has(root, 'pnpm-lock.yaml') ? 'pnpm' : has(root, 'yarn.lock') ? 'yarn' : has(root, 'package-lock.json') ? 'npm' : pmField && pmField[1] !== 'bun' ? pmField[1] : 'npm';
  const lock = pm === 'pnpm' ? has(root, 'pnpm-lock.yaml') : pm === 'yarn' ? has(root, 'yarn.lock') : has(root, 'package-lock.json');
  const yarnModern = pm === 'yarn' && (has(root, '.yarnrc.yml') || (pmField && pmField[1] === 'yarn' && Number(pmField[2]) >= 2));
  let nodeVersion = null, nodeFile = null;
  if (has(root, '.nvmrc')) nodeFile = '.nvmrc'; else if (has(root, '.node-version')) nodeFile = '.node-version';
  const m = nodeFile ? /(\d{2})/.exec(read(root, nodeFile) || '') : pkg.engines && typeof pkg.engines.node === 'string' ? /(\d{2})/.exec(pkg.engines.node) : null;
  if (m) nodeVersion = m[1];
  const playwright = !!(deps['@playwright/test'] || deps.playwright);
  const e2eScript = playwright ? E2E_SCRIPTS.find((n) => real(n) && n !== 'test') || null : null;
  const testRunsPlaywright = real('test') && /playwright/.test(scripts.test);
  return {
    id: 'node', pm, lock, yarnModern, nodeVersion: nodeVersion || DEFAULT_NODE, nodeFile,
    pnpmVersion: pm === 'pnpm' && !(pmField && pmField[1] === 'pnpm') ? '10' : null,
    steps: ['lint', 'typecheck', 'build', 'test'].filter(real),
    e2e: playwright && !testRunsPlaywright ? { script: e2eScript } : null,
  };
}

function detectPython(root) {
  const has2 = ['pyproject.toml', 'setup.py', 'Pipfile', 'requirements.txt', 'requirements-dev.txt'].filter((f) => has(root, f));
  if (!has2.length) return null;
  const text = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'pytest.ini', 'tox.ini'].map((f) => read(root, f) || '').join('\n');
  const mentionsPytest = /pytest/i.test(text);
  const ver = /^\s*(\d+\.\d+)/.exec(read(root, '.python-version') || '');
  const poetry = has(root, 'poetry.lock') || /\[tool\.poetry\]/.test(read(root, 'pyproject.toml') || '');
  const flavor = has(root, 'uv.lock') ? 'uv' : poetry ? 'poetry' : has(root, 'requirements.txt') ? 'pip-requirements' : 'pip-editable';
  const tests = has(root, 'pytest.ini') || has(root, 'conftest.py') || mentionsPytest || isDir(root, 'tests') || isDir(root, 'test');
  return { id: 'python', version: ver ? ver[1] : DEFAULT_PYTHON, flavor, devRequirements: has(root, 'requirements-dev.txt'), tests, mentionsPytest };
}
function detectGo(root) {
  const g = read(root, 'go.mod'); if (g == null) return null;
  const m = /^go\s+(\d+\.\d+)/m.exec(g);
  return { id: 'go', version: m ? m[1] : DEFAULT_GO };
}
function detectRust(root) { return has(root, 'Cargo.toml') ? { id: 'rust' } : null; }
function unsupported(root) {
  const out = [];
  if (has(root, 'pom.xml') || has(root, 'build.gradle') || has(root, 'build.gradle.kts')) out.push('Java / Kotlin');
  if (has(root, 'Gemfile')) out.push('Ruby');
  if (has(root, 'composer.json')) out.push('PHP');
  try { if (fs.readdirSync(root).some((n) => /\.(csproj|sln)$/.test(n))) out.push('.NET'); } catch { /* unreadable */ }
  return out;
}

// → { stacks:[…], unsupported:[…], branch } (the branch the CI runs on for a push: main, master, else main)
function detect(root, { branches } = {}) {
  const stacks = [detectNode(root), detectPython(root), detectGo(root), detectRust(root)].filter(Boolean);
  const names = Array.isArray(branches) ? branches : [];
  const branch = names.includes('main') ? 'main' : names.includes('master') ? 'master' : 'main';
  return { stacks, unsupported: unsupported(root), branch };
}

// ---- GitHub Actions -------------------------------------------------------------------------------------------------------
const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const uses = (what, w) => [`      - uses: ${what}`].concat(w && Object.keys(w).length ? ['        with:'].concat(Object.entries(w).map(([k, v]) => `          ${k}: ${typeof v === 'boolean' ? v : q(v)}`)) : []);
const runStep = (cmd, name) => [`      - ${name ? `name: ${name}\n        run: ${cmd}` : `run: ${cmd}`}`];

function nodeInstall(n) {
  if (n.pm === 'pnpm') return 'pnpm install --frozen-lockfile';
  if (n.pm === 'yarn') return n.yarnModern ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
  return n.lock ? 'npm ci' : 'npm install';
}
const nodeRun = (n, script) => (n.pm === 'npm' ? (script === 'test' ? 'npm test' : `npm run ${script}`) : n.pm === 'pnpm' ? (script === 'test' ? 'pnpm test' : `pnpm run ${script}`) : (script === 'test' ? 'yarn test' : `yarn ${script}`));
const nodeExec = (n, cmd) => (n.pm === 'pnpm' ? `pnpm exec ${cmd}` : n.pm === 'yarn' ? `yarn ${cmd}` : `npx ${cmd}`);

function ghNodeSetup(n) {
  const lines = uses('actions/checkout@v4');
  if (n.pm === 'pnpm') lines.push(...uses('pnpm/action-setup@v4', n.pnpmVersion ? { version: n.pnpmVersion } : null));
  if (n.yarnModern) lines.push(...runStep('corepack enable'));
  const w = n.nodeFile ? { 'node-version-file': n.nodeFile } : { 'node-version': n.nodeVersion };
  if (n.lock) w.cache = n.pm;
  lines.push(...uses('actions/setup-node@v4', w), ...runStep(nodeInstall(n)));
  return lines;
}

function ghJob(s) {
  const head = (id, name) => [`  ${id}:`, `    name: ${name}`, '    runs-on: ubuntu-latest', '    steps:'];
  if (s.id === 'node') {
    const jobs = [];
    const steps = ghNodeSetup(s);
    s.steps.forEach((st) => steps.push(...runStep(nodeRun(s, st))));
    jobs.push(head('node', `Node.js (${s.pm})`).concat(steps));
    if (s.e2e) {
      const e = ghNodeSetup(s);
      e.push(...runStep(nodeExec(s, 'playwright install --with-deps'), 'Install the browsers'));
      e.push(...runStep(s.e2e.script ? nodeRun(s, s.e2e.script) : nodeExec(s, 'playwright test'), 'End-to-end tests'));
      e.push('      - uses: actions/upload-artifact@v4', '        if: ${{ !cancelled() }}', '        with:', "          name: 'playwright-report'", "          path: 'playwright-report/'", "          retention-days: '14'", "          if-no-files-found: 'ignore'");
      jobs.push(head('e2e', 'End-to-end (Playwright)').concat(e));
    }
    return jobs;
  }
  if (s.id === 'python') {
    const e = [...uses('actions/checkout@v4'), ...uses('actions/setup-python@v5', { 'python-version': s.version })];
    if (s.flavor === 'uv') {
      e.push(...uses('astral-sh/setup-uv@v5'), ...runStep('uv sync'), ...runStep(s.tests ? `uv run ${s.mentionsPytest ? '' : '--with pytest '}pytest` : 'uv run python -m compileall -q .'));
    } else if (s.flavor === 'poetry') {
      e.push(...runStep('pip install poetry'), ...runStep('poetry install'), ...runStep(s.tests ? 'poetry run python -m pytest' : 'poetry run python -m compileall -q .'));
    } else {
      e.push(...runStep('python -m pip install --upgrade pip'));
      e.push(...runStep(s.flavor === 'pip-requirements' ? 'pip install -r requirements.txt' : 'pip install -e .'));
      if (s.devRequirements) e.push(...runStep('pip install -r requirements-dev.txt'));
      if (s.tests) { if (!s.mentionsPytest) e.push(...runStep('pip install pytest')); e.push(...runStep('python -m pytest')); } else e.push(...runStep('python -m compileall -q .'));
    }
    return [head('python', 'Python').concat(e)];
  }
  if (s.id === 'go') {
    return [head('go', 'Go').concat(uses('actions/checkout@v4'), uses('actions/setup-go@v5', { 'go-version-file': 'go.mod' }), runStep('go build ./...'), runStep('go vet ./...'), runStep('go test ./...'))];
  }
  return [head('rust', 'Rust').concat(uses('actions/checkout@v4'), runStep('cargo build'), runStep('cargo test'))];
}

function githubYaml(d) {
  const lines = [
    '# Written by spectoflow (spectoflow ci init) from what is in the project. Edit it freely: spectoflow never rewrites this file.',
    'name: CI', '', 'on:', '  push:', `    branches: [${d.branch}]`, '  pull_request:', '',
    'permissions:', '  contents: read', '', 'concurrency:', '  group: ci-${{ github.workflow }}-${{ github.ref }}', '  cancel-in-progress: true', '', 'jobs:',
  ];
  d.stacks.forEach((s) => ghJob(s).forEach((j) => { lines.push(...j, ''); }));
  return lines.join('\n').replace(/\n+$/, '\n');
}

// ---- GitLab CI --------------------------------------------------------------------------------------------------------------
function glScript(cmds) { return ['  script:'].concat(cmds.map((c) => `    - ${c}`)); }
function glJobs(s) {
  if (s.id === 'node') {
    const image = `node:${s.nodeVersion || DEFAULT_NODE}`;
    const before = [];
    if (s.pm === 'pnpm') before.push(`corepack enable`);
    if (s.yarnModern) before.push('corepack enable');
    const cache = s.lock ? ['  cache:', `    key:`, `      files:`, `        - ${s.pm === 'pnpm' ? 'pnpm-lock.yaml' : s.pm === 'yarn' ? 'yarn.lock' : 'package-lock.json'}`, '    paths:', `      - ${s.pm === 'npm' ? '.npm/' : s.pm === 'pnpm' ? '.pnpm-store/' : '.yarn/cache/'}`] : [];
    const install = s.pm === 'npm' ? (s.lock ? 'npm ci --cache .npm --prefer-offline' : 'npm install') : nodeInstall(s);
    const head = (name) => [`${name}:`, '  stage: test', `  image: ${image}`];
    const job = head('node').concat(cache, before.length ? ['  before_script:'].concat(before.map((b) => `    - ${b}`)) : [], glScript([install, ...s.steps.map((st) => nodeRun(s, st))]));
    const jobs = [job];
    if (s.e2e) {
      jobs.push(head('e2e').concat(cache, before.length ? ['  before_script:'].concat(before.map((b) => `    - ${b}`)) : [], glScript([install, nodeExec(s, 'playwright install --with-deps'), s.e2e.script ? nodeRun(s, s.e2e.script) : nodeExec(s, 'playwright test')]), ['  artifacts:', '    when: always', '    paths:', '      - playwright-report/', '    expire_in: 2 weeks']));
    }
    return jobs;
  }
  if (s.id === 'python') {
    const cmds = [];
    if (s.flavor === 'uv') cmds.push('pip install uv', 'uv sync', s.tests ? `uv run ${s.mentionsPytest ? '' : '--with pytest '}pytest` : 'uv run python -m compileall -q .');
    else if (s.flavor === 'poetry') cmds.push('pip install poetry', 'poetry install', s.tests ? 'poetry run python -m pytest' : 'poetry run python -m compileall -q .');
    else {
      cmds.push(s.flavor === 'pip-requirements' ? 'pip install -r requirements.txt' : 'pip install -e .');
      if (s.devRequirements) cmds.push('pip install -r requirements-dev.txt');
      if (s.tests) { if (!s.mentionsPytest) cmds.push('pip install pytest'); cmds.push('python -m pytest'); } else cmds.push('python -m compileall -q .');
    }
    return [['python:', '  stage: test', `  image: python:${s.version}`].concat(glScript(cmds))];
  }
  if (s.id === 'go') return [['go:', '  stage: test', `  image: golang:${s.version}`].concat(glScript(['go build ./...', 'go vet ./...', 'go test ./...']))];
  return [['rust:', '  stage: test', '  image: rust:1'].concat(glScript(['cargo build', 'cargo test']))];
}

function gitlabYaml(d) {
  const lines = ['# Written by spectoflow (spectoflow ci init) from what is in the project. Edit it freely: spectoflow never rewrites this file.', 'stages:', '  - test', ''];
  d.stacks.forEach((s) => glJobs(s).forEach((j) => { lines.push(...j, ''); }));
  return lines.join('\n').replace(/\n+$/, '\n');
}

// ---- generate / write -----------------------------------------------------------------------------------------------------------
// → { provider, path, content, stacks:[ids], jobs:n, notes:[…] }. Throws CiError('nothing-detected') when there is nothing to build a CI from.
function generate(root, provider, { branches } = {}) {
  if (!Object.prototype.hasOwnProperty.call(FILES, provider)) throw new CiError('bad-provider', 'Pick github or gitlab.', { status: 400 });
  const d = detect(root, { branches });
  if (!d.stacks.length) throw new CiError('nothing-detected', `No test or build setup was found at the root of the project (package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml).${d.unsupported.length ? ` ${d.unsupported.join(', ')} ${d.unsupported.length === 1 ? 'was' : 'were'} recognised but spectoflow does not write a CI for ${d.unsupported.length === 1 ? 'it' : 'them'} yet.` : ''}`);
  const content = provider === 'github' ? githubYaml(d) : gitlabYaml(d);
  const notes = [];
  d.stacks.forEach((s) => {
    if (s.id === 'node' && !s.steps.length) notes.push('package.json has no test, build or lint script: the Node job only installs.');
    if (s.id === 'node' && s.e2e) notes.push('Playwright was found: an end-to-end job installs the browsers and runs the tests. Check that playwright.config starts your app (webServer).');
    if (s.id === 'python' && !s.tests) notes.push('No Python tests were found: the job only installs and checks that the files compile.');
  });
  if (d.unsupported.length) notes.push(`${d.unsupported.join(', ')} recognised but not generated: add its job by hand.`);
  return { provider, path: FILES[provider], content, stacks: d.stacks.map((s) => s.id), jobs: d.stacks.reduce((n, s) => n + (s.id === 'node' && s.e2e ? 2 : 1), 0), branch: d.branch, notes };
}

function existing(root, provider) {
  return [FILES[provider], ...ALSO_EXISTS[provider]].find((f) => { try { fs.lstatSync(path.join(root, f)); return true; } catch { return false; } }) || null;
}

// Refuses a symlink anywhere on the way to the file (a link out of the project would let the write land elsewhere).
function safeTarget(root, rel) {
  let cur = root;
  for (const part of rel.split('/')) {
    cur = path.join(cur, part);
    try { if (fs.lstatSync(cur).isSymbolicLink()) throw new CiError('symlink', `${rel} goes through a symbolic link: spectoflow will not write there.`); } catch (e) { if (e instanceof CiError) throw e; /* does not exist yet */ }
  }
  return cur;
}

/*
 * → { ...generate(), written, file, dryRun?, asNew? }. An existing CI file is never touched: `CiError('exists')` (409) — or, with `asNew`, the new
 * content goes to `<file>.new` beside it. `dryRun` writes nothing and returns the content.
 */
function write(root, provider, { dryRun = false, asNew = false, branches } = {}) {
  const g = generate(root, provider, { branches });
  const found = existing(root, provider);
  if (found && !asNew) throw new CiError('exists', `${found} already exists: spectoflow never overwrites a CI file. Compare it with the suggestion (use --new to write ${g.path}.new beside it).`, { file: found });
  const rel = asNew && found ? `${g.path}.new` : g.path;
  if (dryRun) return { ...g, file: rel, written: false, dryRun: true, asNew: !!(asNew && found) };
  const target = safeTarget(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  safeTarget(root, rel);
  try { fs.writeFileSync(target, g.content, { flag: asNew && found ? 'w' : 'wx', mode: 0o644 }); } catch (e) { if (e.code === 'EEXIST') throw new CiError('exists', `${rel} appeared while writing: nothing was overwritten.`, { file: rel }); throw e; }
  return { ...g, file: rel, written: true, asNew: !!(asNew && found) };
}

// What the dashboard shows before a click: what would be written for each provider, and which CI files exist already.
function overview(root, provider, { branches } = {}) {
  const files = {};
  for (const p of Object.keys(FILES)) files[p] = { path: FILES[p], exists: !!existing(root, p) };
  let preview = null, error = null;
  try { preview = generate(root, provider, { branches }); } catch (e) { if (e instanceof CiError) error = { code: e.code, message: e.message }; else throw e; }
  return { provider, files, preview, error };
}

module.exports = { detect, generate, write, overview, existing, CiError, FILES };
