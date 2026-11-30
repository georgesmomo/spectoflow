'use strict';
// D97a — which model an agent runs: config.json → models, the registry's model arguments, the precedence for a dashboard run, the agent's own
// project file, the lists, `spectoflow model`, and what the online relay may and may not do.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME (the model lists are cached in the dashboard workspace)
const { tmpDir } = require('./helpers/tmp');
const adapters = require('../lib/adapters');
const models = require('../lib/models');
const { ops, OpError } = require('../lib/dashboard/ops');
const store = require('../lib/store');
const permissions = require('../lib/permissions');
const modelCli = require('../lib/model-cli');
const agentOutput = require('../lib/agent-output');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
function project() { const d = tmpDir('stf-models-'); execFileSync('node', [BIN, 'init', d, '--no-commit'], { stdio: 'pipe' }); return d; }
function ctx(extra) { const events = []; return { emit: (e) => events.push(e), events, ...extra }; }
const readCfg = (root) => JSON.parse(fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8'));
const writeCfg = (root, cfg) => fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), JSON.stringify(cfg, null, 2) + '\n');

test('the registry: which agents take a model flag, and where the arguments go (before the prompt flag a string ends on)', () => {
  assert.deepStrictEqual(adapters.modelArgs('claude', 'sonnet'), ['--model', 'sonnet']);
  assert.deepStrictEqual(adapters.modelArgs('codex', 'gpt-x'), ['-m', 'gpt-x']);
  assert.deepStrictEqual(adapters.modelArgs('gemini', 'g'), ['-m', 'g']);
  for (const a of ['opencode', 'cursor', 'copilot']) assert.deepStrictEqual(adapters.modelArgs(a, 'm'), ['--model', 'm'], a);
  for (const a of ['kiro', 'antigravity', 'kimi', 'droid', 'auggie', 'goose']) { assert.strictEqual(adapters.supportsModel(a), false, a); assert.strictEqual(adapters.modelArgs(a, 'm'), null, a); }
  // An id that could be read as an option never reaches a command line.
  assert.strictEqual(adapters.modelArgs('claude', '--dangerously-skip-permissions'), null);
  assert.strictEqual(adapters.modelArgs('claude', ''), null);
  // gemini and copilot end on `-p`, which takes the prompt: the model goes before it, the prompt stays the last token.
  assert.deepStrictEqual(adapters.applyModel('gemini -p'.split(' '), 'gemini', 'x'), ['gemini', '-m', 'x', '-p']);
  assert.deepStrictEqual(adapters.applyModel('copilot -s --allow-all-tools -p'.split(' '), 'copilot', 'x'), ['copilot', '-s', '--allow-all-tools', '--model', 'x', '-p']);
  assert.deepStrictEqual(adapters.applyModel('opencode run --quiet'.split(' '), 'opencode', 'p/x'), ['opencode', 'run', '--quiet', '--model', 'p/x']);
  assert.deepStrictEqual(adapters.applyModel(['kiro-cli', 'chat'], 'kiro', 'x'), ['kiro-cli', 'chat'], 'an agent with no model flag is left as it is');
  assert.ok(adapters.knownAgents().find((a) => a.id === 'claude').model && !adapters.knownAgents().find((a) => a.id === 'kiro').model);
});

test('ids and keys: only plain tokens; the models object is validated whole, and empty entries are dropped', () => {
  for (const ok of ['sonnet', 'opus[1m]', 'claude-sonnet-4-5', 'gpt-5.1-codex', 'provider/model:tag', 'a#b@c']) assert.ok(models.validId(ok), ok);
  for (const bad of ['', '-x', '--model', 'a b', 'a;b', '$(x)', 'a\nb', 'x'.repeat(101), 5, null]) assert.ok(!models.validId(bad), String(bad));
  assert.strictEqual(models.validate(undefined), null);
  assert.strictEqual(models.validate(null), null);
  assert.strictEqual(models.validate({ default: { claude: 'sonnet' }, byStep: { develop: { claude: 'haiku' } }, byPersona: { 'security-engineer': { claude: 'opus' } } }), null);
  assert.match(models.validate([]), /object/);
  assert.match(models.validate({ other: {} }), /unknown key/);
  assert.match(models.validate({ default: { claude: '--x' } }), /valid model id/);
  assert.match(models.validate({ default: { nope: 'x' } }), /not an agent/);
  assert.match(models.validate({ default: { kiro: 'x' } }), /cannot pick a model for kiro/);
  assert.match(models.validate({ byStep: { 'bad key!': { claude: 'x' } } }), /not a valid step id/);
  assert.match(models.validate({ byStep: JSON.parse('{"__proto__": {"claude": "x"}}') }), /not a valid step id/);
  assert.deepStrictEqual(models.clean({ default: { claude: 'sonnet', codex: '' }, byStep: { develop: {} }, byPersona: { qa: { claude: null } } }), { default: { claude: 'sonnet' } });
  assert.strictEqual(models.clean({ default: { claude: '' } }), null);
  assert.strictEqual(models.clean('x'), null);
});

