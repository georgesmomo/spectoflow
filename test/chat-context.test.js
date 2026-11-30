'use strict';
// D97b — what a dashboard agent may run (the spectoflow CLI, local git, the project's test runners), where a chat run works and what it is told
// about the project, a conversation that survives a failed run, a recap for one that cannot be resumed, and the lean `claude -p`.
const { test } = require('node:test');
const assert = require('node:assert');
const { allowRunners } = require('./helpers/allow-runners');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp');

process.env.SPECTOFLOW_HOME = tmpDir('stf-ctx-home-');
const permissions = require('../lib/permissions');
const adapters = require('../lib/adapters');
const store = require('../lib/store');
const follow = require('../lib/follow');
const flowCli = require('../lib/flow/cli');
const projectState = require('../lib/dashboard/project-state');
const runner = require('../lib/dashboard/runner');
const { ops } = require('../lib/dashboard/ops');

const BIN = path.resolve(__dirname, '..', 'bin', 'spectoflow.js');
const FAKE = path.resolve(__dirname, 'fixtures', 'fake-claude.js');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const known = adapters.knownAgents().find((a) => a.id === 'claude');
const claudeParts = (o = {}) => permissions.forRun({ root: o.root || os.tmpdir(), agent: 'claude', command: known.runner, parts: known.runner.split(/\s+/), mode: o.mode || 'semi', profile: o.profile || 'build', cwd: o.cwd || o.root || os.tmpdir(), remote: !!o.remote }).parts;
const rules = (parts, flag) => { const i = parts.indexOf(flag); const out = []; for (let k = i + 1; k < parts.length && !parts[k].startsWith('--'); k++) out.push(parts[k]); return out; };
const allowed = (parts) => rules(parts, '--allowedTools');
const denied = (parts) => rules(parts, '--disallowedTools');

// ---- permissions ----------------------------------------------------------------------------------------------------------------------

test('build and deliver: the whole spectoflow agent CLI, local git, no push, and an approval is denied explicitly', () => {
  for (const profile of ['build', 'deliver']) {
    const parts = claudeParts({ profile });
    const allow = allowed(parts), deny = denied(parts);
    for (const c of ['next', 'done', 'flow', 'task', 'ask', 'status', 'context', 'bring', 'workflow', 'modules', 'add', 'tab', 'policy']) assert.ok(allow.includes(`Bash(spectoflow ${c} *)`), `${profile}: spectoflow ${c}`);
    for (const c of ['git add', 'git commit', 'git switch', 'git checkout -b', 'git status', 'git diff', 'git log', 'git show', 'git branch', 'git stash']) assert.ok(allow.includes(`Bash(${c} *)`), `${profile}: ${c}`);
    for (const c of ['git push', 'git branch -D', 'spectoflow flow approve', 'spectoflow dashboard login', 'spectoflow dashboard publish', 'spectoflow env trust', 'spectoflow runners allow']) {
      assert.ok(deny.includes(`Bash(${c} *)`) && deny.includes(`Bash(${c})`), `${profile}: ${c} denied, with and without arguments`);
    }
    assert.strictEqual(deny[0], 'Bash(git push *)', 'push stays the first deny rule');
    for (const never of ['git reset', 'git rebase', 'git clean', 'git checkout', 'git push', 'spectoflow update', 'spectoflow init', 'spectoflow dashboard', 'spectoflow runners']) {
      assert.ok(!allow.includes(`Bash(${never} *)`), `${profile}: ${never} is not allowed`);
    }
    assert.deepStrictEqual(parts.slice(-2), ['--permission-mode', 'acceptEdits'], 'a one-value flag ends the list: a variadic one would swallow the prompt');
  }
  const deliver = allowed(claudeParts({ profile: 'deliver' }));
  assert.ok(deliver.includes('Bash(spectoflow deliver *)') && deliver.includes('Bash(spectoflow env *)'));
  assert.ok(!allowed(claudeParts({ profile: 'build' })).some((x) => /spectoflow (deliver|env)/.test(x)), 'delivering is the deliver profile\'s');
});

test('read: still reads only — no spectoflow command, no git that writes', () => {
  const parts = claudeParts({ profile: 'read' });
  assert.deepStrictEqual(allowed(parts).filter((x) => !permissions.VERSION_PROBES.includes(x.slice(5, -1))), ['Bash(git diff *)', 'Bash(git log *)', 'Bash(git status *)', 'Bash(git show *)']); // the version probes (D101) are the only other thing
});

