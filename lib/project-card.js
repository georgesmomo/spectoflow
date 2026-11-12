'use strict';
/*
 * The project card (D81) — the factual part of the project memory (.spectoflow/memory.md, section "Project"):
 * language(s) and versions, package manager, framework hints, the commands to install / run / test / build,
 * how it is deployed today, and the top-level modules, one line each. Deterministic, zero dependency, a
 * bounded file scan (like lib/workflow-detect.js) — it reads, it never runs anything.
 *
 * Written by code, refreshed by code: the lines it owns carry `by:code`, and a marker comment holds a
 * fingerprint of the files the card is derived from, so a later call can tell "stale". Every other line of
 * the section (the agent's refinements, the user's additions) is left exactly as it is — see
 * memory-store `syncGenerated`. Kept small (CARD_BYTES): it is read at the start of every session.
 *
 *   detect(root)      → { empty, facts: [{ key, text }], fingerprint, truncated }
 *   status(root)      → { saved, stale, fingerprint, saved… }   (cheap enough for a dashboard read)
 *   write(root)       → detect + write into the memory file  → { changed, facts, fingerprint, file }
 *   ensure(root)      → write only when there is no card yet or the files changed since
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const projectMemory = require('./project-memory');
const environments = require('./environments');

const CARD_BYTES = 1500;          // total text of the card
const FACT_CHARS = 230;           // one line
const MAX_MODULES = 6;
const LIMITS = { depth: 3, entries: 3000 };
const CATEGORY = 'project';
const MARKER_PREFIX = '<!-- spectoflow:card';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.spectoflow', 'vendor', 'dist', 'build', 'target', '.venv', 'venv', 'env', '__pycache__', 'coverage', '.next', '.nuxt', 'out', '.cache', '.turbo', '.svelte-kit', '.idea', '.vscode']);
const NOT_MODULES = new Set(['docs', 'doc', 'specs', 'spec', 'plans', 'plan', 'test', 'tests', '__tests__', 'e2e', 'node_modules', 'demo', 'examples', 'example', 'fixtures', 'eval']);
const LANG_BY_EXT = { '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript', '.ts': 'TypeScript', '.tsx': 'TypeScript', '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.rb': 'Ruby', '.php': 'PHP', '.swift': 'Swift', '.c': 'C', '.cpp': 'C++', '.h': 'C', '.vue': 'Vue', '.svelte': 'Svelte', '.dart': 'Dart', '.scala': 'Scala', '.ex': 'Elixir', '.exs': 'Elixir', '.sh': 'Shell', '.html': 'HTML' };
const SOURCE_EXT = new Set(Object.keys(LANG_BY_EXT).filter((e) => e !== '.html'));
const HINTS = {
  src: 'application source', app: 'application code', lib: 'shared library code', server: 'server side', backend: 'back end', api: 'API',
  client: 'client side', frontend: 'front end', web: 'web app', cmd: 'command entry points', internal: 'private packages', pkg: 'reusable packages',
  components: 'UI components', pages: 'pages and routes', routes: 'routes', models: 'data models', db: 'database code', migrations: 'database migrations',
  scripts: 'helper scripts', infra: 'infrastructure', deploy: 'deployment files', config: 'configuration', public: 'static assets', static: 'static assets',
  bin: 'executables', tools: 'tooling', prisma: 'database schema', terraform: 'infrastructure as code', k8s: 'Kubernetes manifests', charts: 'Helm charts',
  templates: 'templates', views: 'views', controllers: 'controllers', services: 'services', packages: 'workspace packages', apps: 'workspace apps', mobile: 'mobile app',
};
const WORKSPACE_PARENTS = new Set(['packages', 'apps', 'services']);

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const unique = (a) => [...new Set(a.filter(Boolean))];

function read(root, rel, max = 200000) {
  try {
    const fp = path.join(root, rel);
    if (!fs.statSync(fp).isFile()) return null;
    return fs.readFileSync(fp, 'utf8').slice(0, max);
  } catch { return null; }
}
const exists = (root, rel) => { try { fs.statSync(path.join(root, rel)); return true; } catch { return false; } };
const firstExisting = (root, names) => names.find((n) => exists(root, n)) || null;
const jsonOf = (txt) => { try { return JSON.parse(txt); } catch { return null; } };

// One bounded walk: top-level names, source files per top-level folder, language histogram.
function walk(root, limits = LIMITS) {
  const out = { top: [], topDirs: new Map(), langs: new Map(), sources: 0, truncated: false };
  let seen = 0;
  let top;
  try { top = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  out.top = top.filter((e) => !(e.name.startsWith('.') && e.name !== '.github') && !SKIP_DIRS.has(e.name)).map((e) => (e.isDirectory() ? e.name + '/' : e.name)).sort();
  const countFile = (name, bucket) => {
    const ext = path.extname(name).toLowerCase();
    if (!SOURCE_EXT.has(ext)) return;
    out.sources++; bucket.src++;
    out.langs.set(LANG_BY_EXT[ext], (out.langs.get(LANG_BY_EXT[ext]) || 0) + 1);
  };
  const rootBucket = { src: 0, sub: [] };
  const visit = (dir, depth, bucket) => {
    if (out.truncated) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (++seen > limits.entries) { out.truncated = true; return; }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('.') || depth >= limits.depth) continue;
        visit(path.join(dir, e.name), depth + 1, bucket);
      } else if (e.isFile()) countFile(e.name, bucket);
    }
  };
  for (const e of top) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    if (e.isDirectory()) {
      const bucket = { src: 0, sub: [] };
      try { bucket.sub = fs.readdirSync(path.join(root, e.name), { withFileTypes: true }).filter((x) => x.isDirectory() && !x.name.startsWith('.') && !SKIP_DIRS.has(x.name)).map((x) => x.name).sort(); } catch (_) {}
      out.topDirs.set(e.name, bucket);
      visit(path.join(root, e.name), 1, bucket);
    } else if (e.isFile()) countFile(e.name, rootBucket);
  }
  out.rootSources = rootBucket.src;
  return out;
}

// ---- ecosystems: each returns { stack, install, run, test, build, hint } or null ---------------------------------
const FRAMEWORKS_JS = [['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@sveltejs/kit', 'SvelteKit'], ['astro', 'Astro'], ['@remix-run/react', 'Remix'], ['@angular/core', 'Angular'], ['vue', 'Vue'], ['react', 'React'], ['svelte', 'Svelte'],
  ['@nestjs/core', 'NestJS'], ['fastify', 'Fastify'], ['express', 'Express'], ['hono', 'Hono'], ['koa', 'Koa'], ['electron', 'Electron'], ['expo', 'Expo'], ['react-native', 'React Native'], ['vite', 'Vite']];

function nodeEco(root) {
  const raw = read(root, 'package.json'); if (raw == null) return null;
  const pkg = jsonOf(raw); if (!pkg || typeof pkg !== 'object') return null;
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const lock = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['package-lock.json', 'npm']].find(([f]) => exists(root, f));
  const pm = (typeof pkg.packageManager === 'string' && pkg.packageManager.split('@')[0]) || (lock && lock[1]) || 'npm';
  const ver = (pkg.engines && pkg.engines.node) || (read(root, '.nvmrc') || read(root, '.node-version') || '').trim() || ((read(root, '.tool-versions') || '').match(/^nodejs?\s+(\S+)/m) || [])[1];
  const ts = !!(deps.typescript || exists(root, 'tsconfig.json'));
  const fw = FRAMEWORKS_JS.filter(([d]) => deps[d]).map(([, n]) => n);
  // Vite/React etc. are noise next to a meta-framework: keep the first few.
  const frameworks = fw.slice(0, 4);
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const cmd = (s) => (pm === 'npm' ? (['start', 'test'].includes(s) ? `npm ${s}` : `npm run ${s}`) : pm === 'bun' ? `bun run ${s}` : `${pm} ${s}`);
  const real = (s) => scripts[s] && !/no test specified/.test(String(scripts[s]));
  const runScript = ['dev', 'start', 'serve'].find(real);
  return {
    stack: `Node.js${ver ? ' ' + clip(String(ver), 20) : ''}${ts ? ' + TypeScript' : ''} (${pm})${pkg.workspaces ? ', workspaces' : ''}${frameworks.length ? ' — ' + frameworks.join(', ') : ''}`,
    install: `${pm} install`,
    run: runScript ? cmd(runScript) : null,
    test: real('test') ? cmd('test') : null,
    build: real('build') ? cmd('build') : null,
  };
}

function pythonEco(root) {
  const pyproject = read(root, 'pyproject.toml'), reqs = read(root, 'requirements.txt'), pipfile = read(root, 'Pipfile'), setup = read(root, 'setup.py');
  if (pyproject == null && reqs == null && pipfile == null && setup == null) return null;
  const all = [pyproject, reqs, pipfile, setup].filter(Boolean).join('\n');
  const ver = ((pyproject || '').match(/requires-python\s*=\s*["']([^"']+)["']/) || [])[1] || (read(root, '.python-version') || '').trim() || undefined;
  const tool = exists(root, 'uv.lock') || /\[tool\.uv\]/.test(pyproject || '') ? 'uv' : exists(root, 'poetry.lock') || /\[tool\.poetry\]/.test(pyproject || '') ? 'poetry' : pipfile != null ? 'pipenv' : 'pip';
  const run = (c) => (tool === 'uv' ? `uv run ${c}` : tool === 'poetry' ? `poetry run ${c}` : tool === 'pipenv' ? `pipenv run ${c}` : c);
  const fw = unique([...all.matchAll(/\b(django|fastapi|flask|streamlit|celery|sqlalchemy)\b/gi)].map((m) => m[1].toLowerCase()));
  const label = { django: 'Django', fastapi: 'FastAPI', flask: 'Flask', streamlit: 'Streamlit', celery: 'Celery', sqlalchemy: 'SQLAlchemy' };
  const hasPytest = /\bpytest\b/i.test(all) || exists(root, 'pytest.ini') || exists(root, 'conftest.py') || exists(root, 'tests/conftest.py');
  return {
    stack: `Python${ver ? ' ' + clip(ver, 20) : ''} (${tool})${fw.length ? ' — ' + fw.slice(0, 4).map((f) => label[f]).join(', ') : ''}`,
    install: tool === 'uv' ? 'uv sync' : tool === 'poetry' ? 'poetry install' : tool === 'pipenv' ? 'pipenv install' : reqs != null ? 'pip install -r requirements.txt' : 'pip install -e .',
    run: exists(root, 'manage.py') ? run('python manage.py runserver') : fw.includes('streamlit') ? run('streamlit run app.py') : null,
    test: hasPytest ? run('pytest') : null,
    build: null,
  };
}

function goEco(root) {
  const mod = read(root, 'go.mod'); if (mod == null) return null;
  const ver = (mod.match(/^go\s+(\S+)/m) || [])[1];
  const cmdDir = (() => { try { return fs.readdirSync(path.join(root, 'cmd'), { withFileTypes: true }).find((e) => e.isDirectory()); } catch { return null; } })();
  return { stack: `Go${ver ? ' ' + ver : ''}`, install: 'go mod download', run: exists(root, 'main.go') ? 'go run .' : cmdDir ? `go run ./cmd/${cmdDir.name}` : null, test: 'go test ./...', build: 'go build ./...' };
}

function rustEco(root) {
  const t = read(root, 'Cargo.toml'); if (t == null) return null;
  const edition = (t.match(/edition\s*=\s*["'](\d+)["']/) || [])[1];
  return { stack: `Rust${edition ? ' (edition ' + edition + ')' : ''}${/^\[workspace\]/m.test(t) ? ', workspace' : ''}`, install: null, run: 'cargo run', test: 'cargo test', build: 'cargo build' };
}

function phpEco(root) {
  const c = jsonOf(read(root, 'composer.json') || ''); if (!c) return null;
  const req = { ...(c.require || {}), ...(c['require-dev'] || {}) };
  const fw = [['laravel/framework', 'Laravel'], ['symfony/framework-bundle', 'Symfony'], ['slim/slim', 'Slim']].filter(([d]) => req[d]).map(([, n]) => n);
  const scripts = c.scripts || {};
  return {
    stack: `PHP${req.php ? ' ' + clip(String(req.php), 20) : ''} (composer)${fw.length ? ' — ' + fw.join(', ') : ''}`,
    install: 'composer install',
    run: fw.includes('Laravel') ? 'php artisan serve' : scripts.start ? 'composer start' : null,
    test: scripts.test ? 'composer test' : req['phpunit/phpunit'] ? 'vendor/bin/phpunit' : null,
    build: null,
  };
}

function rubyEco(root) {
  const g = read(root, 'Gemfile'); if (g == null) return null;
  const rails = /gem\s+['"]rails['"]/.test(g);
  const ver = (read(root, '.ruby-version') || '').trim() || undefined;
  return {
    stack: `Ruby${ver ? ' ' + ver : ''} (bundler)${rails ? ' — Rails' : ''}`,
    install: 'bundle install', run: rails ? 'bin/rails server' : null,
    test: exists(root, 'spec') ? 'bundle exec rspec' : rails ? 'bin/rails test' : null, build: null,
  };
}

function jvmEco(root) {
  if (exists(root, 'pom.xml')) return { stack: 'Java (Maven)', install: 'mvn install', run: null, test: 'mvn test', build: 'mvn package' };
  const gradle = firstExisting(root, ['build.gradle.kts', 'build.gradle']);
  if (gradle) return { stack: `${gradle.endsWith('.kts') ? 'Kotlin/Java' : 'Java'} (Gradle)`, install: null, run: null, test: './gradlew test', build: './gradlew build' };
  return null;
}

function dotnetEco(root) {
  try { if (fs.readdirSync(root).some((n) => /\.(sln|csproj)$/.test(n))) return { stack: '.NET', install: 'dotnet restore', run: 'dotnet run', test: 'dotnet test', build: 'dotnet build' }; } catch (_) {}
  return null;
}

function makeTargets(root) {
  const t = read(root, 'Makefile') || read(root, 'makefile'); if (t == null) return null;
  return new Set([...t.matchAll(/^([A-Za-z0-9_.-]+)\s*:(?!=)/gm)].map((m) => m[1]));
}

// ---- delivery signals ---------------------------------------------------------------------------------------------
const PLATFORM_FILES = [['vercel.json', 'Vercel'], ['.vercel', 'Vercel'], ['netlify.toml', 'Netlify'], ['fly.toml', 'Fly.io'], ['render.yaml', 'Render'], ['Procfile', 'Heroku-style Procfile'],
  ['wrangler.toml', 'Cloudflare'], ['wrangler.jsonc', 'Cloudflare'], ['serverless.yml', 'Serverless Framework'], ['app.json', null], ['railway.json', 'Railway'], ['Chart.yaml', 'Helm'], ['kustomization.yaml', 'Kubernetes (kustomize)'], ['k8s', 'Kubernetes manifests'], ['kubernetes', 'Kubernetes manifests']];
const DEPLOY_USES = /\b(vercel|netlify|flyctl|fly\.io|appleboy\/ssh|ssh-action|azure\/webapps|aws-actions|google-github-actions|digitalocean|wrangler|gh-pages|actions-gh-pages|kubectl|helm|rsync|docker\/build-push)\b/i;

function ciInfo(root) {
  const found = [];
  let deployJob = null;
  const wfDir = path.join(root, '.github', 'workflows');
  let files = [];
  try { files = fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).sort(); } catch (_) {}
  if (files.length) {
    found.push(`GitHub Actions (${files.slice(0, 4).join(', ')}${files.length > 4 ? ', …' : ''})`);
    for (const f of files) {
      const txt = read(root, `.github/workflows/${f}`, 60000) || '';
      if (/deploy|release|publish/i.test(f) || /^\s{2}[\w-]*deploy[\w-]*\s*:/im.test(txt) || DEPLOY_USES.test(txt)) { deployJob = deployJob || f; }
    }
  }
  for (const [f, label] of [['.gitlab-ci.yml', 'GitLab CI'], ['.circleci/config.yml', 'CircleCI'], ['Jenkinsfile', 'Jenkins'], ['azure-pipelines.yml', 'Azure Pipelines'], ['bitbucket-pipelines.yml', 'Bitbucket Pipelines']]) {
    if (exists(root, f)) {
      found.push(label);
      if (/deploy/i.test(read(root, f, 60000) || '')) deployJob = deployJob || f;
    }
  }
  return { found, deployJob, files };
}

function deployInfo(root, ci) {
  const parts = [];
  const compose = firstExisting(root, ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']);
  const docker = exists(root, 'Dockerfile');
  if (docker || compose) parts.push(docker && compose ? 'Docker (Dockerfile + compose)' : docker ? 'Docker (Dockerfile)' : 'Docker Compose');
  for (const label of unique(PLATFORM_FILES.filter(([f, l]) => l && exists(root, f)).map(([, l]) => l))) parts.push(label);
  try { if (fs.readdirSync(root).some((n) => n.endsWith('.tf'))) parts.push('Terraform'); } catch (_) {}
  if (ci.deployJob) parts.push(`CI deploy job (${ci.deployJob})`);
  return { parts, compose, docker };
}

// ---- detect -------------------------------------------------------------------------------------------------------
const FP_FILES = ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lockb', 'bun.lock', 'tsconfig.json', '.nvmrc', '.node-version', '.tool-versions', '.python-version', '.ruby-version',
  'pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py', 'uv.lock', 'poetry.lock', 'manage.py', 'go.mod', 'Cargo.toml', 'composer.json', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Makefile', 'makefile',
  'Dockerfile', 'compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml', 'vercel.json', 'netlify.toml', 'fly.toml', 'render.yaml', 'Procfile', 'wrangler.toml', 'serverless.yml',
  '.gitlab-ci.yml', '.circleci/config.yml', 'Jenkinsfile', 'azure-pipelines.yml', 'bitbucket-pipelines.yml'];

function fingerprintOf(root, w, ci) {
  const h = crypto.createHash('sha1');
  const envs = environments.read(root); // the environments of config.json change what the card says about delivery
  h.update(`env:${JSON.stringify(envs.envs)}|${JSON.stringify(envs.errors)}\n`);
  for (const f of FP_FILES) {
    const t = read(root, f, 65536);
    if (t != null) h.update(`${f}\n${t}\n`);
  }
  for (const f of ci.files) h.update(`wf:${f}\n${read(root, `.github/workflows/${f}`, 65536) || ''}\n`);
  h.update(`top:${w.top.join('|')}\nsrc:${w.sources > 0}`);
  return h.digest('hex').slice(0, 12);
}

function limitCard(facts) {
  let out = facts.map((f) => ({ ...f, text: clip(f.text, FACT_CHARS) }));
  const size = (a) => a.reduce((n, f) => n + Buffer.byteLength(f.text), 0);
  // Over the cap: drop from the end (modules first, then deploy/CI…), never the first line.
  while (out.length > 1 && size(out) > CARD_BYTES) out.pop();
  if (size(out) > CARD_BYTES) out = [{ ...out[0], text: clip(out[0].text, CARD_BYTES) }];
  return out;
}

// → { empty, facts: [{ key, text }], fingerprint, truncated }
function detect(root, limits = LIMITS) {
  const w = walk(root, limits);
  const ci = ciInfo(root);
  const ecos = [nodeEco(root), pythonEco(root), goEco(root), rustEco(root), phpEco(root), rubyEco(root), jvmEco(root), dotnetEco(root)].filter(Boolean);
  const deploy = deployInfo(root, ci);
  const fingerprint = fingerprintOf(root, w, ci);
  const hasCode = ecos.length > 0 || w.sources > 0;
  if (!hasCode && !deploy.parts.length) {
    return { empty: true, facts: [{ key: 'state', text: 'New project, no code yet — this card fills in as code appears (`spectoflow context --refresh`).' }], fingerprint, truncated: w.truncated };
  }
  const facts = [];
  if (ecos.length) facts.push({ key: 'stack', text: `Stack: ${ecos.map((e) => e.stack).join('; ')}` });
  else {
    const langs = [...w.langs].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l]) => l);
    facts.push({ key: 'stack', text: `Stack: ${langs.length ? langs.join(', ') : 'no source language recognised'} (no package manifest found)` });
  }
  const make = makeTargets(root);
  const cmds = (k, makeNames, dockerFallback) => {
    let list = unique(ecos.map((e) => e[k]));
    if (!list.length && make) { const t = makeNames.find((n) => make.has(n)); if (t) list = [`make ${t}`]; }
    if (!list.length && dockerFallback) list = [dockerFallback];
    return list;
  };
  const rows = [
    ['install', 'Install', cmds('install', ['install', 'setup', 'deps'])],
    ['run', 'Run', cmds('run', ['run', 'dev', 'serve', 'start', 'up'], deploy.compose ? 'docker compose up' : null)],
    ['test', 'Test', cmds('test', ['test', 'check'])],
    ['build', 'Build', cmds('build', ['build', 'all'], deploy.docker ? 'docker build .' : null)],
  ];
  for (const [key, label, list] of rows) if (list.length) facts.push({ key, text: `${label}: ${list.join('; ')}` });
  facts.push({ key: 'deploy', text: deploy.parts.length ? `Deployed with: ${deploy.parts.join(', ')}` : 'Deploy: nothing set up yet' });
  // How `spectoflow deliver` would reach each environment (config.json → environments, or a compose file at the root).
  const envInfo = environments.read(root);
  if (envInfo.order.length) {
    const one = (n) => { const e = envInfo.envs[n]; return e.type === 'ssh' ? `${n}: ssh ${e.user}@${e.host}:${e.path}${e.url ? ' → ' + e.url : ''}` : `${n}: compose ${e.file}${e.url ? ' → ' + e.url + (e.health && e.health !== '/' ? e.health : '') : ''}`; };
    facts.push({ key: 'deliver', text: `Deliver: \`spectoflow deliver${envInfo.order.length > 1 ? ' --env=<name>' : ''}\` — ${envInfo.order.map(one).join('; ')}` });
  }
  if (ci.found.length) facts.push({ key: 'ci', text: `CI: ${ci.found.join(', ')}` });
  // Modules: the folders that hold code (or are well-known), biggest first; workspace parents list their children.
  const mods = [...w.topDirs].filter(([n, b]) => !NOT_MODULES.has(n) && (b.src > 0 || HINTS[n])).sort((a, b) => b[1].src - a[1].src || a[0].localeCompare(b[0])).slice(0, MAX_MODULES);
  for (const [n, b] of mods) {
    const text = WORKSPACE_PARENTS.has(n) && b.sub.length
      ? `Module \`${n}/\` — workspace: ${b.sub.slice(0, 6).join(', ')}${b.sub.length > 6 ? ', …' : ''}`
      : `Module \`${n}/\` — ${HINTS[n] || `${b.src} source file${b.src === 1 ? '' : 's'}`}`;
    facts.push({ key: `mod-${n.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, text });
  }
  if (w.rootSources > 0 && !mods.length) facts.push({ key: 'mod-root', text: `Source files at the project root (${w.rootSources})` });
  return { empty: false, facts: limitCard(facts), fingerprint, truncated: w.truncated };
}

// ---- the memory file ----------------------------------------------------------------------------------------------
const markerFor = (fp) => `${MARKER_PREFIX} fp:${fp} v:1 -->`;
function savedFingerprint(file) {
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const m = txt.match(/<!--\s*spectoflow:card\s+fp:(\w+)/);
  return m ? m[1] : null;
}

// → { saved, stale, fingerprint (current), savedFingerprint }
function status(root, limits) {
  const d = detect(root, limits), saved = savedFingerprint(projectMemory.fileFor(root));
  return { saved: saved !== null, stale: saved !== null && saved !== d.fingerprint, fingerprint: d.fingerprint, savedFingerprint: saved };
}

function write(root, limits) {
  const file = projectMemory.fileFor(root);
  const d = detect(root, limits);
  const { changed } = projectMemory.syncGenerated({
    category: CATEGORY, by: 'code', markerPrefix: MARKER_PREFIX, marker: markerFor(d.fingerprint),
    items: d.facts.map((f) => ({ id: `pc-${f.key}`, text: f.text })),
  }, file);
  return { changed, facts: d.facts, fingerprint: d.fingerprint, empty: d.empty, file };
}

function ensure(root, limits) {
  const s = status(root, limits);
  if (s.saved && !s.stale) return { changed: false, fresh: true };
  return write(root, limits);
}

const cardBytes = (facts) => facts.reduce((n, f) => n + Buffer.byteLength(f.text), 0);

module.exports = { detect, status, write, ensure, savedFingerprint, cardBytes, CARD_BYTES, CATEGORY, MARKER_PREFIX };