test('precedence: this message > step > persona > default > none; only for an agent that takes a model flag', () => {
  const cfg = { models: { default: { claude: 'd' }, byPersona: { dev: { claude: 'p' } }, byStep: { build: { claude: 's' } } } };
  assert.deepStrictEqual(models.resolve(cfg, 'claude', { explicit: 'm', persona: 'dev', step: 'build' }), { id: 'm', source: 'message' });
  assert.deepStrictEqual(models.resolve(cfg, 'claude', { persona: 'dev', step: 'build' }), { id: 's', source: 'models.byStep' });
  assert.deepStrictEqual(models.resolve(cfg, 'claude', { persona: 'dev', step: 'other' }), { id: 'p', source: 'models.byPersona' });
  assert.deepStrictEqual(models.resolve(cfg, 'claude', { persona: 'x', step: 'y' }), { id: 'd', source: 'models.default' });
  assert.strictEqual(models.resolve(cfg, 'codex', { persona: 'dev', step: 'build' }), null, 'nothing set for codex');
  assert.strictEqual(models.resolve({}, 'claude', {}), null);
  assert.strictEqual(models.effective(cfg, 'kiro', {}), null);
  // A bad stored entry is skipped, never an error; an explicit bad id is ignored here (the ops layer refuses it).
  assert.deepStrictEqual(models.resolve({ models: { default: { claude: '--x' } } }, 'claude', {}), null);
  assert.deepStrictEqual(models.resolve({ models: { byStep: { build: { claude: 'bad id' } }, default: { claude: 'd' } } }, 'claude', { step: 'build' }), { id: 'd', source: 'models.default' });
  assert.strictEqual(models.resolve({ models: { default: { claude: 'd' } } }, 'claude', { explicit: '-x' }).id, 'd');
  // `constructor` / `__proto__` are keys like any other, not the Object prototype.
  assert.strictEqual(models.resolve({ models: { byStep: {} } }, 'claude', { step: 'constructor' }), null);
});

test('permission arguments and the model arguments compose: the model sits after the profile and before the prompt (claude ends on --permission-mode <mode>)', () => {
  const root = project();
  const known = adapters.knownAgents().find((a) => a.id === 'claude');
  const perm = permissions.forRun({ root, agent: 'claude', command: known.runner, parts: known.runner.split(' '), mode: 'semi', profile: 'build', cwd: root });
  const parts = adapters.applyModel(perm.parts, 'claude', 'haiku');
  assert.deepStrictEqual(parts.slice(-4), ['--permission-mode', 'acceptEdits', '--model', 'haiku']);
  assert.strictEqual(parts.filter((x) => x === '--permission-mode').length, 1);
});