test('a remote caller\'s agent gets the CLI, but not the commands that install a module', () => {
  const allow = allowed(claudeParts({ remote: true }));
  assert.ok(allow.includes('Bash(spectoflow next *)') && allow.includes('Bash(spectoflow flow *)'));
  for (const c of ['add', 'modules', 'workflow']) assert.ok(!allow.includes(`Bash(spectoflow ${c} *)`), c);
});

test('a project with Python files gets the test runners of Python even with no manifest; a project without keeps them out', () => {
  const py = tmpDir('stf-ctx-py-');
  fs.mkdirSync(path.join(py, 'app')); fs.writeFileSync(path.join(py, 'app', 'main.py'), 'print(1)\n');
  const cmds = permissions.stackCommands(py);
  assert.ok(cmds.includes('python3 -m unittest') && cmds.includes('python3 -m venv') && cmds.includes('.venv/bin/pytest'));
  const allow = allowed(claudeParts({ root: py }));
  assert.ok(allow.includes('Bash(python3 -m unittest *)') && allow.includes('Bash(.venv/bin/pip install -r requirements.txt *)'));
  assert.ok(!allow.includes('Bash(pip install -r requirements.txt *)'), 'a pip of the whole machine is the deliver profile\'s');
  assert.ok(allowed(claudeParts({ root: py, profile: 'deliver' })).includes('Bash(pip install -r requirements.txt *)'));
  // markers count without a .py file; a node-only project and an empty one get nothing; node_modules is not walked
  const marker = tmpDir('stf-ctx-pm-'); fs.writeFileSync(path.join(marker, 'pyproject.toml'), '[project]\nname="x"\n');
  assert.ok(permissions.detectStacks(marker).has('python'));
  const node = tmpDir('stf-ctx-node-'); fs.writeFileSync(path.join(node, 'package.json'), '{}'); fs.mkdirSync(path.join(node, 'node_modules', 'x'), { recursive: true }); fs.writeFileSync(path.join(node, 'node_modules', 'x', 'tool.py'), '');
  assert.deepStrictEqual(permissions.stackCommands(node), []);
  assert.deepStrictEqual(permissions.stackCommands(tmpDir('stf-ctx-empty-')), []);
  assert.ok(!allowed(claudeParts({ root: node })).some((x) => /python3? -m unittest/.test(x)));
});

// ---- lean runs ------------------------------------------------------------------------------------------------------------------------

function withClaudeConfig(files, fn) {
  const dir = tmpDir('stf-ctx-cc-');
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try { return fn(dir); } finally { if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev; }
}
const lean = (o = {}) => permissions.leanArgs({ root: o.root || os.tmpdir(), cwd: o.cwd, agent: o.agent || 'claude', command: o.command || known.runner, cfg: o.cfg || {}, env: { ...process.env } });

test('lean: only the project\'s setup — user settings out, MCP servers limited to .mcp.json and the second brain; it ends on a flag', () => withClaudeConfig({ 'settings.json': { theme: 'dark', env: { DISABLE_TELEMETRY: '1' } } }, () => {
  const root = tmpDir('stf-ctx-lean-'); fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp'] } } }));
  const r = lean({ root });
  assert.deepStrictEqual(r.args, ['--setting-sources', 'project,local', '--mcp-config', path.join(root, '.mcp.json'), '--strict-mcp-config']);
  assert.deepStrictEqual(r.info, { sources: true, mcp: ['.mcp.json'] });
  assert.strictEqual(r.args.at(-1), '--strict-mcp-config', '--mcp-config takes several values: a flag must follow it');
  // no project servers: strict still keeps the person's global servers out
  assert.deepStrictEqual(lean({ root: tmpDir('stf-ctx-lean2-') }).args, ['--setting-sources', 'project,local', '--strict-mcp-config']);
  // an unreadable .mcp.json is ignored; the followed worktree's own file wins over the checkout's
  const bad = tmpDir('stf-ctx-lean3-'); fs.writeFileSync(path.join(bad, '.mcp.json'), '{ nope');
  assert.ok(!lean({ root: bad }).args.includes('--mcp-config'));
  assert.ok(lean({ root, cwd: bad }).args.includes(path.join(root, '.mcp.json')), 'a broken file in the working folder falls back to the project\'s');
}));

