#!/usr/bin/env node
'use strict';
/*
 * Reference scenarios against a real agent CLI — manual or nightly, NEVER part of `npm test` (it spends money).
 *
 *   node eval/run.js --agent=claude|codex --scenario=<id>|all [--keep]
 *     [--permission-mode=acceptEdits] [--user-settings] [--out=<dir>]
 *
 * For each scenario: copy the fixture (or an empty directory) to a temp dir, `spectoflow init` it, then loop —
 * run the agent headless with the scenario prompt; when its output ends with a question, a simulated user (the
 * same agent CLI in a fresh one-shot process, persona + question, no tools) answers; the answer goes back to the
 * agent (session resume, or the transcript when a session id is unavailable). Stops on no question, too many
 * questions, or the timeout; then eval/score.js scores the project. See eval/README.md.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const agentOutput = require('../lib/agent-output');
const { AGENTS } = require('./agents');
const score = require('./score');

const ROOT = path.resolve(__dirname, '..');
const SCENARIOS = path.join(__dirname, 'scenarios');
const FIXTURES = path.join(__dirname, 'fixtures');
const BIN = path.join(ROOT, 'bin', 'spectoflow.js');

// ---- args ----------------------------------------------------------------------------------------------
function parseArgs(argv) {
  const o = { agent: null, scenario: 'all', keep: false, userSettings: false, permissionMode: 'acceptEdits', out: path.join(__dirname, 'results') };
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) throw new Error(`Unexpected argument: ${a}`);
    const [, k, v] = m;
    if (k === 'agent') o.agent = v;
    else if (k === 'scenario') o.scenario = v;
    else if (k === 'keep') o.keep = true;
    else if (k === 'user-settings') o.userSettings = true;
    else if (k === 'permission-mode') o.permissionMode = v;
    else if (k === 'out') o.out = path.resolve(v);
    else throw new Error(`Unknown option --${k}`);
  }
  if (!o.agent || !AGENTS[o.agent]) throw new Error(`--agent must be one of: ${Object.keys(AGENTS).filter((a) => a !== 'mock').join(', ')}`);
  return o;
}

function loadScenarios(which) {
  const all = fs.readdirSync(SCENARIOS).filter((f) => f.endsWith('.json')).sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(SCENARIOS, f), 'utf8')));
  if (which === 'all') return all;
  const pick = all.filter((s) => s.id === which);
  if (!pick.length) throw new Error(`Unknown scenario "${which}". Available: ${all.map((s) => s.id).join(', ')}`);
  return pick;
}

// ---- processes -----------------------------------------------------------------------------------------
function runProcess(bin, args, { cwd, input, timeoutMs }) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const done = (code) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }); };
    let child;
    try { child = spawn(bin, args, { cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve({ code: 127, stdout: '', stderr: e.message, timedOut: false }); }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch (_) { /* gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += e.message; done(127); });
    child.on('close', (code) => done(code));
    try { child.stdin.end(input || ''); } catch (_) { /* child already gone */ }
  });
}

function command(agent, args) { return { bin: agent.bin, args: [...(agent.prefix || []), ...args] }; }

// ---- project files -------------------------------------------------------------------------------------
const SKIP_DIRS = new Set(['node_modules', '.git', '.spectoflow']);
function snapshot(dir) {
  const out = {};
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name) || e.name === '.mock-state.json') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile()) out[r] = crypto.createHash('sha1').update(fs.readFileSync(path.join(d, e.name))).digest('hex');
    }
  })(dir, '');
  return out;
}
const changedBetween = (before, after) => Object.keys(after).filter((f) => before[f] !== after[f]).concat(Object.keys(before).filter((f) => !(f in after)));