test('the agent project file: one key merged, formatting kept, nothing written when unchanged, an unreadable file refused', () => {
  const root = tmpDir('stf-models-files-');
  const f = path.join(root, '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{\n    "permissions": { "allow": ["Bash(ls)"] },\n    "env": { "A": "1" }\n}\n');
  let r = models.setProjectDefault(root, 'claude', 'sonnet');
  assert.strictEqual(r.status, 'written');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.deepStrictEqual(j, { permissions: { allow: ['Bash(ls)'] }, env: { A: '1' }, model: 'sonnet' }, 'every other key kept');
  assert.match(fs.readFileSync(f, 'utf8'), /\n {4}"model": "sonnet"/, 'the file\'s own indentation');
  const before = fs.statSync(f).mtimeMs;
  r = models.setProjectDefault(root, 'claude', 'sonnet');
  assert.strictEqual(r.status, 'unchanged');
  assert.strictEqual(fs.statSync(f).mtimeMs, before, 'no write');
  // Clearing takes back only what we wrote.
  assert.strictEqual(models.setProjectDefault(root, 'claude', null, 'something-else').status, 'unchanged');
  assert.strictEqual(JSON.parse(fs.readFileSync(f, 'utf8')).model, 'sonnet');
  assert.strictEqual(models.setProjectDefault(root, 'claude', null, 'sonnet').status, 'cleared');
  assert.ok(!('model' in JSON.parse(fs.readFileSync(f, 'utf8'))));
  // Invalid JSON: refused, the file untouched.
  fs.writeFileSync(f, '{ "model": ');
  r = models.setProjectDefault(root, 'claude', 'opus');
  assert.strictEqual(r.status, 'refused');
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{ "model": ');
  // A JSON array is not a settings object.
  fs.writeFileSync(f, '[]');
  assert.strictEqual(models.setProjectDefault(root, 'claude', 'opus').status, 'refused');
});

test('the personal Claude file is kept out of git: its line goes into .gitignore once (only in a repository or next to an existing .gitignore)', () => {
  const git = tmpDir('stf-models-ign-'); fs.mkdirSync(path.join(git, '.git'));
  assert.strictEqual(models.setProjectDefault(git, 'claude', 'a').gitignore, true);
  assert.match(fs.readFileSync(path.join(git, '.gitignore'), 'utf8'), /^\.claude\/settings\.local\.json$/m);
  models.setProjectDefault(git, 'claude', 'b');
  assert.strictEqual(fs.readFileSync(path.join(git, '.gitignore'), 'utf8').split('settings.local.json').length, 2, 'not added twice');
  const has = tmpDir('stf-models-ign2-'); fs.writeFileSync(path.join(has, '.gitignore'), 'node_modules\n.claude/\n');
  assert.ok(!models.setProjectDefault(has, 'claude', 'a').gitignore, 'the folder is already listed');
  assert.strictEqual(fs.readFileSync(path.join(has, '.gitignore'), 'utf8'), 'node_modules\n.claude/\n');
  const plain = tmpDir('stf-models-ign3-');
  models.setProjectDefault(plain, 'claude', 'a');
  assert.ok(!fs.existsSync(path.join(plain, '.gitignore')), 'no repository, no .gitignore made');
});

test('gemini nests model.name, opencode writes "model", codex only prints its TOML line, cursor and copilot have no file', () => {
  const root = tmpDir('stf-models-files2-');
  fs.mkdirSync(path.join(root, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gemini', 'settings.json'), JSON.stringify({ theme: 'x', model: { maxSessionTurns: 5 } }));
  assert.strictEqual(models.setProjectDefault(root, 'gemini', 'g-1').status, 'written');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, '.gemini', 'settings.json'), 'utf8')), { theme: 'x', model: { maxSessionTurns: 5, name: 'g-1' } });
  assert.strictEqual(models.setProjectDefault(root, 'opencode', 'anthropic/x').status, 'written');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, 'opencode.json'), 'utf8')), { model: 'anthropic/x' });
  const c = models.setProjectDefault(root, 'codex', 'gpt-x');
  assert.strictEqual(c.status, 'manual');
  assert.strictEqual(c.line, 'model = "gpt-x"');
  assert.ok(!fs.existsSync(path.join(root, '.codex')), 'TOML is never edited');
  for (const a of ['cursor', 'copilot']) assert.strictEqual(models.setProjectDefault(root, a, 'x').status, 'none');
  // opencode.jsonc (comments) is not rewritten.
  const root2 = tmpDir('stf-models-files3-');
  fs.writeFileSync(path.join(root2, 'opencode.jsonc'), '// c\n{}');
  assert.strictEqual(models.setProjectDefault(root2, 'opencode', 'a/b').status, 'manual');
  assert.strictEqual(fs.readFileSync(path.join(root2, 'opencode.jsonc'), 'utf8'), '// c\n{}');
});