test('lean: the second brain keeps working — spectoflow\'s own MCP server is added when `brain setup` registered it', () => withClaudeConfig({ '.claude.json': { mcpServers: { spectoflow: { command: 'spectoflow', args: ['mcp'] } } } }, () => {
  const r = lean();
  assert.deepStrictEqual(r.info.mcp, ['spectoflow']);
  const inline = r.args[r.args.indexOf('--mcp-config') + 1];
  const spec = JSON.parse(inline).mcpServers.spectoflow;
  assert.ok(spec.command && Array.isArray(spec.args) && spec.args.at(-1) === 'mcp');
}));

test('lean: not applied when the login lives in the person\'s user settings (only the MCP part is), nor to a custom command, another agent, or leanRuns:false', () => {
  withClaudeConfig({ 'settings.json': { apiKeyHelper: '/usr/local/bin/key.sh' } }, () => assert.deepStrictEqual(lean().args, ['--strict-mcp-config']));
  withClaudeConfig({ 'settings.json': { env: { CLAUDE_CODE_USE_BEDROCK: '1' } } }, () => assert.ok(!lean().args.includes('--setting-sources')));
  withClaudeConfig({ 'settings.json': { env: { ANTHROPIC_BASE_URL: 'https://proxy.example' } } }, () => assert.ok(!lean().args.includes('--setting-sources')));
  withClaudeConfig({}, () => {
    assert.strictEqual(lean({ cfg: { leanRuns: false } }), null);
    assert.strictEqual(lean({ command: 'claude -p --my-flag' }), null);
    assert.strictEqual(lean({ agent: 'codex', command: adapters.knownAgents().find((a) => a.id === 'codex').runner }), null);
  });
});

// ---- project state + recap (pure) -----------------------------------------------------------------------------------------------------

