'use strict';
/*
 * The catalog of commands spectoflow itself knows how to run for a person (D98c) — the "Run" button of the dashboard. Never free text:
 * an entry is an id, a title and a function that turns VALIDATED parameters into an argv. A parameter is a string that matches a fixed
 * regular expression (letters, digits, `_` and `-`: no space, quote, `;`, `&`, `$`, backtick…), unknown parameters are refused, and the
 * argv is handed to the program as an array — there is no shell between spectoflow and the program, so nothing the person (or an agent
 * that suggested the entry) types is ever parsed as shell syntax. The one exception is Windows, where npm's shims are `.cmd` files that
 * only start through `cmd.exe`: there the words are the catalog's own plus parameters that already passed their regular expression.
 *
 * Each entry:  { title, params: { name: RegExp }, risk: 'low' | 'medium', tty, root, timeoutMs, build(params, env) }
 *   tty   the command asks the person something (a login): it runs in a terminal window, never in the dashboard's pipe;
 *   root  (bool or a function of the built command) needs administrator rights — the card offers "Run as administrator";
 *   build → { argv, shown?, root?, cwd? } or { error: { code, message, page? } }; `shown` is what the person reads when it differs from the
 *           argv that really runs (our own `spectoflow` is run through this process's node, shown as `spectoflow …`).
 *
 * `env` = { platform, has(bin), home }: what this machine has — injected by tests, real at run time (lib/which.js).
 */
const os = require('os');
const path = require('path');

const SPECTOFLOW_BIN = path.join(__dirname, '..', 'bin', 'spectoflow.js');

