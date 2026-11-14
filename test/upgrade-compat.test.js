'use strict';
// The 1.0 compatibility promise (docs/compatibility.md), tested with what older releases really wrote: test/fixtures/legacy/<release>/ is
// the trimmed output of the REAL `spectoflow init` of that release (recorded by scripts/record-legacy-fixtures.js). Each one is given a
// user's own work and edits, then upgraded by the real `spectoflow update`: it must end in a working current state — the dashboard reads
// it, `spectoflow next` runs its (old, unannotated) workflow — and lose nothing the user owns.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME for what runs in this process
const { tmpDir } = require('./helpers/tmp');
const manifest = require('../lib/manifest');

const KIT = path.resolve(__dirname, '..');
const BIN = path.join(KIT, 'bin', 'spectoflow.js');
const TPL = path.join(KIT, 'templates');
const FIX = path.join(__dirname, 'fixtures', 'legacy');
const VERSION = require('../package.json').version;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const abs = (d, rel) => path.join(d, ...rel.split('/'));
const read = (d, rel) => fs.readFileSync(abs(d, rel), 'utf8');
const has = (d, rel) => fs.existsSync(abs(d, rel));
const put = (d, rel, text) => { fs.mkdirSync(path.dirname(abs(d, rel)), { recursive: true }); fs.writeFileSync(abs(d, rel), text); };

// What the user did in this project, on top of what init wrote: their own plan and spec, their own agent and skill, an edit of a kit file,
// settings, a line in the root entry file. `own` keeps the bytes to compare after the upgrade.
function install(gen) {
  const d = tmpDir('stf-compat-');
  const home = tmpDir('stf-compat-home-');
  fs.cpSync(path.join(FIX, gen), d, { recursive: true });
  const own = {};
  const mine = (rel, text) => { put(d, rel, text); own[rel] = text; };
  mine('plans/plan.md', '# Plan\n\n## Phase 1\n- [x] T-001 Set up the project\n- [ ] T-002 Add login ~standard\n  - note: waiting for the design\n');
  mine('specs/login.md', '# Login\n\nEmail + password, then a session.\n\n## Decisions\n- D-001 Sessions in a cookie — source: user\n');
  mine('.spectoflow/runtime.json', JSON.stringify({ messages: [{ role: 'user', text: 'hello', at: '2025-01-01T00:00:00Z' }] }));
  // an agent and a skill of their own, one naming the old brain by path (what the pre-0.28 generate-agent wrote)
  mine('.spectoflow/agents/my-agent.md', '---\nname: my-agent\ncapability: custom\n---\nRead .spectoflow/AGENTS.md first.\n');
  mine('.spectoflow/skills/my-skill/SKILL.md', '---\nname: my-skill\n---\nMy own procedure.\n');
  // a kit file they edited
  const edited = read(d, '.spectoflow/skills/write-spec/SKILL.md') + '\n<!-- my team\'s rule: always list the non-goals -->\n';
  put(d, '.spectoflow/skills/write-spec/SKILL.md', edited); own['.spectoflow/skills/write-spec/SKILL.md'] = edited;
  // settings of their own
  const cfgPath = abs(d, '.spectoflow/config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.language = 'fr'; cfg.mode = 'autopilot'; cfg.runners = { ...cfg.runners, mycli: 'mycli -p' }; cfg.plansDir = null;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  const root = fs.readFileSync(abs(d, 'CLAUDE.md'), 'utf8') + '\n# My own notes\nUse tabs, never spaces.\n';
  put(d, 'CLAUDE.md', root);
  put(d, 'src/app.js', 'module.exports = 1;\n');
  own['src/app.js'] = 'module.exports = 1;\n';
  own['.spectoflow/workflow.md'] = read(d, '.spectoflow/workflow.md');   // user-owned: never rewritten
  return { d, home, own, cfgBefore: cfg };
}
const spf = (cwd, home, args) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, SPECTOFLOW_HOME: home } });
const ctx = () => ({ emit() {}, remote: false });

