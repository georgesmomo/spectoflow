'use strict';
// The command catalog (D98c): only ids and validated parameters, an argv, no shell.
const { test } = require('node:test');
const assert = require('node:assert');
const catalog = require('../lib/command-catalog');

const linux = (...have) => ({ platform: 'linux', home: '/home/u', has: (b) => have.includes(b) });
const FULL = linux('brew', 'apt-get', 'systemctl');

// One valid value per parameter of each entry, for the "every entry builds a sane argv" sweep.
const VALUE = { tool: ['gh', 'glab', 'vercel', 'netlify', 'wrangler'], service: ['github', 'gitlab', 'vercel', 'netlify', 'cloudflare'], env: ['local', 'prod', 'my-env_2'] };
function combos(id) {
  const names = Object.keys(catalog.get(id).params);
  let out = [{}];
  for (const n of names) out = out.flatMap((o) => VALUE[n].map((v) => ({ ...o, [n]: v })));
  return out;
}

test('every entry builds a well-formed argv, on every platform, for every valid parameter', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    for (const env of [{ platform, home: '/h', has: () => true }, { platform, home: '/h', has: () => false }]) {
      for (const id of catalog.ids()) for (const params of combos(id)) {
        const b = catalog.build(id, params, env);
        if (!b.available) { assert.ok(b.code && b.message, `${id}: an unavailable entry says why`); continue; }
        assert.ok(catalog.validArgv(b.argv), `${id} ${JSON.stringify(params)}`);
        for (const w of b.argv) assert.ok(!/[\0\r\n]/.test(w));
        assert.strictEqual(typeof b.display, 'string');
        assert.strictEqual(typeof b.root, 'boolean');
        assert.strictEqual(typeof b.tty, 'boolean');
        // the program is a bare name or an absolute path — never something built from a parameter
        assert.ok(/^[a-z][a-z0-9-]*$/i.test(b.argv[0]) || require('node:path').isAbsolute(b.argv[0]), `${id}: argv[0] ${b.argv[0]}`);
      }
    }
  }
});

test('parameters: a fixed regex each; anything with shell syntax, a space, a quote or a path is refused', () => {
  const evil = ['gh; rm -rf ~', 'gh && id', '$(id)', '`id`', 'gh\nid', 'gh id', '', 'GH', '../gh', '-g', 'gh|cat', 'gh>x', "gh'", 'gh"', 'gh%', 'gh^', ' gh', null, 7, {}, ['gh']];
  for (const v of evil) {
    assert.throws(() => catalog.validate('install-cli', { tool: v }), (e) => e instanceof catalog.CatalogError && e.code === 'bad-params', JSON.stringify(v));
    assert.throws(() => catalog.validate('connect', { service: v }), (e) => e.code === 'bad-params', JSON.stringify(v));
    assert.throws(() => catalog.validate('deliver', { env: v }), (e) => e.code === 'bad-params', JSON.stringify(v));
  }
  assert.throws(() => catalog.validate('install-cli', { tool: 'gh', extra: 'x' }), /Unknown parameter/);
  assert.throws(() => catalog.validate('install-cli', {}), (e) => e.code === 'bad-params');
  assert.throws(() => catalog.validate('install-cli', []), (e) => e.code === 'bad-params');
  assert.throws(() => catalog.validate('spectoflow-version', { x: 1 }), /Unknown parameter/);
  assert.deepStrictEqual(catalog.validate('spectoflow-version'), {});
  assert.deepStrictEqual(catalog.validate('deliver', { env: 'prod' }), { env: 'prod' });
  // The tool / service lists are closed: a well-formed word that is not in them is refused too.
  assert.throws(() => catalog.validate('install-cli', { tool: 'curl' }));
  assert.throws(() => catalog.validate('connect', { service: 'aws' }));
});

test('an unknown id is refused, and so is a prototype key', () => {
  for (const id of ['rm', '', 'constructor', '__proto__', 'toString', 7, null, undefined, 'install-cli ']) {
    assert.throws(() => catalog.validate(id, {}), (e) => e instanceof catalog.CatalogError && e.code === 'unknown-command', String(id));
  }
});

test('the catalog is the whole vocabulary: entries are plain, flagged and bounded', () => {
  assert.deepStrictEqual(catalog.ids().sort(), ['connect', 'deliver', 'disconnect', 'docker-start', 'git-push', 'install-cli', 'install-cli-user', 'spectoflow-update', 'spectoflow-version']);
  for (const id of catalog.ids()) {
    const e = catalog.get(id);
    assert.ok(['low', 'medium'].includes(e.risk), id);
    assert.ok(e.timeoutMs > 0 && e.timeoutMs <= 30 * 60 * 1000, id);
    for (const re of Object.values(e.params)) assert.ok(re instanceof RegExp && re.source.startsWith('^') && re.source.endsWith('$'), `${id}: anchored`);
  }
});

test('connect / disconnect are the CLI\'s own login, in a terminal window (tty), never a token on our side', () => {
  const want = { github: 'gh auth login --hostname github.com --git-protocol https --web', gitlab: 'glab auth login', vercel: 'vercel login', netlify: 'netlify login', cloudflare: 'wrangler login' };
  for (const [service, line] of Object.entries(want)) {
    const b = catalog.build('connect', { service }, FULL);
    assert.strictEqual(b.display, line);
    assert.strictEqual(b.tty, true);
    assert.strictEqual(b.root, false);
  }
  assert.strictEqual(catalog.build('disconnect', { service: 'vercel' }, FULL).display, 'vercel logout');
  assert.strictEqual(catalog.build('disconnect', { service: 'github' }, FULL).tty, true);
});