// The command-line tools the Connections tab knows. `npm`: the package that installs it with npm (the others have OS packages and an install page).
const TOOLS = {
  gh: { name: 'GitHub CLI', npm: null, page: 'https://cli.github.com/', pkg: { brew: 'gh', winget: 'GitHub.cli', apt: 'gh', dnf: 'gh', pacman: 'github-cli' } },
  glab: { name: 'GitLab CLI', npm: null, page: 'https://gitlab.com/gitlab-org/cli#installation', pkg: { brew: 'glab', winget: 'GLab.GLab', apt: 'glab', dnf: 'glab', pacman: 'glab' } },
  vercel: { name: 'Vercel CLI', npm: 'vercel', page: 'https://vercel.com/docs/cli' },
  netlify: { name: 'Netlify CLI', npm: 'netlify-cli', page: 'https://docs.netlify.com/cli/get-started/' },
  wrangler: { name: 'Wrangler (Cloudflare)', npm: 'wrangler', page: 'https://developers.cloudflare.com/workers/wrangler/install-and-update/' },
};
// The services a person connects to, and the CLI that holds each login.
const SERVICES = {
  github: { name: 'GitHub', tool: 'gh' },
  gitlab: { name: 'GitLab', tool: 'glab' },
  vercel: { name: 'Vercel', tool: 'vercel' },
  netlify: { name: 'Netlify', tool: 'netlify' },
  cloudflare: { name: 'Cloudflare', tool: 'wrangler' },
};
const LOGIN = { gh: ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'], glab: ['auth', 'login'], vercel: ['login'], netlify: ['login'], wrangler: ['login'] };
const LOGOUT = { gh: ['auth', 'logout', '--hostname', 'github.com'], glab: ['auth', 'logout'], vercel: ['logout'], netlify: ['logout'], wrangler: ['logout'] };

class CatalogError extends Error { constructor(message, code, status = 400) { super(message); this.code = code; this.status = status; } }

const P = {
  tool: /^(gh|glab|vercel|netlify|wrangler)$/,
  service: /^(github|gitlab|vercel|netlify|cloudflare)$/,
  env: /^[a-z][a-z0-9_-]{0,31}$/,
};
const MIN = 60 * 1000;

const spectoflow = (args) => ({ argv: [process.execPath, SPECTOFLOW_BIN, ...args], shown: ['spectoflow', ...args] });
const unavailable = (code, message, page) => ({ error: { code, message, ...(page ? { page } : {}) } });

// The OS package manager this machine has, for the tools that have no npm package (gh, glab). Conservative: Homebrew or winget (no
// administrator rights), else the distribution's own manager — which needs them, said by `root`.
function installerFor(tool, env) {
  const t = TOOLS[tool];
  const pm = (name, argv, root) => ({ argv: argv, shown: argv, root, via: name });
  if (env.platform === 'win32') return env.has('winget') ? pm('winget', ['winget', 'install', '--id', t.pkg.winget, '-e', '--accept-package-agreements', '--accept-source-agreements'], false) : null;
  if (env.has('brew')) return pm('brew', ['brew', 'install', t.pkg.brew], false);
  if (env.platform === 'linux') {
    if (env.has('apt-get')) return pm('apt', ['apt-get', 'install', '-y', t.pkg.apt], true);
    if (env.has('dnf')) return pm('dnf', ['dnf', 'install', '-y', t.pkg.dnf], true);
    if (env.has('pacman')) return pm('pacman', ['pacman', '-S', '--noconfirm', t.pkg.pacman], true);
  }
  return null;
}

const ENTRIES = {
  // A harmless entry: proves the Run button works, and says which spectoflow this dashboard is.
  'spectoflow-version': {
    title: 'Show the spectoflow version', params: {}, risk: 'low', tty: false, root: false, timeoutMs: MIN / 2,
    build: () => spectoflow(['--version']),
  },
  'install-cli': {
    title: 'Install a command-line tool', params: { tool: P.tool }, risk: 'medium', tty: false, root: (b) => !!b.root, timeoutMs: 10 * MIN,
    build({ tool }, env) {
      const t = TOOLS[tool];
      if (t.npm) return { argv: ['npm', 'install', '-g', t.npm], shown: ['npm', 'install', '-g', t.npm], root: false };
      const i = installerFor(tool, env);
      if (!i) return unavailable('no-installer', `No installer was found on this computer for ${t.name}: follow its install page.`, t.page);
      return i;
    },
  },
  // The same install, into the user's own folder, for when the global one is refused (EACCES on /usr/lib/node_modules).
  'install-cli-user': {
    title: 'Install a command-line tool for your user only', params: { tool: P.tool }, risk: 'medium', tty: false, root: false, timeoutMs: 10 * MIN,
    build({ tool }, env) {
      const t = TOOLS[tool];
      if (!t.npm) return unavailable('no-installer', `${t.name} is not an npm package: follow its install page.`, t.page);
      if (env.platform === 'win32') return unavailable('not-needed', 'On Windows npm installs into your own folder already.');
      const prefix = path.join(env.home || os.homedir(), '.local');
      const argv = ['npm', 'install', '-g', '--prefix', prefix, t.npm];
      return { argv, shown: argv, root: false };
    },
  },
  // The CLI's own login: it opens the browser and keeps the token itself (spectoflow never sees it). It asks questions, so: a terminal window.
  'connect': {
    title: 'Connect an account', params: { service: P.service }, risk: 'medium', tty: true, root: false, timeoutMs: 10 * MIN,
    build({ service }) { const tool = SERVICES[service].tool; return { argv: [tool, ...LOGIN[tool]], shown: [tool, ...LOGIN[tool]], root: false }; },
  },
  'disconnect': {
    title: 'Disconnect an account', params: { service: P.service }, risk: 'medium', tty: true, root: false, timeoutMs: 5 * MIN,
    build({ service }) { const tool = SERVICES[service].tool; return { argv: [tool, ...LOGOUT[tool]], shown: [tool, ...LOGOUT[tool]], root: false }; },
  },
  'spectoflow-update': {
    title: 'Update spectoflow in this project', params: {}, risk: 'medium', tty: false, root: false, timeoutMs: 5 * MIN,
    build: () => spectoflow(['update']),
  },
  // Delivery through the CLI (the Info tab's Deliver button is the usual way; this is what an agent suggests, with the output shown).
  'deliver': {
    title: 'Deliver an environment', params: { env: P.env }, risk: 'medium', tty: false, root: false, timeoutMs: 20 * MIN,
    build: ({ env }) => spectoflow(['deliver', '--env', env]),
  },
  // Pushes the current branch to `origin` (D100a). Never forced (no --force anywhere in this catalog: a rejected push stays rejected and says why).
  // Only a person's click runs it — an agent's own `git push` stays denied (lib/permissions.js DENY_COMMANDS); the catalog offers the button.
  'git-push': {
    title: 'Push the current branch', params: {}, risk: 'medium', tty: false, root: false, timeoutMs: 5 * MIN,
    build: () => ({ argv: ['git', 'push', '--set-upstream', 'origin', 'HEAD'], shown: ['git', 'push', '--set-upstream', 'origin', 'HEAD'], root: false }),
  },
  'docker-start': {
    title: 'Start Docker', params: {}, risk: 'medium', tty: false, root: (b) => !!b.root, timeoutMs: 2 * MIN,
    build(_p, env) {
      if (env.platform === 'darwin') return { argv: ['open', '-a', 'Docker'], shown: ['open', '-a', 'Docker'], root: false };
      if (env.platform === 'linux') {
        if (!env.has('systemctl')) return unavailable('no-start-command', 'Start the Docker service the way your system does.');
        if (env.dockerDesktop) return { argv: ['systemctl', '--user', 'start', 'docker-desktop'], shown: ['systemctl', '--user', 'start', 'docker-desktop'], root: false };
        return { argv: ['systemctl', 'start', 'docker'], shown: ['systemctl', 'start', 'docker'], root: true };
      }
      return unavailable('no-start-command', 'Open Docker Desktop from the Start menu.');
    },
  },
};

const ids = () => Object.keys(ENTRIES);
const get = (id) => (Object.prototype.hasOwnProperty.call(ENTRIES, id) ? ENTRIES[id] : null);

// → a clean params object. Throws CatalogError: unknown entry, an unknown / missing / non-string parameter, one that does not match.
function validate(id, params) {
  const e = typeof id === 'string' ? get(id) : null;
  if (!e) throw new CatalogError('Unknown command.', 'unknown-command');
  const given = params == null ? {} : params;
  if (typeof given !== 'object' || Array.isArray(given)) throw new CatalogError('The parameters must be an object.', 'bad-params');
  for (const k of Object.keys(given)) if (!Object.prototype.hasOwnProperty.call(e.params, k)) throw new CatalogError(`Unknown parameter: ${String(k).slice(0, 30)}.`, 'bad-params');
  const out = {};
  for (const [k, re] of Object.entries(e.params)) {
    const v = given[k];
    if (typeof v !== 'string' || !re.test(v)) throw new CatalogError(`Bad value for ${k}.`, 'bad-params');
    out[k] = v;
  }
  return out;
}

// Quotes only for the eye: the person reads the exact words; nothing ever re-parses this string.
const quoteWord = (w) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `"${String(w).replace(/(["\\$`])/g, '\\$1')}"`);
const display = (shown) => shown.map(quoteWord).join(' ');