test('summarize: compact, says where the work is, the run, the tasks, the delivery; the hash ignores the clock', () => {
  const input = {
    followed: { branch: 'worktree-carnet-prets', ahead: 3, dirty: true, working: false },
    run: { status: 'awaiting_approval', done: 2, total: 7, step: 'Plan', stepState: 'awaiting_approval', waiting: { name: 'Plan', kind: 'approval' } },
    tasks: { total: 9, todo: 1, in_progress: 1, to_validate: 7, blocked: 0, done: 0 },
    delivery: { ok: true, at: new Date(Date.now() - 3 * 3600e3).toISOString(), env: 'local' },
  };
  const a = projectState.summarize(input);
  assert.ok(a.text.length <= projectState.MAX_CHARS, `${a.text.length} chars`);
  assert.match(a.text, /^\[Project state/);
  assert.match(a.text, /agent's own copy \(branch worktree-carnet-prets\): 3 commits not brought into the project yet, unsaved changes/);
  assert.match(a.text, /Flow run awaiting_approval \(2\/7 steps done\)/);
  assert.match(a.text, /waiting for the user: "Plan" \(approval\)/);
  assert.match(a.text, /Tasks \(9\): 7 to validate, 1 in progress, 1 to do\./);
  assert.match(a.text, /Last delivery: ok \(local\), 3 h ago\./);
  const later = projectState.summarize(input, { now: Date.now() + 40 * 60e3 });
  assert.notStrictEqual(later.text, a.text);
  assert.strictEqual(later.hash, a.hash, 'the same project is the same state');
  assert.notStrictEqual(projectState.summarize({ ...input, tasks: { ...input.tasks, to_validate: 6, done: 1 } }).hash, a.hash);
  const empty = projectState.summarize({ followed: null, run: null, tasks: null, delivery: null });
  assert.match(empty.text, /No flow run yet\. No tasks yet\./);
  assert.ok(projectState.summarize({ followed: { branch: 'x'.repeat(5000), ahead: 1 }, run: { status: 'running', done: 0, total: 3, step: 'y'.repeat(900), stepState: 'running' }, tasks: null, delivery: null }).text.length <= projectState.MAX_CHARS);
  assert.strictEqual(projectState.summarize(null).text, '');
});

test('handoff: the last six exchanges, newest kept, oldest first, bounded; nothing but chat counts', () => {
  const m = [];
  for (let i = 1; i <= 9; i++) {
    m.push({ role: 'user', kind: 'message', text: `question ${i}` });
    m.push({ role: 'claude', kind: 'status', text: 'finished (exit 0)' });
    m.push({ role: 'claude', kind: 'agent-text', text: `answer ${i}` });
  }
  m.push({ role: 'agent', kind: 'question', text: 'Which database?' });
  const h = projectState.handoff(m);
  assert.match(h, /^\[Earlier in this chat/);
  assert.ok(!/question [123]\b/.test(h), 'only the last six');
  assert.ok(h.indexOf('question 4') < h.indexOf('question 9') && /User: question 9\nYou: answer 9 \(asked: Which database\?\)/.test(h));
  assert.ok(!/finished \(exit 0\)/.test(h), 'status lines are not the conversation');
  assert.ok(h.length <= projectState.HANDOFF_MAX_CHARS + 200);
  const long = projectState.handoff([{ role: 'user', kind: 'message', text: 'a'.repeat(9000) }, { role: 'claude', kind: 'agent-text', text: 'b'.repeat(9000) }]);
  assert.ok(long.length <= projectState.HANDOFF_MAX_CHARS + 200);
  assert.strictEqual(projectState.handoff([]), '');
  assert.strictEqual(projectState.handoff([{ role: 'claude', kind: 'status', text: 'x' }]), '');
});

test('agentText: one message per run, the END of a long answer, never more than 8 KB', () => {
  assert.strictEqual(runner.agentText(['hello', '', '', '', 'world']), 'hello\n\nworld');
  const t = runner.agentText(Array.from({ length: 2000 }, (_, i) => `line ${i}`));
  assert.ok(t.length <= runner.AGENT_TEXT_MAX && t.startsWith('…') && t.endsWith('line 1999'));
  assert.ok(runner.SESSION_LOST_RE.test('No conversation found with session ID: abc') && !runner.SESSION_LOST_RE.test('the session was fine'));
});

// ---- through the runner and the ops ---------------------------------------------------------------------------------------------------

const waitFor = async (fn, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 25)); } };
const ctx = () => ({ emit() {}, remote: false });
const idle = (root) => !runner.isRunning(root, 'chat');
async function withFake(mode, fn) {
  const bin = tmpDir('stf-ctx-bin-');
  const log = path.join(bin, 'argv.jsonl');
  const shim = path.join(bin, 'claude');
  fs.writeFileSync(shim, `#!/usr/bin/env node\nrequire(${JSON.stringify(FAKE)});\n`);
  fs.chmodSync(shim, 0o755);
  const prev = { PATH: process.env.PATH, STF_FAKE: process.env.STF_FAKE, STF_ARGV_LOG: process.env.STF_ARGV_LOG, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  process.env.PATH = bin + path.delimiter + prev.PATH; process.env.STF_FAKE = mode; process.env.STF_ARGV_LOG = log; process.env.CLAUDE_CONFIG_DIR = tmpDir('stf-ctx-cfg-');
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  try { return await fn(calls); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
function plainProject(cfg = {}) {
  const d = tmpDir('stf-ctx-proj-');
  fs.mkdirSync(path.join(d, '.spectoflow'));
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ agent: 'claude', mode: 'semi', ...cfg }));
  return d;
}
const runs = (root) => store.readRuntime(root).agents.length;

