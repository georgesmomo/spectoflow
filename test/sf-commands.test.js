'use strict';
// The five /sf* commands, generated for every agent that supports project commands (D82).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const adapters = require('../lib/adapters');
const commands = require('../lib/commands');
const { runUpdate } = require('../lib/update');
const initLib = require('../lib/init');
const { tmpDir } = require('./helpers/tmp');

const TPL = path.resolve(__dirname, '..', 'templates');
const tmp = () => tmpDir('stf-sfcmd-');
const read = (d, rel) => fs.readFileSync(path.join(d, rel), 'utf8');
const NAMES = ['sf', 'sf-spec', 'sf-plan', 'sf-build', 'sf-check'];
const DEFAULTS = { mode: 'semi', language: 'en', design: 'console', agent: 'claude' };

test('one source: five short, agent-neutral command bodies, each pointing at the brain and its skill', () => {
  const all = commands.load();
  assert.deepStrictEqual(all.map((c) => c.name), NAMES);
  for (const c of all) {
    assert.ok(c.description && c.description.length < 100, `${c.name} has a short description`);
    assert.ok(c.body.includes('.spectoflow/SPECTOFLOW.md'), `${c.name} points at the brain`);
    assert.ok(c.body.includes('$ARGUMENTS'), `${c.name} takes arguments`);
    assert.ok(c.body.length < 1400, `${c.name} stays short (${c.body.length})`);
  }
  const body = (n) => all.find((c) => c.name === n).body;
  assert.match(body('sf-spec'), /skills\/clarify[\s\S]*skills\/write-spec/);
  assert.match(body('sf-plan'), /skills\/write-plan/);
  assert.match(body('sf-build'), /skills\/implement[\s\S]*skills\/write-tests/);
  assert.match(body('sf-check'), /skills\/code-review/);
  // Every skill they name is a core skill: the commands work on a core install.
  const modules = require('../lib/modules');
  for (const c of all) for (const m of c.body.matchAll(/\.spectoflow\/skills\/([a-z-]+)/g)) assert.ok(modules.CORE.skills.includes(m[1]), `${c.name}: ${m[1]} is core`);
});