const validArgv = (a) => Array.isArray(a) && a.length > 0 && a.every((w) => typeof w === 'string' && w.length > 0 && w.length < 600 && !/[\0\r\n]/.test(w));

// → { id, title, params, argv, shown, display, root, tty, risk, timeoutMs } or { id, title, available:false, code, message, page? }.
// Throws CatalogError for a bad id / parameters.
function build(id, params, env) {
  const e = get(id);
  const clean = validate(id, params);
  const e2 = env || { platform: process.platform, has: () => false, home: os.homedir() };
  const b = e.build(clean, e2);
  if (b.error) return { id, title: e.title, params: clean, available: false, ...b.error };
  if (!validArgv(b.argv)) throw new CatalogError('The catalog produced an invalid command.', 'bad-argv', 500);
  const shown = validArgv(b.shown) ? b.shown : b.argv;
  const root = typeof e.root === 'function' ? !!e.root(b) : !!e.root;
  return { id, title: e.title, params: clean, available: true, argv: b.argv, shown, display: display(shown), root, tty: !!e.tty, risk: e.risk, timeoutMs: e.timeoutMs };
}

module.exports = { ENTRIES, TOOLS, SERVICES, CatalogError, ids, get, validate, build, display, validArgv, SPECTOFLOW_BIN };