test('a run that FAILED keeps its session: the next message resumes it; a session the agent cannot find is dropped and the next one gets a recap', () => withFake('fail', async (calls) => {
  const root = plainProject();
  await ops['run.start'](root, { prompt: 'build the login page' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 1 && store.readRuntime(root).agents[0].status === 'failed', 'the failed run');
  assert.strictEqual(store.readRuntime(root).sessions.chat.id, 'fake-session-0001', 'a failed run leaves a session that is still good');
  await ops['run.start'](root, { prompt: 'go on' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 2, 'the second run');
  assert.ok(calls()[1].argv.includes('--resume'), 'resumed');
  assert.ok(!/Earlier in this chat/.test(calls()[1].argv.at(-1)), 'no recap when the session continues');
}));

test('a lost session is dropped, and a fresh run is handed the last exchanges (the agent\'s own words included)', () => withFake('lost', async (calls) => {
  const root = plainProject();
  await ops['run.start'](root, { prompt: 'I want a recipe app' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 1, 'the first run');
  const mem = store.readRuntime(root).messages.filter((m) => m.kind === 'agent-text');
  assert.strictEqual(mem.length, 1); assert.match(mem[0].text, /all good/);
  await ops['run.start'](root, { prompt: 'add tags' }, ctx()); // resumes → "No conversation found"
  await waitFor(() => idle(root) && runs(root) === 2 && store.readRuntime(root).agents[1].status === 'failed', 'the lost resume');
  assert.ok(calls()[1].argv.includes('--resume'));
  assert.ok(!(store.readRuntime(root).sessions || {}).chat, 'the session that does not exist is forgotten');
  await ops['run.start'](root, { prompt: 'try again' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 3, 'the fresh run');
  const third = calls()[2].argv;
  assert.ok(!third.includes('--resume'));
  const prompt = third.at(-1);
  assert.match(prompt, /\[Earlier in this chat/);
  assert.match(prompt, /User: I want a recipe app\nYou: .*all good/);
  assert.match(prompt, /User: add tags/);
  assert.match(prompt, /\[Project state/);
  assert.match(prompt, /Asking the user:/);
}));

test('the state is told on the first prompt of a session and again only when it changed', () => withFake('plain', async (calls) => {
  const root = plainProject();
  fs.mkdirSync(path.join(root, 'plans'));
  fs.writeFileSync(path.join(root, 'plans', 'app.md'), '# Plan\n\n## Build\n\n- [ ] T-001 First @dev\n- [ ] T-002 Second @dev\n');
  await ops['run.start'](root, { prompt: 'where are we?' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 1, 'run 1');
  assert.match(calls()[0].argv.at(-1), /\[Project state[^\]]*\] No flow run yet\. Tasks \(2\): 2 to do\./);
  await ops['run.start'](root, { prompt: 'and now?' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 2, 'run 2');
  assert.ok(!/Project state/.test(calls()[1].argv.at(-1)), 'unchanged: not repeated');
  fs.writeFileSync(path.join(root, 'plans', 'app.md'), '# Plan\n\n## Build\n\n- [ ] T-001 First @dev %to_validate\n- [ ] T-002 Second @dev\n');
  await ops['run.start'](root, { prompt: 'and now?' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 3, 'run 3');
  assert.match(calls()[2].argv.at(-1), /Tasks \(2\): 1 to validate, 1 to do\./);
}));

test('startRun: lean arguments sit before the profile arguments, the prompt stays last; leanRuns:false restores the plain command', () => withFake('plain', async (calls) => {
  const root = plainProject();
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: {} }));
  await ops['run.start'](root, { prompt: 'hello' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 1, 'run 1');
  const a = calls()[0].argv;
  assert.deepStrictEqual(a.slice(0, 2), ['--setting-sources', 'project,local']);
  assert.ok(a.indexOf('--strict-mcp-config') > a.indexOf('--mcp-config') && a.indexOf('--strict-mcp-config') < a.indexOf('--allowedTools'));
  assert.deepStrictEqual(a.slice(-3, -1).concat(a.at(-1).startsWith('hello') ? ['hello'] : []), ['--permission-mode', 'acceptEdits', 'hello']);
  assert.deepStrictEqual(store.readRuntime(root).agents[0].lean, { sources: true, mcp: ['.mcp.json'] });
  const off = plainProject({ leanRuns: false });
  await ops['run.start'](off, { prompt: 'hello' }, ctx());
  await waitFor(() => idle(off) && runs(off) === 1, 'run off');
  const b = calls()[1].argv;
  assert.ok(!b.includes('--setting-sources') && !b.includes('--strict-mcp-config'));
  assert.strictEqual(store.readRuntime(off).agents[0].lean, undefined);
}));

// The agent's own worktree (D94), made the way Claude Code makes one.
function followedProject() {
  const top = fs.realpathSync(tmpDir('stf-ctx-follow-'));
  git(top, 'init', '-q', '-b', 'main'); git(top, 'config', 'user.email', 'dev@example.com'); git(top, 'config', 'user.name', 'Dev');
  fs.writeFileSync(path.join(top, 'package.json'), '{"scripts":{"test":"node --test"}}\n');
  const r = spawnSync(process.execPath, [BIN, 'init', top, '--agent=claude'], { encoding: 'utf8', env: { ...process.env } });
  assert.strictEqual(r.status, 0, r.stderr + r.stdout);
  git(top, 'add', 'package.json'); git(top, 'commit', '-q', '-m', 'package.json');
  const wt = path.join(top, '.claude', 'worktrees', 'work');
  git(top, 'worktree', 'add', '-q', '-b', 'worktree-work', wt, 'HEAD');
  fs.mkdirSync(path.join(wt, 'plans'), { recursive: true }); fs.mkdirSync(path.join(wt, 'specs'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'plans', 'app.md'), '# Plan\n\n## Build\n\n- [ ] T-001 First @dev %to_validate\n- [ ] T-002 Second @dev %to_validate\n- [ ] T-003 Third @dev\n');
  fs.writeFileSync(path.join(wt, 'specs', 'app.md'), '# The app\n');
  git(wt, 'add', '-A'); git(wt, 'commit', '-q', '-m', 'build the app');
  allowRunners(top);
  return { top, wt };
}

test('a chat run happens in the agent\'s own worktree when the dashboard follows it, and is told what the Board shows', () => withFake('plain', async (calls) => {
  const { top, wt } = followedProject();
  follow.forget(top);
  assert.ok(follow.resolve(top, { fresh: true }).active, 'followed');
  await ops['run.start'](top, { prompt: 'où en est on ?' }, ctx());
  await waitFor(() => idle(top) && runs(top) === 1, 'the run');
  const c = calls()[0];
  assert.strictEqual(fs.realpathSync(c.cwd), fs.realpathSync(wt), 'the agent runs where the work is');
  assert.match(c.argv.at(-1), /agent's own copy \(branch worktree-work\): 1 commit not brought into the project yet/);
  assert.match(c.argv.at(-1), /Tasks \(3\): 2 to validate, 1 to do\./);
  const sess = store.readRuntime(top).sessions.chat;
  assert.strictEqual(fs.realpathSync(sess.cwd), fs.realpathSync(wt), 'the session belongs to that folder');
  // the next message resumes it there; a session of the checkout is not resumed in the worktree (and the other way round)
  await ops['run.start'](top, { prompt: 'and the first task?' }, ctx());
  await waitFor(() => idle(top) && runs(top) === 2, 'run 2');
  assert.ok(calls()[1].argv.includes('--resume') && fs.realpathSync(calls()[1].cwd) === fs.realpathSync(wt));
  assert.strictEqual(runner.resumeFor(top, { agent: 'claude', session: { ...sess, cwd: top }, cwd: wt }), null);
  assert.ok(runner.resumeFor(top, { agent: 'claude', session: sess, cwd: wt }));
}));

test('with nothing to follow the chat runs in the project, as before', () => withFake('plain', async (calls) => {
  const root = plainProject();
  await ops['run.start'](root, { prompt: 'hi' }, ctx());
  await waitFor(() => idle(root) && runs(root) === 1, 'the run');
  assert.strictEqual(fs.realpathSync(calls()[0].cwd), fs.realpathSync(root));
}));

// ---- the words `next` hands the agent --------------------------------------------------------------------------------------------------

test('on the dashboard surface `next` does not tell the agent to run flow approve (its profile denies it): the person clicks Approve', async () => {
  const d = tmpDir('stf-ctx-flow-');
  fs.mkdirSync(path.join(d, 'src')); fs.writeFileSync(path.join(d, 'src', 'index.js'), '');
  const r = spawnSync('node', [BIN, 'init', d, '--profile=full', '--agent=claude'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const cp = path.join(d, '.spectoflow', 'config.json'); fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), mode: 'semi' }));
  const sf = async (...args) => { const lines = []; const code = await flowCli.main(args, { cwd: d, out: (l) => lines.push(l) }); return { code, out: lines.join('\n') }; };
  const prev = process.env.SPECTOFLOW_DASHBOARD_RUN;
  process.env.SPECTOFLOW_DASHBOARD_RUN = '1';
  try {
    await sf('next', '--json', '--request', 'a new billing feature', '--facts', 'size=major,type=new', '--from', 'plan');
    const text = await sf('next');
    assert.match(text.out, /Approve button on the dashboard/);
    assert.ok(!/if they agree run: spectoflow flow approve/.test(text.out));
    const refused = await sf('done', 'plan', '--summary', 'x');
    assert.match(refused.out, /Approve button on the dashboard \(flow approve is not available to you in a dashboard run\)/);
  } finally { if (prev === undefined) delete process.env.SPECTOFLOW_DASHBOARD_RUN; else process.env.SPECTOFLOW_DASHBOARD_RUN = prev; }
});