test('each agent gets the commands in the format its own docs describe', () => {
  const claude = tmp(), gem = tmp(), oc = tmp(), skills = tmp(), none = tmp();
  adapters.generate(claude, ['claude']);
  adapters.generate(gem, ['gemini']);
  adapters.generate(oc, ['opencode']);
  adapters.generate(skills, ['codex', 'antigravity', 'cursor', 'copilot']);
  adapters.generate(none, ['kiro', 'droid', 'auggie', 'goose', 'kimi']);

  for (const n of NAMES) {
    const c = read(claude, `.claude/commands/${n}.md`);
    assert.match(c, /^---\ndescription: .+\n(argument-hint: .+\n)?---\n/);
    assert.ok(c.includes('$ARGUMENTS'));
    const o = read(oc, `.opencode/commands/${n}.md`);
    assert.match(o, /^---\ndescription: .+\n---\n/);
    assert.ok(o.includes('$ARGUMENTS') && !o.includes('argument-hint'));
    const g = read(gem, `.gemini/commands/${n}.toml`);
    assert.match(g, /^# spectoflow:command .*\ndescription = ".+"\nprompt = '''\n[\s\S]+'''\n$/);
    assert.ok(g.includes('{{args}}') && !g.includes('$ARGUMENTS'));
    const s = read(skills, `.agents/skills/${n}/SKILL.md`);
    assert.match(s, new RegExp(`^---\\nname: ${n}\\ndescription: ".+"\\n---\\n`));
    assert.ok(!s.includes('$ARGUMENTS'), 'a skill has no argument placeholder');
  }
  assert.ok(!fs.existsSync(path.join(none, '.agents')) && !fs.existsSync(path.join(none, '.claude')) && !fs.existsSync(path.join(none, '.gemini')));
  // Codex, Antigravity, Cursor and Copilot share one set of skill files.
  assert.deepStrictEqual(fs.readdirSync(path.join(skills, '.agents', 'skills')).sort(), [...NAMES].sort());
  assert.ok(!fs.existsSync(path.join(skills, '.claude')), 'only the formats of the selected agents');
});

test('generation is idempotent and never rewrites a command the user took over', () => {
  const d = tmp();
  adapters.generate(d, ['claude']);
  const r = adapters.syncCommands(d, ['claude']);
  assert.deepStrictEqual(r, { created: [], refreshed: [], alias: false });
  const fp = path.join(d, '.claude/commands/sf-spec.md');
  const text = fs.readFileSync(fp, 'utf8');
  fs.writeFileSync(fp, text.replace(/<!-- spectoflow:command[^\n]*-->\n/, '').replace('Clarify', 'MY CLARIFY'));
  assert.deepStrictEqual(adapters.syncCommands(d, ['claude']).refreshed, [], 'no marker: the file is yours');
  assert.match(fs.readFileSync(fp, 'utf8'), /MY CLARIFY/);
  // A marked file that drifted from the kit is refreshed.
  const fp2 = path.join(d, '.claude/commands/sf-plan.md');
  fs.writeFileSync(fp2, fs.readFileSync(fp2, 'utf8') + '\nstale\n');
  assert.deepStrictEqual(adapters.syncCommands(d, ['claude']).refreshed, ['.claude/commands/sf-plan.md']);
  assert.ok(!fs.readFileSync(fp2, 'utf8').includes('stale'));
  assert.deepStrictEqual(adapters.syncCommands(d, ['claude'], true).refreshed, [], 'dry-run on a current file reports nothing');
});

test('the old /spectoflow Claude command is not written at init, and becomes an alias of /sf only where it exists', () => {
  const fresh = tmp();
  adapters.generate(fresh, ['claude']);
  assert.ok(!fs.existsSync(path.join(fresh, '.claude/commands/spectoflow.md')));
  assert.deepStrictEqual(adapters.syncCommands(fresh, ['claude']).alias, false);

  const legacy = tmp();
  fs.mkdirSync(path.join(legacy, '.claude/commands'), { recursive: true });
  const fp = path.join(legacy, '.claude/commands/spectoflow.md');
  fs.writeFileSync(fp, adapters.LEGACY_SLASH_CMD); // exactly what init wrote before 0.36
  assert.strictEqual(adapters.syncCommands(legacy, ['claude'], true).alias, true, 'dry-run reports it');
  assert.strictEqual(fs.readFileSync(fp, 'utf8'), adapters.LEGACY_SLASH_CMD);
  assert.strictEqual(adapters.syncCommands(legacy, ['claude']).alias, true);
  assert.match(fs.readFileSync(fp, 'utf8'), /alias of \/sf/);
  fs.writeFileSync(fp, 'my own spectoflow command\n');
  assert.strictEqual(adapters.syncCommands(legacy, ['claude']).alias, false, 'a command the user rewrote is left alone');
  assert.strictEqual(fs.readFileSync(fp, 'utf8'), 'my own spectoflow command\n');
  // Marked (ours) → refreshed into the alias.
  fs.writeFileSync(fp, '---\ndescription: x\n---\n<!-- spectoflow:command spectoflow -->\nold\n');
  assert.strictEqual(adapters.syncCommands(legacy, ['claude']).alias, true);
  assert.match(fs.readFileSync(fp, 'utf8'), /alias of \/sf/);
  assert.strictEqual(adapters.syncCommands(legacy, ['claude']).alias, false, 'idempotent');
});

test('init writes the commands and the shims list the five phrases (for agents without project commands)', () => {
  const d = tmp();
  const r = initLib.runInit({ target: d, templatesDir: TPL, version: '9.9.9', agentsArg: 'claude,kiro', defaults: DEFAULTS });
  for (const n of NAMES) assert.ok(r.written.includes(`.claude/commands/${n}.md`), n);
  for (const f of ['CLAUDE.md', 'AGENTS.md']) {
    const t = read(d, f);
    for (const n of NAMES) assert.ok(t.includes('`/' + n + '`'), `${f} lists /${n}`);
    assert.match(t, /plain words/);
  }
});

test('update creates missing commands for the project agents and refreshes the pointer section of an existing AGENTS.md', () => {
  const d = tmp();
  initLib.runInit({ target: d, templatesDir: TPL, version: '0.35.0', agentsArg: 'claude,codex', defaults: DEFAULTS });
  for (const n of NAMES) fs.unlinkSync(path.join(d, `.claude/commands/${n}.md`));
  fs.rmSync(path.join(d, '.agents'), { recursive: true });
  // An AGENTS.md whose spectoflow section predates the commands.
  fs.writeFileSync(path.join(d, 'AGENTS.md'), '# Mine\n\n<!-- spectoflow:start -->\n## spectoflow\n\nRead `.spectoflow/SPECTOFLOW.md` and follow it.\n<!-- spectoflow:end -->\n');
  const dry = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9', dryRun: true });
  assert.strictEqual(dry.commands.created.length, 10);
  assert.ok(!fs.existsSync(path.join(d, '.agents')), 'dry-run writes nothing');
  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.strictEqual(r.commands.created.length, 10);
  assert.deepStrictEqual(r.pointers.refreshed, ['AGENTS.md']);
  const t = read(d, 'AGENTS.md');
  assert.ok(t.startsWith('# Mine\n') && t.includes('`/sf-check`'));
  assert.strictEqual((t.match(/spectoflow:start/g) || []).length, 1);
  const again = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual([again.commands.created, again.commands.refreshed, again.pointers.refreshed], [[], [], []]);
});

test('update only writes commands for the agents the project was set up for (config.json agents), not every runner', () => {
  const d = tmp();
  initLib.runInit({ target: d, templatesDir: TPL, version: '0.35.0', agentsArg: 'claude', defaults: DEFAULTS });
  assert.deepStrictEqual(JSON.parse(read(d, '.spectoflow/config.json')).agents, ['claude']);
  const r = runUpdate({ projectRoot: d, templatesDir: TPL, version: '9.9.9' });
  assert.deepStrictEqual(r.commands.created, [], 'no .agents/skills for codex, which is only a default runner');
  assert.ok(!fs.existsSync(path.join(d, '.agents')));
});
