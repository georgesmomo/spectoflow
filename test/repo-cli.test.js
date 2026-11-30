'use strict';
// `spectoflow repo` and `spectoflow ci init` (D100a): the plan, the dry run, the refusal without a terminal (an agent's shell), the commit rule, no overwrite.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cli = require('../lib/repo-cli');
const { fakeForge, gitProject, remoteFor, git } = require('./helpers/fake-forge');

const forge = fakeForge();
async function run(argv, cwd, extra = {}) {
  const lines = [];
  const code = await cli.main(argv, { cwd, out: (l) => lines.push(String(l)), env: forge.env(), terminal: () => true, approve: async () => true, ...extra });
  return { code, text: lines.join('\n'), lines };
}

test('repo status says the branch, the remote, what is not pushed and what is not committed', async () => {
  const root = gitProject(); fs.writeFileSync(path.join(root, 'w.js'), '1');
  let r = await run(['repo'], root);
  assert.strictEqual(r.code, 0); assert.match(r.text, /Branch\s+main/); assert.match(r.text, /Remote\s+none/); assert.match(r.text, /Changes\s+1 not committed/);
  git(root, ['remote', 'add', 'origin', 'https://github.com/o/a.git']);
  r = await run(['repo', 'status', '--json'], root);
  assert.strictEqual(JSON.parse(r.text).origin.web, 'https://github.com/o/a');
});

test('repo create --dry-run shows the commands and runs nothing, even with no terminal', async () => {
  forge.reset();
  const root = gitProject();
  const r = await run(['repo', 'create', '--provider', 'github', '--dry-run'], root, { terminal: () => false });
  assert.strictEqual(r.code, 0); assert.match(r.text, /gh repo create my-app --private --source \. --remote origin --push/); assert.match(r.text, /nothing was done/);
  assert.ok(!forge.calls().some((c) => c.args[0] === 'repo'));
  const pub = await run(['repo', 'create', '--provider', 'gitlab', '--public', '--dry-run', '--name', 'octo/site'], root);
  assert.match(pub.text, /glab repo create octo\/site --public/); assert.match(pub.text, /git push --set-upstream origin HEAD/);
});

test('repo create without a terminal (an agent\'s shell) is refused: nothing is created', async () => {
  forge.reset();
  const root = gitProject();
  const r = await run(['repo', 'create', '--provider', 'github', '--yes'], root, { terminal: () => false });
  assert.strictEqual(r.code, 1); assert.match(r.text, /needs a person at a terminal/);
  assert.ok(!forge.calls().some((c) => c.args[0] === 'repo'));
  const j = await run(['repo', 'create', '--provider', 'github', '--json'], root, { terminal: () => false });
  assert.strictEqual(JSON.parse(j.lines.at(-1)).code, 'needs-terminal');
});

test('repo create asks for a final yes at a terminal; "no" does nothing', async () => {
  forge.reset();
  const root = gitProject();
  const r = await run(['repo', 'create', '--provider', 'github'], root, { approve: async () => false });
  assert.strictEqual(r.code, 1); assert.match(r.text, /Nothing was done/);
  assert.ok(!forge.calls().some((c) => c.args[0] === 'repo'));
});

test('repo create: uncommitted work stops it and says how to go on; --commit commits, creates and pushes', async () => {
  forge.reset();
  const root = gitProject(); fs.writeFileSync(path.join(root, 'work.js'), '1');
  let r = await run(['repo', 'create', '--provider', 'github', '--yes'], root);
  assert.strictEqual(r.code, 1); assert.match(r.text, /not committed/); assert.match(r.text, /work\.js/); assert.match(r.text, /--commit/);
  const bare = remoteFor(root, 'https://github.com/octocat/my-app.git');
  r = await run(['repo', 'create', '--provider', 'github', '--commit', '--message', 'feat: work', '--yes'], root);
  assert.strictEqual(r.code, 0, r.text); assert.match(r.text, /Created https:\/\/github\.com\/octocat\/my-app/);
  assert.strictEqual(git(bare, ['log', '-1', '--format=%s', 'main']).trim(), 'feat: work');
});

test('repo create without --provider uses the only one signed in; says so when it is none or both', async () => {
  const root = gitProject();
  let r = await run(['repo', 'create', '--dry-run'], root, { probe: async (p) => ({ installed: true, connected: p === 'gitlab' }) });
  assert.match(r.text, /on GitLab/);
  r = await run(['repo', 'create', '--dry-run'], root, { probe: async () => ({ installed: true, connected: false }) });
  assert.strictEqual(r.code, 1); assert.match(r.text, /not signed in/);
  r = await run(['repo', 'create', '--dry-run'], root, { probe: async () => ({ installed: true, connected: true }) });
  assert.strictEqual(r.code, 1); assert.match(r.text, /--provider/);
});

test('ci init: writes the file, refuses to overwrite, --new, --dry-run, --json', async () => {
  const root = gitProject({ files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) } });
  let r = await run(['ci', 'init', '--dry-run'], root);
  assert.strictEqual(r.code, 0); assert.match(r.text, /dry run, nothing written/); assert.match(r.text, /actions\/checkout@v4/);
  assert.ok(!fs.existsSync(path.join(root, '.github')));
  r = await run(['ci', 'init'], root);
  assert.strictEqual(r.code, 0); assert.match(r.text, /Wrote \.github\/workflows\/ci\.yml/);
  const before = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  r = await run(['ci', 'init'], root);
  assert.strictEqual(r.code, 1); assert.match(r.text, /already exists/); assert.match(r.text, /--new/);
  assert.strictEqual(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'), before);
  r = await run(['ci', 'init', '--new', '--json'], root);
  assert.strictEqual(JSON.parse(r.text).file, '.github/workflows/ci.yml.new');
  // the provider follows the remote
  git(root, ['remote', 'add', 'origin', 'git@gitlab.com:g/a.git']);
  r = await run(['ci', 'init', '--json'], root);
  assert.strictEqual(JSON.parse(r.text).file, '.gitlab-ci.yml');
  assert.strictEqual((await run(['ci', 'init', '--provider', 'nope'], root)).code, 1);
  assert.strictEqual((await run(['ci', 'init'], gitProject({ files: { 'a.txt': 'x' } }))).code, 1);
  assert.strictEqual((await run(['ci'], root)).code, 1);
});

test('the real binary: --help for both, and the commands are in the main help', () => {
  const BIN = path.join(__dirname, '..', 'bin', 'spectoflow.js');
  for (const c of ['repo', 'ci']) { const r = spawnSync('node', [BIN, c, '--help'], { encoding: 'utf8' }); assert.strictEqual(r.status, 0); assert.match(r.stdout, new RegExp(`spectoflow ${c}`)); }
  const h = spawnSync('node', [BIN, 'help'], { encoding: 'utf8' }).stdout;
  assert.match(h, /repo/); assert.match(h, /ci init/);
});

test('an agent may not run the new commands: neither is on the agent\'s allow-list, and git push stays denied', () => {
  const perm = require('../lib/permissions');
  for (const c of perm.SPECTOFLOW_AGENT_COMMANDS) assert.ok(!/^spectoflow (repo|ci)\b/.test(c), c);
  assert.ok(perm.DENY_COMMANDS.includes('git push'));
  const all = [...perm.BUILD_COMMANDS, ...perm.DELIVER_COMMANDS];
  assert.ok(!all.some((c) => /^spectoflow (repo|ci|secret)/.test(c)) && !all.some((c) => /^git push/.test(c)));
});