test('install-cli: npm for the npm tools, the OS package manager for gh / glab, conservative about administrator rights', () => {
  assert.strictEqual(catalog.build('install-cli', { tool: 'vercel' }, FULL).display, 'npm install -g vercel');
  assert.strictEqual(catalog.build('install-cli', { tool: 'netlify' }, FULL).display, 'npm install -g netlify-cli');
  assert.strictEqual(catalog.build('install-cli', { tool: 'wrangler' }, FULL).display, 'npm install -g wrangler');
  assert.strictEqual(catalog.build('install-cli', { tool: 'wrangler' }, FULL).root, false);
  // Homebrew first, and it needs no rights
  const brew = catalog.build('install-cli', { tool: 'gh' }, linux('brew', 'apt-get'));
  assert.strictEqual(brew.display, 'brew install gh'); assert.strictEqual(brew.root, false);
  // a distribution's manager needs administrator rights, said by `root`
  const apt = catalog.build('install-cli', { tool: 'glab' }, linux('apt-get'));
  assert.strictEqual(apt.display, 'apt-get install -y glab'); assert.strictEqual(apt.root, true);
  assert.strictEqual(catalog.build('install-cli', { tool: 'gh' }, linux('dnf')).display, 'dnf install -y gh');
  assert.strictEqual(catalog.build('install-cli', { tool: 'gh' }, linux('pacman')).display, 'pacman -S --noconfirm github-cli');
  // winget needs no rights from us (it asks Windows itself)
  const win = catalog.build('install-cli', { tool: 'gh' }, { platform: 'win32', home: 'C:/u', has: (b) => b === 'winget' });
  assert.match(win.display, /^winget install --id GitHub\.cli -e /); assert.strictEqual(win.root, false);
  // nothing recognised: no guess — the install page
  const none = catalog.build('install-cli', { tool: 'gh' }, linux());
  assert.strictEqual(none.available, false); assert.strictEqual(none.code, 'no-installer'); assert.match(none.page, /^https:\/\/cli\.github\.com/);
});

test('install-cli-user: a user-prefix npm install for the npm tools, only where it makes sense', () => {
  const b = catalog.build('install-cli-user', { tool: 'vercel' }, linux());
  assert.deepStrictEqual(b.argv, ['npm', 'install', '-g', '--prefix', '/home/u/.local', 'vercel']);
  assert.strictEqual(b.root, false);
  assert.strictEqual(catalog.build('install-cli-user', { tool: 'gh' }, linux()).available, false);
  assert.strictEqual(catalog.build('install-cli-user', { tool: 'vercel' }, { platform: 'win32', home: 'C:/u', has: () => true }).available, false);
});

test('docker-start: systemctl (administrator rights) on Linux, open -a on macOS, a hint on Windows', () => {
  const l = catalog.build('docker-start', {}, FULL);
  assert.strictEqual(l.display, 'systemctl start docker'); assert.strictEqual(l.root, true);
  assert.strictEqual(catalog.build('docker-start', {}, linux()).available, false);
  const d = catalog.build('docker-start', {}, { ...FULL, dockerDesktop: true });
  assert.strictEqual(d.display, 'systemctl --user start docker-desktop', 'Docker Desktop on Linux is a user service'); assert.strictEqual(d.root, false);
  const m = catalog.build('docker-start', {}, { platform: 'darwin', home: '/Users/u', has: () => true });
  assert.strictEqual(m.display, 'open -a Docker'); assert.strictEqual(m.root, false);
  assert.strictEqual(catalog.build('docker-start', {}, { platform: 'win32', home: 'C:/u', has: () => true }).available, false);
});

test('our own spectoflow runs through this node, and is shown as `spectoflow …`', () => {
  const b = catalog.build('spectoflow-version', {}, FULL);
  assert.strictEqual(b.argv[0], process.execPath);
  assert.strictEqual(b.argv[1], catalog.SPECTOFLOW_BIN);
  assert.deepStrictEqual(b.shown, ['spectoflow', '--version']);
  assert.strictEqual(catalog.build('deliver', { env: 'prod' }, FULL).display, 'spectoflow deliver --env prod');
  assert.strictEqual(catalog.build('spectoflow-update', {}, FULL).display, 'spectoflow update');
});

test('display quotes for the eye only', () => {
  assert.strictEqual(catalog.display(['a', 'b c', '$x']), 'a "b c" "\\$x"');
});

test('git-push (D100a): the current branch to origin, set as upstream, never forced, no parameter, no administrator rights, no terminal', () => {
  for (const env of [FULL, linux(), { platform: 'win32', home: 'C:/u', has: () => false }, { platform: 'darwin', home: '/Users/u', has: () => false }]) {
    const b = catalog.build('git-push', {}, env);
    assert.deepStrictEqual(b.argv, ['git', 'push', '--set-upstream', 'origin', 'HEAD']);
    assert.strictEqual(b.display, 'git push --set-upstream origin HEAD');
    assert.deepStrictEqual({ root: b.root, tty: b.tty, available: b.available }, { root: false, tty: false, available: true });
    assert.ok(!b.argv.some((w) => /force|^-f$|delete|mirror|^\+/.test(w)), 'never a force or a delete');
  }
  assert.throws(() => catalog.validate('git-push', { branch: 'main' }), (e) => e.code === 'bad-params', 'no free parameter: the branch is whatever HEAD is');
});