// What must be true after `spectoflow update`, whatever the starting point.
function assertUpgraded(gen, p, r) {
  const { d, own } = p;
  assert.strictEqual(r.status, 0, `${gen}: update exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  assert.ok(r.stdout.includes(VERSION), `${gen}: the report names the new version`);
  const m = manifest.readManifest(abs(d, '.spectoflow'));
  assert.strictEqual(m.version, VERSION, `${gen}: the manifest records the release`);
  // nothing the user owns was lost
  for (const [rel, text] of Object.entries(own)) {
    let want = text;
    if (rel === '.spectoflow/agents/my-agent.md') want = text.replace('.spectoflow/AGENTS.md', '.spectoflow/SPECTOFLOW.md'); // only the path of the brain follows the rename
    assert.strictEqual(read(d, rel), want, `${gen}: ${rel} is as the user left it`);
  }
  assert.ok(read(d, 'CLAUDE.md').includes('Use tabs, never spaces.'), `${gen}: their own lines in CLAUDE.md are kept`);
  assert.ok(read(d, 'CLAUDE.md').includes('.spectoflow/SPECTOFLOW.md') && !read(d, 'CLAUDE.md').includes('.spectoflow/AGENTS.md'), `${gen}: the entry file points at the brain by its current name`);
  const cfg = JSON.parse(read(d, '.spectoflow/config.json'));
  assert.strictEqual(cfg.language, 'fr', `${gen}: settings kept`);
  assert.strictEqual(cfg.mode, 'autopilot');
  assert.strictEqual(cfg.runners.mycli, 'mycli -p', `${gen}: their own runner is still there`);
  // the commands an older release wrote as its default agent runner are still the default (never a 'needs your OK' on upgrade); theirs asks once
  assert.deepStrictEqual(require('../lib/runner-trust').untrusted(d, cfg).map((x) => x.agent), ['mycli'], `${gen}: only their own command needs allowing`);
  // the edited kit file stays theirs; the new version is offered next to it
  assert.ok(has(d, '.spectoflow/skills/write-spec/SKILL.md.new'), `${gen}: the new write-spec comes as .new`);
  assert.strictEqual(read(d, '.spectoflow/skills/write-spec/SKILL.md.new'), fs.readFileSync(path.join(TPL, 'skills', 'write-spec', 'SKILL.md'), 'utf8'));
  // untouched kit files are brought to this release
  for (const rel of ['capabilities.md', 'policy.md', 'agents/tech-lead.md']) {
    assert.strictEqual(read(d, `.spectoflow/${rel}`), fs.readFileSync(path.join(TPL, rel), 'utf8'), `${gen}: ${rel} is the current one`);
  }
  // the brain has its current name, nothing of the old one is left
  assert.ok(has(d, '.spectoflow/SPECTOFLOW.md') && !has(d, '.spectoflow/AGENTS.md'), `${gen}: the brain is SPECTOFLOW.md`);
  // the five commands are in place
  for (const c of ['sf', 'sf-spec', 'sf-plan', 'sf-build', 'sf-check']) assert.ok(has(d, `.claude/commands/${c}.md`), `${gen}: /${c}`);
  // a project that had the old /spectoflow command keeps it, now pointing at /sf
  if (has(d, '.claude/commands/spectoflow.md')) assert.match(read(d, '.claude/commands/spectoflow.md'), /\/sf|sf\.md|SPECTOFLOW\.md/, `${gen}: the old /spectoflow command still works`);
  // volatile state is ignored by git, as for a fresh project (a missing runs/ line once made every run show up in `git status`)
  const gi = read(d, '.gitignore');
  assert.ok(gi.includes('.spectoflow/runtime.json') && gi.includes('.spectoflow/runs/'), `${gen}: .gitignore lists the volatile state (${JSON.stringify(gi)})`);
}

// …and that it WORKS: the dashboard reads the project, the policy file parses, and an agent can run the flow on the old workflow.md.
async function assertWorks(gen, p) {
  const { d } = p;
  const { ops } = require('../lib/dashboard/ops');
  const proj = await ops['project.read'](d, {}, ctx());
  assert.strictEqual(proj.version, VERSION, `${gen}: project.read`);
  assert.deepStrictEqual(proj.flow.errors, [], `${gen}: workflow.md parses with no problems`);
  assert.ok(proj.workflow.length >= 5, `${gen}: the workflow's steps are read`);
  const policy = require('../lib/policy');
  assert.strictEqual(policy.problemsText(policy.load(d)), null, `${gen}: policy.md is readable`);
  const cli = require('../lib/flow/cli');
  const run = async (args) => { const lines = []; const code = await cli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };
  const j = async (args) => { const r = await run([...args, '--json']); return { code: r.code, j: JSON.parse(r.out) }; };
  const first = await j(['next', '--request', 'add a login', '--facts', 'size=standard,type=feature']);
  assert.strictEqual(first.code, 0, `${gen}: next starts a run`);
  assert.strictEqual(first.j.ready.length, 1, `${gen}: one step to do now`);
  const step = first.j.ready[0];
  const done = await run(['done', step, '--summary', `did ${step}`]);
  assert.strictEqual(done.code, 0, `${gen}: done ${step}\n${done.out}`);
  const second = await j(['next']);
  assert.ok(second.j.ready.length + second.j.awaiting.length >= 1 || second.j.done, `${gen}: next goes on after ${step}`);
  await run(['flow', 'abort']);
  // the text form (what the agent reads) is there too
  assert.match((await run(['flow', 'status'])).out, /run /);
}

test('every fixture is a real, trimmed install of the release it names', () => {
  const gens = fs.readdirSync(FIX).filter((n) => fs.statSync(path.join(FIX, n)).isDirectory()).sort();
  assert.deepStrictEqual(gens, ['0.23.5', '0.27.2', '0.31.1', '0.36.0', '0.43.0']);
  for (const g of gens) {
    const m = JSON.parse(fs.readFileSync(path.join(FIX, g, '.spectoflow', '.manifest.json'), 'utf8'));
    assert.strictEqual(m.version, g);
    for (const [rel, hash] of Object.entries(m.files)) assert.strictEqual(sha(fs.readFileSync(path.join(FIX, g, '.spectoflow', ...rel.split('/')))), hash, `${g}/${rel} matches its manifest hash`);
  }
  const total = gens.reduce((n, g) => n + fs.readdirSync(path.join(FIX, g), { recursive: true }).reduce((s, f) => { const fp = path.join(FIX, g, f); return s + (fs.statSync(fp).isFile() ? fs.statSync(fp).size : 0); }, 0), 0);
  assert.ok(total < 250 * 1024, `the fixtures stay small (${total} bytes)`);
});

test('pre-0.24: the vendored dashboard is retired, custom views move, the brain is renamed — and the user\'s edits of a vendored file are kept', async () => {
  const p = install('0.23.5');
  const { d, home } = p;
  // a custom view in the old folder, the old lock and its .gitignore line, and a vendored file the user edited
  put(d, '.spectoflow/dashboard/custom/kpis.json', '{"id":"kpis","title":"KPIs","blocks":[]}');
  put(d, '.spectoflow/.dashboard.lock', '{"pid":1}');
  fs.appendFileSync(abs(d, '.gitignore'), '.spectoflow/.dashboard.lock\n');
  put(d, '.spectoflow/dashboard/orchestrator.js', '// I EDITED THIS\n');
  const brainEdit = read(d, '.spectoflow/AGENTS.md') + '\n## My rules\nAlways answer in French.\n';
  put(d, '.spectoflow/AGENTS.md', brainEdit);
  const before = sha(fs.readFileSync(abs(d, '.spectoflow/dashboard/files.js')));
  assert.ok(before);
  // a dry run writes nothing
  const snap = () => fs.readdirSync(d, { recursive: true }).sort().map((f) => { const fp = path.join(d, f); return fs.statSync(fp).isFile() ? `${f}:${sha(fs.readFileSync(fp))}` : f; }).join('\n');
  const was = snap();
  assert.strictEqual(spf(d, home, ['update', '--dry-run']).status, 0);
  assert.strictEqual(snap(), was, 'update --dry-run changed nothing');
  const r = spf(d, home, ['update']);
  assertUpgraded('0.23.5', p, r);
  for (const gone of ['dashboard/files.js', 'dashboard/runner.js', 'dashboard/public/icons.js', 'dashboard/public/hub.js', 'lib/agents-registry.js', 'lib/custom-dashboard.js', '.dashboard.lock']) assert.ok(!has(d, `.spectoflow/${gone}`), `${gone} is retired`);
  assert.strictEqual(read(d, '.spectoflow/dashboard/orchestrator.js'), '// I EDITED THIS\n', 'a vendored file the user edited is kept, and said so');
  assert.match(r.stdout, /kept/);
  assert.strictEqual(read(d, '.spectoflow/dashboards/kpis.json'), '{"id":"kpis","title":"KPIs","blocks":[]}', 'the custom view moved');
  assert.ok(!read(d, '.gitignore').includes('.dashboard.lock'));
  // the brain: the user's rules followed it to its new name; the kit's version is offered beside
  assert.strictEqual(read(d, '.spectoflow/SPECTOFLOW.md'), brainEdit, 'the edited brain moved, edits and all');
  assert.ok(has(d, '.spectoflow/SPECTOFLOW.md.new'));
  // no profile = the whole kit: everything this release ships for it is there
  assert.ok(has(d, '.spectoflow/skills/deploy/SKILL.md') && has(d, '.spectoflow/skills/clarify/SKILL.md'));
  assert.strictEqual(read(d, '.spectoflow/package.json'), fs.readFileSync(path.join(TPL, 'package.json'), 'utf8'), 'the CommonJS marker is still the kit\'s');
  await assertWorks('0.23.5', p);
  // running it again changes nothing
  const again = require('../lib/update').runUpdate({ projectRoot: d, templatesDir: TPL, version: VERSION });
  assert.deepStrictEqual([again.created, again.refreshed, again.adopted, again.forced, again.removed], [[], [], [], [], []], 'a second update is a no-op');
  assert.ok(again.kept.includes('dashboard/orchestrator.js') && again.newSidecar.includes('skills/write-spec/SKILL.md'), 'what needs the user stays flagged');
});

test('0.27 → the brain rename (0.28): an untouched brain is simply refreshed under its new name; user agents that named the old path follow', async () => {
  const p = install('0.27.2');
  const r = spf(p.d, p.home, ['update']);
  assertUpgraded('0.27.2', p, r);
  assert.match(r.stdout, /AGENTS\.md → \.spectoflow\/SPECTOFLOW\.md/);
  assert.strictEqual(read(p.d, '.spectoflow/SPECTOFLOW.md'), fs.readFileSync(path.join(TPL, 'SPECTOFLOW.md'), 'utf8'), 'nobody edited the brain: it is the current one, no .new');
  assert.ok(!has(p.d, '.spectoflow/SPECTOFLOW.md.new'));
  await assertWorks('0.27.2', p);
});

test('0.31 (workflow fitted, per-viewer keys still in config.json): the workflow file is never rewritten, the viewer\'s preferences move out of config.json', async () => {
  const p = install('0.31.1');
  const before = JSON.parse(read(p.d, '.spectoflow/config.json'));
  assert.strictEqual(before.theme, 'dark', 'the fixture really carries a per-viewer key');
  assert.strictEqual(before.workflowReview, 'pending');
  const r = spf(p.d, p.home, ['update']);
  assertUpgraded('0.31.1', p, r);
  const cfg = JSON.parse(read(p.d, '.spectoflow/config.json'));
  for (const k of ['theme', 'design', 'activeTab', 'boardView', 'chatOpen', 'sideHidden', 'expandedPhases']) assert.ok(!(k in cfg), `${k} left config.json`);
  assert.strictEqual(cfg.workflowReview, 'pending', 'what the first session still has to review is kept');
  const prefs = require('../lib/prefs');
  const saved = (() => { const was = process.env.SPECTOFLOW_HOME; process.env.SPECTOFLOW_HOME = p.home; try { return prefs.read(p.d); } finally { if (was === undefined) delete process.env.SPECTOFLOW_HOME; else process.env.SPECTOFLOW_HOME = was; } })();
  assert.strictEqual(saved.theme, 'dark', 'the preferences are in the dashboard workspace now');
  // the old workflow has annotations with no `when`/`gate`/`check`: it runs as the straight line it always was
  const wf = read(p.d, '.spectoflow/workflow.md');
  assert.doesNotMatch(wf, /when:|gate:|check:|needs:/);
  await assertWorks('0.31.1', p);
});

test('a policy.md the user wrote (prose only, before the machine-checked block existed) keeps working and is never overwritten; the new one is offered as .new', async () => {
  const p = install('0.31.1');
  const prose = read(p.d, '.spectoflow/policy.md') + '\n## Ours\n- Never deploy on a Friday.\n';
  put(p.d, '.spectoflow/policy.md', prose);
  const r = spf(p.d, p.home, ['update']);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(read(p.d, '.spectoflow/policy.md'), prose, 'their policy is theirs');
  assert.ok(has(p.d, '.spectoflow/policy.md.new'));
  const lint = spf(p.d, p.home, ['policy']);
  assert.strictEqual(lint.status, 0, lint.stdout + lint.stderr);
  // …and a run still starts: a prose-only policy behaves as it always did (nothing machine-checked)
  const cli = require('../lib/flow/cli');
  const lines = [];
  assert.strictEqual(await cli.main(['next', '--request', 'x', '--facts', 'size=standard,type=feature'], { cwd: p.d, out: (l) => lines.push(l) }), 0);
});

test('0.36 (the light install): it stays light — no module appears by itself — and the five commands and the profile are kept', async () => {
  const p = install('0.36.0');
  const cfg0 = JSON.parse(read(p.d, '.spectoflow/config.json'));
  assert.strictEqual(cfg0.profile, 'core');
  const r = spf(p.d, p.home, ['update']);
  assertUpgraded('0.36.0', p, r);
  const cfg = JSON.parse(read(p.d, '.spectoflow/config.json'));
  assert.strictEqual(cfg.profile, 'core');
  assert.deepStrictEqual(cfg.modules, [], 'no module was added');
  for (const absent of ['skills/deploy', 'skills/brainstorm', 'skills/security-review', 'agents/devops-engineer.md']) assert.ok(!has(p.d, `.spectoflow/${absent}`) && !has(p.d, `.spectoflow/${absent}/SKILL.md`), `${absent} is not installed by an update`);
  assert.strictEqual(fs.readdirSync(abs(p.d, '.spectoflow/skills')).filter((n) => has(p.d, `.spectoflow/skills/${n}/SKILL.md`)).length > 0, true);
  await assertWorks('0.36.0', p);
});

test('0.43 (the release before): an update changes the brain and the kit, nothing of the user\'s, and the graph workflow keeps its meaning', async () => {
  const p = install('0.43.0');
  const r = spf(p.d, p.home, ['update']);
  assertUpgraded('0.43.0', p, r);
  const wf = read(p.d, '.spectoflow/workflow.md');
  assert.match(wf, /Spec \{[^}]*when:size>=standard/, 'the 0.43 annotations are the 1.0 annotations');
  await assertWorks('0.43.0', p);
});

test('an old workflow.md WITHOUT any annotation runs as a straight line, step after step, to the end (what every release before 0.37 wrote)', async () => {
  const p = install('0.23.5');
  const wf = read(p.d, '.spectoflow/workflow.md');
  assert.doesNotMatch(wf, /\{[^}]*(when|gate|check|needs|required)[^}]*\}/);
  spf(p.d, p.home, ['update']);
  const cli = require('../lib/flow/cli');
  const run = async (args) => { const lines = []; const code = await cli.main(args, { cwd: p.d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };
  const order = [];
  let j = JSON.parse((await run(['next', '--request', 'add a login', '--json'])).out);
  let ended = false;
  for (let i = 0; i < 20 && !ended; i++) {
    assert.strictEqual(j.ready.length, 1, `exactly one step at a time: ${JSON.stringify(j.ready)}`);
    order.push(j.ready[0]);
    const d = await run(['done', j.ready[0], '--summary', 'ok', '--json']);
    assert.strictEqual(d.code, 0, d.out);
    ended = JSON.parse(d.out).status === 'done';
    if (!ended) j = JSON.parse((await run(['next', '--json'])).out);
  }
  assert.strictEqual(ended, true, `the run ends: ${JSON.stringify(order)}`);
  assert.deepStrictEqual(order, ['brainstorm', 'analysis', 'spec', 'plan', 'develop', 'unit-tests', 'review']);
});

test('update never touches what is not the kit\'s: specs, plans, runtime.json, the workflow, source code — across every generation', () => {
  for (const gen of ['0.23.5', '0.27.2', '0.31.1', '0.36.0', '0.43.0']) {
    const p = install(gen);
    const guarded = ['plans/plan.md', 'specs/login.md', '.spectoflow/runtime.json', '.spectoflow/workflow.md', 'src/app.js', '.spectoflow/skills/my-skill/SKILL.md'];
    const before = guarded.map((rel) => sha(fs.readFileSync(abs(p.d, rel))));
    assert.strictEqual(spf(p.d, p.home, ['update']).status, 0, gen);
    assert.deepStrictEqual(guarded.map((rel) => sha(fs.readFileSync(abs(p.d, rel)))), before, `${gen}: untouched`);
  }
});

test('the oldest workflow.md of all — step names and nothing else, as this repo\'s own demo/ had — still gets a persona and a skill for every step it knows', async () => {
  const p = install('0.23.5');
  const bare = '# Active workflow\n\n- [x] Brainstorm\n- [x] Analysis\n- [x] Spec\n- [x] Plan\n- [x] Develop\n- [x] Unit tests\n- [ ] Integration tests (optional)\n- [ ] End-to-end tests (optional)\n- [x] Review\n';
  put(p.d, '.spectoflow/workflow.md', bare);
  assert.strictEqual(spf(p.d, p.home, ['update']).status, 0);
  assert.strictEqual(read(p.d, '.spectoflow/workflow.md'), bare, 'it is theirs: not rewritten');
  const cli = require('../lib/flow/cli');
  const lines = [];
  assert.strictEqual(await cli.main(['next', '--request', 'add a login', '--json'], { cwd: p.d, out: (l) => lines.push(l) }), 0);
  const j = JSON.parse(lines.join('\n'));
  for (const s of j.run.steps.filter((x) => x.state !== 'skipped')) assert.ok(s.agent && s.skill && !s.unresolved, `${s.id} has a persona and a skill: ${JSON.stringify([s.agent, s.skill, s.unresolved])}`);
});