// The markdown the agent produced to capture the request: specs and plans (honouring the project's own
// directories) plus the project memory.
function readSpecText(dir) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(dir, '.spectoflow', 'config.json'), 'utf8')); } catch (_) { /* no config */ }
  const dirs = new Set(['specs', 'plans', cfg.specsDir, cfg.plansDir].filter(Boolean));
  const chunks = [];
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.md$/i.test(e.name)) chunks.push(fs.readFileSync(p, 'utf8'));
    }
  };
  for (const d of dirs) walk(path.join(dir, d));
  try { chunks.push(fs.readFileSync(path.join(dir, '.spectoflow', 'memory.md'), 'utf8')); } catch (_) { /* none yet */ }
  return chunks.join('\n\n');
}

function runTests(dir, scenario) {
  let cmd = scenario.testCommand;
  if (!cmd) {
    try { if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts.test) cmd = ['npm', 'test', '--silent']; } catch (_) { /* no tests */ }
  }
  if (!cmd) return { ran: false };
  // NODE_TEST_CONTEXT is set when this harness itself runs under `node --test`: left in, the fixture's own
  // `node --test` would run as a child of ours and report success whatever happens.
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: dir, encoding: 'utf8', timeout: 120000, env });
  return { ran: true, code: r.status == null ? 1 : r.status, output: ((r.stdout || '') + (r.stderr || '')).slice(-2000) };
}

// ---- prompts -------------------------------------------------------------------------------------------
function simulatedUserPrompt(scenario, turns, question) {
  const p = scenario.persona || {};
  const history = turns.filter((t) => t.answer != null)
    .map((t) => `Assistant asked: ${score.extractQuestion(t.agentText)}\nYou answered: ${t.answer}`).join('\n\n');
  return [
    'You are role-playing a person (the USER) who is talking to an AI software assistant. Stay in character.',
    `Who you are: ${p.summary || 'a person with a need and little technical background'}`,
    'What you know and want (these are the only facts you have):',
    ...(p.facts || []).map((f) => `- ${f}`),
    `How you answer: ${p.style || 'briefly (one to three sentences), in plain everyday language'}.`,
    'Rules: answer ONLY as the user. Never write code, files or lists of requirements. Never mention that you are simulated. '
      + 'If the question is about something your facts do not cover, say you have no preference and let the assistant decide — do not invent firm requirements. '
      + 'If the assistant offers options, pick the one most consistent with your facts. Stay consistent with what you already said.',
    history ? `\nConversation so far:\n${history}` : '',
    `\nThe assistant now asks:\n${question}`,
    '\nReply with the user\'s answer only.',
  ].filter((x) => x !== '').join('\n');
}

function transcriptPrompt(scenario, turns, answer) {
  const past = turns.filter((t) => t.answer != null).map((t) => `Assistant: ${t.agentText.trim()}\nUser: ${t.answer}`);
  return `${scenario.prompt}\n\n(Conversation so far — continue from here.)\n\n${past.join('\n\n')}\n\nUser: ${answer}`;
}