test('syncDefaults follows a change of models.default only', () => {
  const root = tmpDir('stf-models-sync-');
  assert.deepStrictEqual(models.syncDefaults(root, { claude: 'a' }, { claude: 'a' }), []);
  const r = models.syncDefaults(root, {}, { claude: 'sonnet' });
  assert.strictEqual(r.length, 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8')).model, 'sonnet');
  const c = models.syncDefaults(root, { claude: 'sonnet' }, {});
  assert.strictEqual(c[0].status, 'cleared');
});

test('the lists: aliases, the agent\'s own listing (cached an hour, only visibility "list"), models seen — a remote caller runs nothing', async () => {
  const codexJson = JSON.stringify({ models: [{ slug: 'gpt-a', display_name: 'GPT A', visibility: 'list' }, { slug: 'gpt-hidden', display_name: 'H', visibility: 'hide' }, { slug: 'gpt-b', display_name: 'GPT B', visibility: 'list' }] });
  let calls = 0; const seen = [];
  const exec = (file, args, _o, cb) => { calls++; seen.push([file, ...args]); cb(null, codexJson, ''); };
  const fakeBin = tmpDir('stf-models-bin-'); fs.writeFileSync(path.join(fakeBin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  const prevPath = process.env.PATH; process.env.PATH = fakeBin + path.delimiter + prevPath;
  try {
    const root = project();
    const claude = await models.list(root, 'claude', {}, { seen: ['claude-fable-5-2', 'gpt-x'] });
    assert.deepStrictEqual(claude.groups.map((g) => g.id), ['alias', 'seen']);
    assert.ok(claude.groups[0].models.some((m) => m.id === 'sonnet[1m]') && claude.groups[0].models.some((m) => m.id === 'default'));
    assert.deepStrictEqual(claude.groups[1].models.map((m) => m.id), ['claude-fable-5-2'], 'only what looks like this agent\'s');
    const remote = await models.list(root, 'codex', {}, { remote: true, exec });
    assert.strictEqual(calls, 0, 'a remote caller starts nothing');
    assert.deepStrictEqual(remote.groups, []);
    const r1 = await models.list(root, 'codex', { models: { default: { codex: 'gpt-a' } } }, { exec, now: 1000 });
    assert.deepStrictEqual(seen[0], ['codex', 'debug', 'models']);
    assert.deepStrictEqual(r1.groups.find((g) => g.id === 'cli').models.map((m) => m.id), ['gpt-a', 'gpt-b']);
    assert.deepStrictEqual(r1.current, { id: 'gpt-a', source: 'models.default' });
    await models.list(root, 'codex', {}, { exec, now: 1000 + 60 * 1000 });
    assert.strictEqual(calls, 1, 'cached for an hour');
    await models.list(root, 'codex', {}, { exec, now: 1000 + models.CACHE_TTL_MS + 1 });
    assert.strictEqual(calls, 2, 'asked again after an hour');
    // A remote caller still gets the cached list.
    const cached = await models.list(root, 'codex', {}, { remote: true, exec, now: 5000 });
    assert.ok(cached.groups.some((g) => g.id === 'cli'));
    // A failing listing is not an error: the other sources stay.
    const bad = await models.list(root, 'codex', {}, { exec: (f, a, o, cb) => cb(new Error('boom')), now: 1000 + 10 * models.CACHE_TTL_MS });
    assert.ok(bad.groups.some((g) => g.id === 'cli'), 'a stale cache beats nothing');
  } finally { process.env.PATH = prevPath; }
  assert.deepStrictEqual(models.parseCliOutput('opencode', 'Available models\nanthropic/claude-x\nopenai/gpt-y - GPT Y\n\n'), [{ id: 'anthropic/claude-x', label: 'anthropic/claude-x' }, { id: 'openai/gpt-y', label: 'GPT Y' }]);
});

test('the provider refresh: only asked for, only with the key in the environment, the key goes to the provider alone and is never returned', async () => {
  const root = project();
  let call = null;
  const fetchFn = async (url, init) => { call = { url, init }; return { ok: true, json: async () => ({ data: [{ id: 'claude-new-1', display_name: 'New 1' }] }) }; };
  const noKey = await models.list(root, 'claude', {}, { refresh: true, env: {}, fetch: fetchFn });
  assert.strictEqual(call, null);
  assert.match(noKey.apiError, /ANTHROPIC_API_KEY/);
  assert.strictEqual(noKey.apiAvailable, false);
  const r = await models.list(root, 'claude', {}, { refresh: true, env: { ANTHROPIC_API_KEY: 'sk-secret-123' }, fetch: fetchFn });
  assert.strictEqual(call.url, 'https://api.anthropic.com/v1/models?limit=100');
  assert.strictEqual(call.init.headers['x-api-key'], 'sk-secret-123');
  assert.ok(r.groups.some((g) => g.id === 'api' && g.models[0].id === 'claude-new-1'));
  assert.ok(!JSON.stringify(r).includes('sk-secret-123'), 'the key is never in the answer');
  assert.ok(!fs.readFileSync(path.join(require('../lib/workspace').dir(), 'models-cache.json'), 'utf8').includes('sk-secret-123'), 'nor in the cache');
  const remote = await models.list(root, 'claude', {}, { remote: true, refresh: true, env: { ANTHROPIC_API_KEY: 'sk-secret-123' }, fetch: async () => { throw new Error('must not be called'); } });
  assert.strictEqual(remote.apiAvailable, false);
  const down = await models.list(root, 'claude', {}, { refresh: true, env: { ANTHROPIC_API_KEY: 'k' }, fetch: async () => ({ ok: false, status: 401 }) });
  assert.match(down.apiError, /401/);
});

test('claude reports every model that did work (result.modelUsage), the session model first', () => {
  const J = JSON.stringify;
  const p = agentOutput.createParser('claude-stream-json', { now: () => 1000 });
  [J({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-haiku-9' }),
    J({ type: 'result', total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 's1', modelUsage: { 'claude-haiku-9': { costUSD: 0.005 }, 'claude-opus-9': { costUSD: 0.005 }, '--bad id': {} } })].forEach((l) => p.line(l));
  assert.strictEqual(p.model(), 'claude-haiku-9');
  assert.deepStrictEqual(p.usage().models, ['claude-haiku-9', 'claude-opus-9']);
  assert.deepStrictEqual(p.models(), ['claude-haiku-9', 'claude-opus-9']);
  const q = agentOutput.createParser('claude-stream-json', { now: () => 1000 });
  q.line(J({ type: 'result', total_cost_usd: 0, usage: {}, session_id: 's2', modelUsage: { 'claude-x-1': {} } }));
  assert.strictEqual(q.model(), 'claude-x-1', 'no init event: the first model of modelUsage');
  assert.deepStrictEqual(agentOutput.createParser('text').models(), []);
});

test('settings.save: a local caller sets models (validated, stored clean, the agent\'s project file follows the default); a remote one is refused; invalid is a 400', async () => {
  const root = project();
  const c = ctx();
  const r = await ops['settings.save'](root, { models: { default: { claude: 'sonnet', codex: '' }, byStep: { develop: { claude: 'haiku' } } } }, c);
  assert.deepStrictEqual(readCfg(root).models, { default: { claude: 'sonnet' }, byStep: { develop: { claude: 'haiku' } } });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8')).model, 'sonnet');
  assert.ok(r.modelFiles.some((f) => f.agent === 'claude' && f.status === 'written'));
  assert.deepStrictEqual(c.events, [{ type: 'change' }]);
  // An unrelated save does not touch the models or the file.
  await ops['settings.save'](root, { mode: 'manual' }, ctx());
  assert.strictEqual(readCfg(root).models.default.claude, 'sonnet');
  // Remote: refused, and nothing changes.
  await assert.rejects(() => ops['settings.save'](root, { models: { default: { claude: 'opus' } } }, ctx({ remote: true })), (e) => e instanceof OpError && e.status === 403);
  assert.strictEqual(readCfg(root).models.default.claude, 'sonnet');
  // Invalid: a 400, nothing changes.
  for (const bad of [{ default: { claude: '--x' } }, { default: { kiro: 'x' } }, 'text', { byStep: { 'a b!': { claude: 'x' } } }]) {
    await assert.rejects(() => ops['settings.save'](root, { models: bad }, ctx()), (e) => e instanceof OpError && e.status === 400, JSON.stringify(bad));
  }
  assert.strictEqual(readCfg(root).models.default.claude, 'sonnet');
  // Clearing: the key goes, and what we wrote in the agent's file is taken back.
  await ops['settings.save'](root, { models: null }, ctx());
  assert.ok(!('models' in readCfg(root)));
  assert.ok(!('model' in JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8'))));
});

test('models.list: local → the lists; remote → static + cache only; an unknown agent is a 400. project.read says which agents take a model', async () => {
  const root = project();
  const l = await ops['models.list'](root, { agent: 'claude' }, ctx());
  assert.ok(l.supported && l.groups[0].id === 'alias');
  const k = await ops['models.list'](root, { agent: 'kiro' }, ctx());
  assert.strictEqual(k.supported, false);
  const rm = await ops['models.list'](root, { agent: 'claude', refresh: true }, ctx({ remote: true }));
  assert.strictEqual(rm.apiAvailable, false);
  await assert.rejects(() => ops['models.list'](root, { agent: 'nope' }, ctx()), (e) => e.status === 400);
  const p = await ops['project.read'](root, {}, ctx());
  assert.strictEqual(p.knownAgents.find((a) => a.id === 'claude').model, true);
  assert.strictEqual(p.knownAgents.find((a) => a.id === 'kiro').model, false);
});

test('run.start: a message\'s model must be valid, and a remote caller cannot choose one', async () => {
  const root = project();
  await assert.rejects(() => ops['run.start'](root, { prompt: 'hi', model: '--bad' }, ctx()), (e) => e.status === 400);
  await assert.rejects(() => ops['run.start'](root, { prompt: 'hi', model: 'opus' }, ctx({ remote: true })), (e) => e.status === 403);
});

// ---- a real spawn of the registry command (a fake `claude` on PATH records its argv) ----
function fakeClaude(dir) {
  const log = path.join(dir, 'argv.json');
  const script = `#!/usr/bin/env node\nconst fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');\n`
    + `console.log(JSON.stringify({type:'system',subtype:'init',session_id:'sess-'+a.length,model:'claude-fake-1'}));\n`
    + `console.log(JSON.stringify({type:'result',total_cost_usd:0.001,usage:{input_tokens:1,output_tokens:1},session_id:'sess-'+a.length,duration_ms:5,modelUsage:{'claude-fake-1':{},'claude-sub-1':{}}}));\n`;
  fs.writeFileSync(path.join(dir, 'claude'), script, { mode: 0o755 });
  return log;
}
const argvs = (log) => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
function runOnce(root, opts) {
  const { startRun } = require('../lib/dashboard/runner');
  return new Promise((resolve) => {
    const events = [];
    const r = startRun(root, { agent: 'claude', ...opts }, (e) => { events.push(e); if (e.type === 'run-end') resolve({ events, r }); });
    if (r.error) resolve({ events, r });
  });
}

test('a dashboard run through the registry command: the configured model reaches the argv before the prompt; a message\'s choice wins; a custom runner is untouched', async () => {
  const bin = tmpDir('stf-models-fakebin-');
  const log = fakeClaude(bin);
  const prevPath = process.env.PATH; process.env.PATH = bin + path.delimiter + prevPath;
  try {
    const root = project();
    const cfg = readCfg(root); cfg.agent = 'claude'; cfg.models = { default: { claude: 'sonnet' }, byStep: { develop: { claude: 'haiku' } }, byPersona: { 'qa-engineer': { claude: 'opus' } } }; writeCfg(root, cfg);
    // The default.
    let { events } = await runOnce(root, { prompt: 'PROMPT-1' });
    let a = argvs(log).pop();
    assert.ok(a[a.length - 1].startsWith('PROMPT-1'), 'the prompt stays the last token');
    assert.strictEqual(a[a.indexOf('--model') + 1], 'sonnet');
    assert.ok(a.indexOf('--model') < a.length - 1);
    const end = events.find((e) => e.type === 'run-end');
    assert.strictEqual(end.modelAsked, 'sonnet');
    assert.strictEqual(end.model, 'claude-fake-1', 'the model that really ran is reported');
    assert.deepStrictEqual(end.usage.models, ['claude-fake-1', 'claude-sub-1'], 'subagents too');
    const rec = store.readRuntime(root).agents.pop();
    assert.strictEqual(rec.modelAsked, 'sonnet'); assert.strictEqual(rec.model, 'claude-fake-1');
    // A step and a persona.
    await runOnce(root, { prompt: 'PROMPT-2', step: 'develop', persona: 'qa-engineer' });
    a = argvs(log).pop(); assert.strictEqual(a[a.indexOf('--model') + 1], 'haiku');
    await runOnce(root, { prompt: 'PROMPT-3', persona: 'qa-engineer' });
    a = argvs(log).pop(); assert.strictEqual(a[a.indexOf('--model') + 1], 'opus');
    // The message's own choice.
    await runOnce(root, { prompt: 'PROMPT-4', step: 'develop', model: 'opus[1m]' });
    a = argvs(log).pop(); assert.strictEqual(a[a.indexOf('--model') + 1], 'opus[1m]');
    // An invalid choice is refused before anything starts.
    const n = argvs(log).length;
    const bad = await runOnce(root, { prompt: 'x', model: '--dangerously-skip-permissions' });
    assert.match(bad.r.error, /not a valid model id/);
    assert.strictEqual(argvs(log).length, n);
    // A remote caller's own choice is ignored; the project's configured model applies to its run too.
    cfg.remoteRuns = true; writeCfg(root, cfg);
    await runOnce(root, { prompt: 'PROMPT-5', model: 'opus', remote: true });
    a = argvs(log).pop(); assert.strictEqual(a[a.indexOf('--model') + 1], 'sonnet');
    // No models configured: no --model at all (the agent's own default).
    delete cfg.models; writeCfg(root, cfg);
    await runOnce(root, { prompt: 'PROMPT-6' });
    a = argvs(log).pop(); assert.ok(!a.includes('--model'));
    // A custom runner string is run as written, whatever models says.
    const FIXTURE = path.resolve(__dirname, 'fixtures', 'chat-agent.js').split(path.sep).join('/');
    cfg.models = { default: { claude: 'sonnet' } }; cfg.runners = { claude: `node ${FIXTURE}` }; writeCfg(root, cfg);
    require('./helpers/allow-runners').allowRunners(root);
    const n2 = argvs(log).length;
    const custom = await runOnce(root, { prompt: 'PROMPT-7' });
    assert.strictEqual(argvs(log).length, n2, 'the fake claude was not even started');
    assert.ok(!custom.events.find((e) => e.type === 'run-start').run.modelAsked);
  } finally { process.env.PATH = prevPath; }
});

test('a chat session started on one model is not resumed on another (a fresh run with the hand-off instead)', async () => {
  const bin = tmpDir('stf-models-fakebin2-');
  const log = fakeClaude(bin);
  const prevPath = process.env.PATH; process.env.PATH = bin + path.delimiter + prevPath;
  try {
    const root = project();
    const cfg = readCfg(root); cfg.agent = 'claude'; cfg.models = { default: { claude: 'sonnet' } }; writeCfg(root, cfg);
    const { resumeFor } = require('../lib/dashboard/runner');
    await runOnce(root, { prompt: 'first' });
    const sess = store.readRuntime(root).sessions.chat;
    assert.strictEqual(sess.modelAsked, 'sonnet');
    assert.ok(resumeFor(root, { agent: 'claude', session: sess }), 'same model: resumed');
    assert.strictEqual(resumeFor(root, { agent: 'claude', session: sess, model: 'opus' }), null, 'another model for this message: fresh');
    cfg.models = { default: { claude: 'haiku' } }; writeCfg(root, cfg);
    assert.strictEqual(resumeFor(root, { agent: 'claude', session: sess }), null, 'the default changed: fresh');
    delete cfg.models; writeCfg(root, cfg);
    assert.strictEqual(resumeFor(root, { agent: 'claude', session: sess }), null, 'no model now, one before: fresh');
    // A session from before this feature (no model recorded) is resumed while no model is configured.
    assert.ok(resumeFor(root, { agent: 'claude', session: { ...sess, modelAsked: undefined } }));
    void log;
  } finally { process.env.PATH = prevPath; }
});

test('spectoflow model: set / show / list / unset write config.json → models and the agent file, refuse bad input, say what they did', async () => {
  const root = project();
  const lines = []; const out = (s) => lines.push(String(s));
  const run = (argv, extra) => modelCli.main(argv, { cwd: root, out, ...extra });
  assert.strictEqual(await run(['set', 'claude', 'sonnet']), 0);
  assert.deepStrictEqual(readCfg(root).models, { default: { claude: 'sonnet' } });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8')).model, 'sonnet');
  assert.match(lines.join('\n'), /settings\.local\.json/);
  assert.match(lines.join('\n'), /settings\.json instead to share/);
  assert.strictEqual(await run(['set', 'claude', 'haiku', '--step', 'develop']), 0);
  assert.strictEqual(await run(['set', 'claude', 'opus', '--persona=security-engineer']), 0);
  assert.deepStrictEqual(readCfg(root).models, { default: { claude: 'sonnet' }, byStep: { develop: { claude: 'haiku' } }, byPersona: { 'security-engineer': { claude: 'opus' } } });
  // Setting the same value again changes nothing.
  const before = fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8');
  lines.length = 0;
  assert.strictEqual(await run(['set', 'claude', 'sonnet']), 0);
  assert.strictEqual(fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8'), before);
  assert.match(lines.join('\n'), /already was/);
  // Codex prints the TOML line instead of editing; the config still records it.
  lines.length = 0;
  assert.strictEqual(await run(['set', 'codex', 'gpt-x']), 0);
  assert.match(lines.join('\n'), /model = "gpt-x"/);
  assert.ok(!fs.existsSync(path.join(root, '.codex')));
  // Refusals.
  for (const argv of [['set', 'kiro', 'x'], ['set', 'nope', 'x'], ['set', 'claude'], ['set', 'claude', '--oops'], ['set', 'claude', 'a b'], ['set', 'claude', 'x', '--step', 'a', '--persona', 'b'], ['set', 'claude', 'x', '--step', 'bad key!'], ['frobnicate']]) {
    lines.length = 0;
    assert.strictEqual(await run(argv), 1, argv.join(' '));
    assert.ok(lines.length);
  }
  // show / list in JSON.
  lines.length = 0;
  assert.strictEqual(await run(['show', '--json']), 0);
  const shown = JSON.parse(lines.join('\n'));
  assert.strictEqual(shown.models.default.claude, 'sonnet');
  assert.ok(shown.unsupported.includes('kiro'));
  lines.length = 0;
  assert.strictEqual(await run(['list', '--agent', 'claude', '--json']), 0);
  assert.ok(JSON.parse(lines.join('\n')).groups[0].models.some((m) => m.id === 'opus'));
  // A custom id that is in no list is accepted, with a remark.
  lines.length = 0;
  assert.strictEqual(await run(['set', 'claude', 'my-private-model']), 0);
  assert.match(lines.join('\n'), /custom id is fine/);
  // unset.
  assert.strictEqual(await run(['unset', 'claude', '--step', 'develop']), 0);
  assert.ok(!readCfg(root).models.byStep);
  assert.strictEqual(await run(['unset', 'claude']), 0);
  assert.ok(!('model' in JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8'))), 'the agent file is cleaned');
  // An unreadable config.json is refused, untouched.
  fs.writeFileSync(path.join(root, '.spectoflow', 'config.json'), '{ nope');
  lines.length = 0;
  assert.strictEqual(await run(['set', 'claude', 'x']), 1);
  assert.strictEqual(fs.readFileSync(path.join(root, '.spectoflow', 'config.json'), 'utf8'), '{ nope');
  // Outside a project.
  assert.strictEqual(await modelCli.main(['show'], { cwd: tmpDir('stf-models-none-'), out }), 1);
});

test('the real CLI: `spectoflow model set` end to end, and init writes no model on its own', () => {
  const root = project();
  assert.ok(!fs.existsSync(path.join(root, '.claude', 'settings.local.json')), 'init writes no model');
  assert.ok(!('models' in readCfg(root)));
  const out = execFileSync('node', [BIN, 'model', 'set', 'claude', 'haiku'], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  assert.match(out, /haiku/);
  assert.strictEqual(readCfg(root).models.default.claude, 'haiku');
  // `update` leaves a configured model alone.
  execFileSync('node', [BIN, 'update'], { cwd: root, stdio: 'pipe' });
  assert.strictEqual(readCfg(root).models.default.claude, 'haiku');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, '.claude', 'settings.local.json'), 'utf8')).model, 'haiku');
});

test('`spectoflow next` says the model configured for a persona or a step (not the plain default), and --json carries it', () => {
  const root = project();
  const cfg = readCfg(root); cfg.agent = 'claude'; cfg.models = { default: { claude: 'sonnet' }, byStep: { brainstorm: { claude: 'opus' } } }; writeCfg(root, cfg);
  const env = { ...process.env, NO_COLOR: '1', CLAUDECODE: '1', SPECTOFLOW_DASHBOARD_RUN: '' };
  const args = ['next', 'add a thing', '--facts', 'size=standard,type=new,touches=none,target=local'];
  const text = execFileSync('node', [BIN, ...args], { cwd: root, encoding: 'utf8', env });
  assert.match(text, /Model for this step: opus \(from models\.byStep\)/);
  const json = JSON.parse(execFileSync('node', [BIN, 'next', '--json'], { cwd: root, encoding: 'utf8', env }));
  assert.deepStrictEqual(json.model.brainstorm, { agent: 'claude', id: 'opus', source: 'models.byStep' });
  // A step with only the plain default is not mentioned in the text (the session already follows the project file), but --json has it.
  cfg.models = { default: { claude: 'sonnet' } }; writeCfg(root, cfg);
  const again = execFileSync('node', [BIN, 'next'], { cwd: root, encoding: 'utf8', env });
  assert.ok(!/Model for this step/.test(again));
  assert.strictEqual(JSON.parse(execFileSync('node', [BIN, 'next', '--json'], { cwd: root, encoding: 'utf8', env })).model.brainstorm.source, 'models.default');
});