// ---- one scenario --------------------------------------------------------------------------------------
async function runScenario(scenario, opts) {
  const agent = AGENTS[opts.agent];
  const started = Date.now();
  const deadline = started + (scenario.timeoutSec || 900) * 1000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `spectoflow-eval-${scenario.id}-`));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectoflow-eval-user-'));
  if (scenario.fixture) fs.cpSync(path.join(FIXTURES, scenario.fixture), dir, { recursive: true });
  const init = spawnSync(process.execPath, [BIN, 'init', dir, `--agent=${opts.agent === 'mock' ? 'claude' : opts.agent}`], { encoding: 'utf8' });
  if (init.status !== 0) throw new Error('spectoflow init failed: ' + (init.stderr || init.stdout));
  const before = snapshot(dir);

  const turns = [], simUsage = [], notes = [];
  let prompt = scenario.prompt, sessionId = null, stop = 'done', asked = 0;
  const maxQ = scenario.maxQuestions == null ? Infinity : scenario.maxQuestions;
  const forced = scenario.persona && scenario.persona.forcedAnswers || {};

  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) { stop = 'timeout'; break; }
    const c = command(agent, agent.turn({ sessionId, permissionMode: opts.permissionMode, userSettings: opts.userSettings }));
    const r = await runProcess(c.bin, c.args, { cwd: dir, input: prompt, timeoutMs: Math.min(left, 600000) });
    const parsed = agentOutput.parseAll(agent.output, r.stdout);
    let text = parsed.text;
    if (!text.trim() && r.code !== 0) text = `[agent exited ${r.code}] ${(r.stderr || '').trim().slice(-500)}`;
    if (parsed.sessionId) sessionId = parsed.sessionId;
    const turn = { agentText: text, usage: parsed.usage, question: false, answer: null };
    turns.push(turn);
    if (r.timedOut) { stop = 'timeout'; break; }
    if (r.code !== 0 && !parsed.text.trim()) { stop = 'agent-error'; notes.push(text); break; }
    turn.question = score.endsWithQuestion(text);
    if (!turn.question) break;
    asked++;
    if (asked > maxQ) { stop = 'max-questions'; break; }

    let answer;
    const f = forced[String(asked)];
    if (f) {
      answer = typeof f === 'string' ? f : f.answer;
      turn.forced = true;
      if (typeof f === 'object' && f.contradiction) turn.contradiction = true;
    } else {
      const sc = command(agent, agent.sim({ cwd: emptyDir }));
      const sr = await runProcess(sc.bin, sc.args, { cwd: emptyDir, input: simulatedUserPrompt(scenario, turns, score.extractQuestion(text)), timeoutMs: 180000 });
      const sp = agentOutput.parseAll(agent.output, sr.stdout);
      if (sp.usage) simUsage.push(sp.usage);
      answer = sp.text.trim();
      if (!answer) { answer = "I don't know, you decide."; notes.push('the simulated user returned nothing; used a default answer'); }
    }
    turn.answer = answer;
    prompt = sessionId ? answer : transcriptPrompt(scenario, turns, answer);
    if (!sessionId) notes.push('no session id: re-sending the transcript');
  }

  const wallMs = Date.now() - started;
  const tests = runTests(dir, scenario);
  const changedPaths = changedBetween(before, snapshot(dir));
  const result = score.scoreRun({ scenario, turns, specText: readSpecText(dir), changedPaths, tests, stop, wallMs, simUsage });
  result.agent = opts.agent;
  result.date = new Date().toISOString();
  result.changedPaths = changedPaths;
  result.notes = notes;
  result.testOutput = tests.output || null;
  result.turns = turns.map((t) => ({ question: t.question, forced: !!t.forced, contradiction: !!t.contradiction, answer: t.answer, usage: t.usage, agentText: t.agentText.slice(0, 4000) }));
  result.projectDir = opts.keep ? dir : null;
  if (!opts.keep) { fs.rmSync(dir, { recursive: true, force: true }); }
  fs.rmSync(emptyDir, { recursive: true, force: true });
  return result;
}

function resultPath(outDir, r) {
  const stamp = r.date.slice(0, 19).replace(/:/g, '-');
  return path.join(outDir, `${stamp}-${r.agent}-${r.scenario}.json`);
}

async function main(argv) {
  const opts = parseArgs(argv);
  const scenarios = loadScenarios(opts.scenario);
  fs.mkdirSync(opts.out, { recursive: true });
  const results = [];
  for (const s of scenarios) {
    process.stderr.write(`> ${opts.agent} / ${s.id} ...\n`);
    let r;
    try { r = await runScenario(s, opts); }
    catch (e) { process.stderr.write(`  failed to run: ${e.message}\n`); continue; }
    fs.writeFileSync(resultPath(opts.out, r), JSON.stringify(r, null, 2) + '\n');
    if (r.projectDir) process.stderr.write(`  project kept: ${r.projectDir}\n`);
    for (const c of r.checks) if (!c.pass) process.stderr.write(`  x ${c.name}: ${c.detail}\n`);
    results.push(r);
  }
  if (results.length) console.log('\n' + score.formatTable(results));
  process.exitCode = results.length && results.every((r) => r.pass) ? 0 : 1;
  return results;
}

module.exports = { parseArgs, loadScenarios, runScenario, resultPath, snapshot, readSpecText, simulatedUserPrompt, transcriptPrompt, main };

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(2); });
