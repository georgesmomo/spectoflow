'use strict';
/*
 * The dashboard's operations — one pure function per action, (root, args, ctx) → result, with no
 * HTTP in sight. handlers.js maps HTTP routes onto this table; the online dashboard (sub-project C)
 * will map WebSocket messages onto the very same table. ctx.emit broadcasts SSE events to every
 * client of this project; ops call it themselves after a successful mutation so any caller gets
 * the same live behaviour. Errors are OpError(status, message) — the transport turns status into
 * its own vocabulary (HTTP status code today).
 */
const fs = require('fs');
const path = require('path');
const store = require('../store');
const tasksLib = require('../tasks');
const validateLib = require('../validate');
const files = require('./files');
const { startRun, stopRuns, isRunning, resumeFor, agentFor } = require('./runner');
const { runSummarize } = require('./summarize');
const { runMeetingGenerate, todayLocal } = require('./meeting');
const orchestrator = require('./orchestrator');
const adapters = require('../adapters');
const detect = require('../detect');
const brain = require('../brain');
const projectMemory = require('../project-memory');
const projectCard = require('../project-card');
const brainSetup = require('../brain-setup');
const globalConfig = require('../global-config');
const prefs = require('../prefs');
const workflowDetect = require('../workflow-detect');
const runnerTrust = require('../runner-trust');
const isolation = require('./isolation');
const worktree = require('../worktree');
const follow = require('../follow');
const projectState = require('./project-state');
const flow = require('../flow');
const modulesLib = require('../modules');
const MODULES_DIR = path.join(__dirname, '..', '..', 'templates');
const moduleLabel = (root, name) => (modulesLib.list(root, MODULES_DIR).modules.find((m) => m.name === name) || {}).label || name;
// What a step switched on does for work already done (D97d, lib/flow/catchup.js): { catchUp: { step, mode: 'in-run' | 'next-turn' | 'next-request' } } or nothing.
const catchUpOf = (root, name) => { try { const c = require('../flow/catchup').info(root, name); return c ? { catchUp: c } : {}; } catch { return {}; } };
const deliver = require('../deliver');
const environments = require('../environments');
const askLib = require('../ask');
const askLedger = require('../ask-ledger');
const terminalAsk = require('../terminal-ask');
const costs = require('../costs');
const terminalUsage = require('../terminal-usage');
const nav = require('../nav');
const agentAccounts = require('../agent-accounts');
const teamRepo = require('../team-repo');
const runnerHost = require('../runner-host');
const budgetLib = require('../budget');
const policyLib = require('../policy');
const sandbox = require('../sandbox');
const modelsLib = require('../models');
const runCommand = require('./run-command');
const connectionsLib = require('../connections');

const PKG_VERSION = require('../../package.json').version;

class OpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => { throw new OpError(400, msg); };
const notFound = (msg) => { throw new OpError(404, msg); };
const text = (v, msg) => { if (!v || !String(v).trim()) bad(msg); return String(v).trim(); };

function frameworkVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, '.spectoflow', '.manifest.json'), 'utf8')).version || PKG_VERSION; } catch { return PKG_VERSION; }
}
function findPlanFileForTask(root, id) {
  for (const pl of store.readPlans(root)) for (const ph of pl.phases) if (ph.tasks.find((t) => t.id === id)) return pl.file;
  return null;
}
function readAgentFile(root, rel) {
  const base = path.join(root, '.spectoflow');
  const aDir = path.join(base, 'agents'), sDir = path.join(base, 'skills');
  const abs = path.resolve(base, rel || '');
  const okDir = abs.startsWith(aDir + path.sep) || abs.startsWith(sDir + path.sep);
  if (!okDir || !abs.endsWith('.md') || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) bad('not an agent/skill file');
  let real; try { real = fs.realpathSync(abs); } catch { real = null; }
  const realA = (() => { try { return fs.realpathSync(aDir); } catch { return aDir; } })();
  const realS = (() => { try { return fs.realpathSync(sDir); } catch { return sDir; } })();
  const okReal = real && (real.startsWith(realA + path.sep) || real.startsWith(realS + path.sep));
  if (!okReal || !real.endsWith('.md') || fs.statSync(real).isDirectory()) bad('not an agent/skill file');
  return { content: fs.readFileSync(real, 'utf8') };
}
// The 6 Kanban column ids, mirroring app.js's STATUS keys exactly (order doesn't matter here — the
// client always re-derives display order from its own STATUS object). Kept as the one server-side
// source of truth for "what's a real column id" — never trust the client's array blindly.
const KANBAN_STATUSES = ['todo', 'in_progress', 'to_validate', 'to_analyze', 'done', 'blocked'];
// The 15 native nav tab ids (Sous-projet C: Task 1 built the mechanism with the original 11; Task 2
// registered 'notes'; Task 3 registers 'meeting' — the Daily meeting tab — into it; D84 adds 'costs'), mirroring
// app.js's ROUTES array exactly — the one server-side source of truth for "what's a real native tab
// id". Which of them a project starts with is lib/nav.js's business.
const NATIVE_TABS = nav.NATIVE_TABS; // lib/nav.js owns the list (the `spectoflow tab` command needs it too, D91)
function writeConfig(root, patch, detectOpts, { remote = false } = {}) {
  const cp = path.join(root, '.spectoflow', 'config.json');
  const cfg = JSON.parse(fs.readFileSync(cp, 'utf8'));
  if (patch.mode && ['autopilot', 'semi', 'manual', 'yolo'].includes(patch.mode)) cfg.mode = patch.mode;
  if (typeof patch.language === 'string' && patch.language.trim()) cfg.language = patch.language.trim();
  if (typeof patch.workflowAutoEnable === 'boolean') cfg.workflowAutoEnable = patch.workflowAutoEnable;
  // How a flow runs (lib/flow/engine.js): the rigor preset, strict = ignore every `when`, how many independent steps run at once.
  if (['prototype', 'product', 'critical'].includes(patch.rigor)) cfg.rigor = patch.rigor;
  if (typeof patch.workflowStrict === 'boolean') cfg.workflowStrict = patch.workflowStrict;
  if (Number.isInteger(patch.flowParallel) && patch.flowParallel >= 1 && patch.flowParallel <= 4) cfg.flowParallel = patch.flowParallel;
  if (tasksLib.validParallel(patch.maxParallelTasks)) cfg.maxParallelTasks = patch.maxParallelTasks; // how many plan tasks are in progress at once (D95b)
  if (typeof patch.memoryAutoAdd === 'boolean') cfg.memoryAutoAdd = patch.memoryAutoAdd;
  // remoteRuns decides whether someone on the other side of the online relay may start agents on this machine.
  // Only the owner, locally, can turn it on: a remote caller's patch never touches it.
  if (typeof patch.remoteRuns === 'boolean' && !remote) cfg.remoteRuns = patch.remoteRuns;
  // Budgets and the sandbox (D87) are governance: set on this machine only — a remote member with settings rights must not be able to
  // lift the ceiling that binds their own runs. Invalid values are an error (a ceiling silently not applied is worse than a refusal).
  // Models (D97a) decide what a run costs: like the budgets, set on this machine only — a remote member must not be able to pick a pricier
  // model for the owner's account. Refused (not silently dropped) so nobody thinks it was saved. Invalid values are an error too.
  if (patch.models !== undefined) {
    if (remote) throw new OpError(403, 'Models are set on the owner\'s machine (Personalize → Models, or spectoflow model set) — not from the online dashboard.');
    const mErr = modelsLib.validate(patch.models);
    if (mErr) bad(mErr);
    const mClean = modelsLib.clean(patch.models);
    if (mClean) cfg.models = mClean; else delete cfg.models;
  }
  if (!remote) {
    if (patch.budgets !== undefined) {
      const err = budgetLib.validate(patch.budgets);
      if (err) bad(err);
      const clean = budgetLib.clean(patch.budgets);
      if (clean) cfg.budgets = clean; else delete cfg.budgets;
    }
    const sbErr = sandbox.validate(patch);
    if (sbErr) bad(sbErr);
    for (const k of ['sandbox', 'sandboxNetwork', 'sandboxAllowDomains', 'sandboxDocker']) {
      if (patch[k] === undefined) continue;
      if (patch[k] === null || (k === 'sandbox' && patch[k] === 'auto') || (k === 'sandboxNetwork' && patch[k] === 'restricted')) delete cfg[k]; else cfg[k] = patch[k];
    }
  }
  // kanbanColumns: reject the whole patch (leave the current value untouched) rather than silently
  // filtering out bad entries — an invalid/unknown status id here means the client sent something it
  // shouldn't have, and a real product-safety rule (never persist zero visible columns) applies too.
  if (Array.isArray(patch.kanbanColumns)) {
    const allKnown = patch.kanbanColumns.every((v) => typeof v === 'string' && KANBAN_STATUSES.includes(v));
    const uniq = [...new Set(patch.kanbanColumns)];
    if (allKnown && uniq.length) cfg.kanbanColumns = uniq;
  }
  if (patch.kanbanPageSize === 10 || patch.kanbanPageSize === 20) cfg.kanbanPageSize = patch.kanbanPageSize;
  // navTabs: same "reject the whole patch" philosophy as kanbanColumns above — plus a stricter safety
  // rule than Kanban's "can't disable the last column": the stored list must always be a COMPLETE
  // reordering/enable-state of the full native tab set (every known id exactly once, never a partial
  // filter), and 'personalize' must always stay enabled — it's the only place the user can ever turn
  // a tab back on, so letting it be disabled would permanently lock them out (short of hand-editing
  // config.json on disk).
  // `navTabs: null` forgets the saved list: the project goes back to the tabs its modules suggest (lib/nav.js).
  if (patch.navTabs === null) delete cfg.navTabs;
  else if (patch.navTabs !== undefined) {
    const arr = patch.navTabs;
    const valid = Array.isArray(arr)
      && arr.every((v) => v && typeof v === 'object' && typeof v.id === 'string' && typeof v.enabled === 'boolean')
      && arr.length === NATIVE_TABS.length
      && new Set(arr.map((v) => v.id)).size === NATIVE_TABS.length
      && arr.every((v) => NATIVE_TABS.includes(v.id));
    const personalizeOk = valid && arr.find((v) => v.id === 'personalize').enabled === true;
    if (personalizeOk) cfg.navTabs = arr.map((v) => ({ id: v.id, enabled: v.enabled }));
  }
  // commands: the dashboard's slash-command macros. Same "reject the whole patch" safety as
  // kanbanColumns/navTabs above — if it isn't an array, or ANY entry is structurally malformed (a
  // trigger that fails the format, or an empty instruction), the stored list is left untouched rather
  // than partially applied. A valid array (including an empty one) replaces it: triggers are deduped
  // case-insensitively (first wins), description/instruction are trimmed and clamped, enabled coerced.
  if (patch.commands !== undefined) {
    const arr = patch.commands;
    // The format regex has no /i flag (the client is expected to normalize to lowercase before
    // sending), but it is tested against the lowercased trigger here rather than the raw one: this
    // still enforces the exact charset/length rule while letting an occasional mixed-case trigger
    // (e.g. a client that didn't normalize) validate and dedupe correctly instead of taking down the
    // whole patch over casing alone. The stored trigger is always the canonical lowercase form.
    const okShape = Array.isArray(arr) && arr.every((c) => c && typeof c === 'object'
      && typeof c.trigger === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(c.trigger.toLowerCase())
      && typeof c.instruction === 'string' && c.instruction.trim().length > 0);
    if (okShape) {
      const seen = new Set(); const out = [];
      for (const c of arr) {
        const lc = c.trigger.toLowerCase();
        if (seen.has(lc)) continue;
        seen.add(lc);
        out.push({
          trigger: lc,
          description: (typeof c.description === 'string' ? c.description.trim() : '').slice(0, 120),
          instruction: c.instruction.trim().slice(0, 4000),
          enabled: c.enabled !== false,
        });
      }
      cfg.commands = out;
    }
  }
  if (typeof patch.agent === 'string' && patch.agent.trim()) {
    const id = patch.agent.trim();
    const known = adapters.knownAgents().find((a) => a.id === id);
    // Never activate an agent whose CLI isn't actually there — it would just fail silently later.
    if (!detect.isAgentInstalled(id, root, detectOpts)) bad(`${known ? known.label : id} isn't installed here (its command wasn't found on PATH). Install it, then try again.`);
    cfg.agent = id;
    if (known && known.runner) { cfg.runners = cfg.runners || {}; if (!cfg.runners[id]) cfg.runners[id] = known.runner; }
  }
  fs.writeFileSync(cp, JSON.stringify(cfg, null, 2) + '\n');
  // Per-viewer preferences (theme, design, last tab, chat, sidebar, board view, expanded phases) are not the
  // project's: they go to the dashboard workspace, not into the committed config.json (lib/prefs.js, D82).
  prefs.write(root, patch);
  return prefs.merge(root, cfg);
}
// Starting an agent from the online dashboard runs code on the owner's machine: off unless the owner enabled it
// locally (config.json -> remoteRuns, never writable through a remote settings call). Local callers always pass.
function requireRunRights(root, ctx) {
  if (!ctx || !ctx.remote) return;
  if (store.readConfig(root).remoteRuns !== true) throw new OpError(403, 'Running agents from the online dashboard is turned off for this project. The owner can enable it on their machine (remoteRuns in .spectoflow/config.json).');
}
// Who started a run from the online dashboard and on which agent account (D85). `ctx.actor` ({userId}) and `ctx.account`
// ({id, kind, agent, secret?}) come from the relay's op frame (hub-server.js execOp) and exist only for a remote caller. Checked
// here too, not trusted blindly: an account is only ever for the agent the project actually runs. The result is handed to
// startRun / the orchestrator, which records the actor and the account's id (never its secret) on each run and puts an API key in
// that one child's environment.
function runIdentity(root, ctx) {
  requireRunRights(root, ctx);
  if (!ctx || !ctx.remote) return {};
  const { actor, account } = ctx;
  if (account) {
    const which = agentFor(store.readConfig(root), undefined, true);
    if (account.agent !== which) throw new OpError(409, `This run was given a ${account.agent} account, but the project runs ${which}.`);
  }
  return { actor: actor || undefined, account: account || undefined, budget: budgetLib.fromOpFrame(ctx) };
}
const localOnly = (ctx) => { if (ctx && ctx.remote) throw new OpError(404, 'Unknown operation.'); };
// The Run button (D98c): a command of the catalog, run on this computer for the person who clicked. Local only, and a browser page's own fetch —
// like the approval of a gate: a speed bump against an agent's `curl`, not a wall (run-command.js says what protects the person and what does not).
const commandOp = async (ctx, fn) => {
  localOnly(ctx);
  if (!ctx.browser) throw new OpError(403, 'This button works from the dashboard page itself. A script — an agent\'s shell included — cannot run a command for you.');
  try { return await fn(runCommand.defaultRunner()); } catch (e) { if (e instanceof runCommand.CommandError) throw new OpError(e.status, e.message); throw e; }
};
// The opposite: an operation only the team server drives (it sends the frame itself — no dashboard route leads here).
const remoteOnly = (ctx) => { if (!ctx || !ctx.remote) throw new OpError(404, 'Unknown operation.'); };
// Delivering from the online dashboard (D86): only to an ssh environment (the machine's own ssh keys carry the deploy), or a
// compose environment on a team runner (a machine dedicated to this); and only when the owner turned remote runs on. The
// environments come from config.json, which an online caller cannot write (files.js EXEC_CONFIG) and which is validated
// field by field (lib/environments.js) before anything is run.
function remoteDeployable(root, envList) {
  const enabled = store.readConfig(root).remoteRuns === true;
  const envs = (envList || []).filter((e) => e.type === 'ssh' || (e.type === 'compose' && runnerHost.isRunner())).map((e) => e.name);
  return { enabled, envs };
}
function requireRemoteDeploy(root, ctx, env) {
  requireRunRights(root, ctx);
  if (env.type === 'ssh' || (env.type === 'compose' && runnerHost.isRunner())) return;
  throw new OpError(403, `"${env.name}" is a ${env.type} environment: it can only be delivered from the online dashboard to an ssh server, or on a team runner. Use the dashboard on that machine, or spectoflow deliver.`);
}
// A repository operation from the server: it carries the credential it just minted (ctx.repo, validated by lib/repo-auth.js),
// needs the owner's remote opt-in like any remote run, and answers git failures as plain errors.
function repoCall(root, ctx) {
  remoteOnly(ctx);
  requireRunRights(root, ctx);
  if (!ctx.repo) bad('This operation needs the repository credential the server sends with it.');
  return ctx.repo;
}
const repoOp = async (fn) => { try { return await fn(); } catch (e) { if (e instanceof teamRepo.RepoError || e instanceof worktree.GitError) throw new OpError(e.status, e.message); throw e; } };
const gitOp = (fn) => { try { return fn(); } catch (e) { if (e instanceof worktree.GitError) { const oe = new OpError(e.status, e.message); if (e.detail) oe.detail = e.detail; throw oe; } throw e; } };
// project.read runs on every change: ask git whether this is a repository at most every 30s.
const gitRepoSeen = new Map();
function gitRepoCached(root) {
  const hit = gitRepoSeen.get(root);
  if (hit && Date.now() - hit.at < 30000) return hit.value;
  const value = worktree.isRepo(root);
  gitRepoSeen.set(root, { at: Date.now(), value });
  return value;
}
// For project.read (D87): the policy's rules in a form a page can list, and what contains a remote / yolo run here.
function policySummary(root) {
  const p = policyLib.load(root);
  return {
    exists: p.exists, errors: p.errors,
    rules: p.rules.map((r) => ({ id: r.id, kind: r.kind, line: r.line, on: r.on, when: r.when, reason: r.reason, paths: r.paths, max: r.max })),
    builtin: policyLib.BUILTIN.map((r) => ({ id: r.id, kind: r.kind, paths: r.paths, reason: r.reason })),
  };
}
function sandboxSummary(root, cfg) {
  const c = store.readConfig(root);
  const which = (c && c.agent) || 'claude';
  const s = sandbox.settings(c);
  const known = adapters.knownAgents().find((a) => a.id === which);
  const registryCmd = !!(known && known.runner && ((c.runners || {})[which] ? adapters.currentRunner(which, c.runners[which]) : known.runner) === known.runner);
  const d = sandbox.decide({ cfg: c, agent: which, remote: true, profile: 'build', projectMode: c.mode, custom: !registryCmd });
  return { setting: s.mode, network: s.network, agent: which, kind: d.kind, available: d.kind !== 'none' && d.ok, reason: d.reason || null, code: d.code || null };
}
const filesResult = (r) => { if (r.error) bad(r.error); return r; };
const changed = (ctx, result) => { ctx.emit({ type: 'change' }); return result; };

// The second brain is the user's own and lives outside every project: never reachable through the
// online relay. relay.js already refuses these ops (absent from its OP_PERMISSIONS); ctx.remote — set
// for ops arriving through the connector, or from another machine on the network — is the second lock. No emit here: the hub
// watches ~/.spectoflow/brain.md and tells local tabs only, whoever wrote it (page, MCP, run line).
function brainOp(ctx, fn) {
  if (ctx && ctx.remote) throw new OpError(404, 'Unknown operation.');
  return storeOp(fn);
}
const storeOp = (fn) => { try { return fn(); } catch (e) { if (e.status && !(e instanceof OpError)) throw new OpError(e.status, e.message); throw e; } };
// The project memory is the project's (.spectoflow/memory.md, committed): gated like any project read/write,
// online included. Only `memory.move` touches the personal brain, so only it is local.
// When the agent works in a git worktree of its own and the dashboard follows it (lib/follow.js, D94), the plans, specs, flow run, memory and files
// are READ there — and a task's status, the memory and the files are WRITTEN there too, so a click lands where the work is. Config, preferences,
// runtime.json and the runs the dashboard itself starts stay in the project's own folder.
const seen = (root) => follow.viewRoot(root);
// Where a chat run works (D97b): the agent's own worktree when the dashboard follows one — what the Board shows is what the chat's agent sees — else the project.
function chatCwd(root) { try { const a = follow.resolve(root).active; return a && a.cwd ? a.cwd : root; } catch { return root; } }
// What a chat run is told besides the request: the protocol note (how to ask), the project's state when it is the first prompt of a session or the state
// changed since the last turn, and a recap of the chat when the session could not be resumed. → { note, state: { hash, at } }
function chatContext(root, rt, { resume, protocol }) {
  let st = { text: '', hash: '' };
  try { st = projectState.summarize(projectState.gather(root)); } catch { /* the request goes ahead without it */ }
  const changed = !resume || !rt.chatState || rt.chatState.hash !== st.hash;
  const parts = [protocol, changed ? st.text : '', resume ? '' : projectState.handoff(rt.messages)];
  return { note: parts.filter(Boolean).join('\n\n'), state: { hash: st.hash, at: new Date().toISOString() } };
}
const memOp = (root, ctx, fn) => { const r = storeOp(() => fn(projectMemory.fileFor(seen(root)))); ctx.emit({ type: 'change' }); return r; };

// The Costs tab's "terminal sessions" (D97c): what was read from this machine's agent transcripts so far (lib/terminal-usage.js) — tokens per day / model /
// agent, no path, no session id, no text, so it may travel with project.read online too. A pass over new transcript lines runs in the background when the
// figures are stale or unfinished, never inside the request, and tells the page when it found something. A remote caller never starts one.
function terminalSection(root, runtime, ctx) {
  try {
    const o = { runtime };
    let t = terminalUsage.read(root, o);
    if (!(ctx && ctx.remote) && terminalUsage.wantsRefresh(root, o)) {
      terminalUsage.refresh(root).then((r) => { if (r && r.files > 0 && ctx && ctx.emit) ctx.emit({ type: 'change' }); }).catch(() => {});
      if (!t) t = { pending: true };
    }
    return t;
  } catch { return null; }
}

// How many chat messages project.read sends, and the most one chat.history call returns.
const CHAT_TAIL = 40, CHAT_HISTORY_MAX = 60;

// A gate that the dashboard's OWN chat agent raised: that agent stopped at the gate (its process ended) and nothing runs now, so after the
// person's click somebody has to tell it to carry on — the page does it, as the person would have typed it (rc.6 real test: the owner clicked
// Approve and nothing moved until they typed "continue"). A gate raised by an agent in the person's own terminal is not ours: no second
// agent is started next to it (the card still says to tell it). → { agent } or null.
function gateRaisedInChat(root, runId, step) {
  try {
    if (isRunning(root, 'chat')) return null;
    const rt = store.readRuntime(root);
    const last = (rt.agents || []).filter((a) => a && !a.flow && !a.task && a.endedAt).slice(-1)[0];
    if (!last) return null;
    const ev = flow.runs.log(root, runId, { limit: 300 }).filter((e) => e.type === 'awaiting_approval' && e.node === step).slice(-1)[0];
    if (!ev) return null;
    const at = Date.parse(ev.at), a = Date.parse(last.startedAt), b = Date.parse(last.endedAt);
    if (!(at >= a - 1000 && at <= b + 2000)) return null;
    return { agent: last.tool };
  } catch { return null; }
}

// An approval question (lib/ask.js `kind:"approval"`, D100c) answered "yes" while a plain gate of the agent's own run waits for that very approval:
// the click opens the gate too, so the person is asked once. A policy gate or a sign-off keeps its own Approve button (only a person's click on THAT
// card), a script or a remote caller opens nothing. → { step, name } or null.
function openGateFromAnswer(root, ask, ans, input, ctx) {
  try {
    if (ctx.remote || !ctx.browser || !askLib.approves(ask, ans, input)) return null;
    const rec = flow.active(root, 'agent');
    if (!rec) return null;
    const state = flow.load(root, rec.id);
    if (state.driver !== 'agent' || ['cancelled', 'done'].includes(state.status)) return null;
    const id = Object.keys(state.nodes).find((k) => state.nodes[k].state === 'awaiting_approval');
    if (!id) return null;
    const n = state.nodes[id];
    if (n.stage === 'signoff' || flow.engine.gateOf(state, id) === 'policy') return null;
    const r = flow.approve(root, state.runId, id, 'approve', 'approved by answering the sign-off question in the dashboard');
    if (r.state.nodes[id].state === 'running') require('../flow/agent-guard').takeBase(root, r.state, id);
    return { step: id, name: n.name };
  } catch { return null; }
}

const ops = {
  'project.read': async (root, _args, ctx) => {
    const vr = seen(root);
    const p = store.readProject(root, { contentRoot: vr });
    p.followed = vr === root ? null : follow.describe(root); // the agent's own worktree whose work is shown here instead (the banner)
    p.config = prefs.merge(root, p.config); // the project's config + this viewer's preferences
    p.version = frameworkVersion(root);
    p.projectName = path.basename(root);
    p.knownAgents = adapters.knownAgents().map((a) => ({ id: a.id, label: a.label, headless: a.headless, docsUrl: a.docsUrl, model: a.model }));
    p.installedAgents = detect.installedAgents(root);
    // Daily meeting (Sous-projet C, Task 3): the SERVER's own local date — see meeting.js's
    // todayLocal() header comment for why this, not the browser's date, is the one source of truth
    // for which .spectoflow/meetings/<date>.md "today" resolves to.
    p.todayDate = todayLocal();
    p.untrustedRunners = runnerTrust.untrusted(root, p.config);
    p.kitVersion = PKG_VERSION;
    p.git = gitRepoCached(root);
    p.workflow = (p.workflow || []).map((s) => { const m = modulesLib.missingModule(vr, s); return m ? { ...s, moduleMissing: m, moduleLabel: moduleLabel(vr, m) } : s; }); // a step whose module is not installed says which (the drawer's button)
    p.validation = validateLib.forPlans(vr, p.plans, { mode: p.config && p.config.mode }); // "your turn": why, what was done, what to check, how — for each task waiting for the user (D95b)
    p.maxParallelTasks = tasksLib.maxParallel(root);
    p.flow = flow.overview(vr); // the workflow graph (layout, problems) and the newest run's step states
    p.delivery = deliver.status(root); // environments, the last delivery, whether one is running (the Info tab)
    p.delivery.remote = remoteDeployable(root, p.delivery.environments); // what the online dashboard may deliver here (D86)
    p.costs = costs.summarize(p.runtime, { budgets: budgetLib.read(root), terminal: terminalSection(root, p.runtime, ctx) }); // tokens and cost per run, step, day, agent, model — only what agents reported (D84); the budgets and what they stopped (D87)
    p.policy = policySummary(root); // the machine-checked rules of policy.md and its problems (D87)
    p.sandbox = sandboxSummary(root, p.config); // what a remote or yolo run is contained by on this machine (D87)
    if (ctx && ctx.remote && p.runtime && p.runtime.commands) { p.runtime = { ...p.runtime }; delete p.runtime.commands; } // the commands run on this computer stay here (D98c)
    p.nav = nav.defaults(root, p.config, NATIVE_TABS); // the tabs this project starts with (every one but the opt-in Notes and Daily meeting, D95a)
    // The chat log is sent as its last CHAT_TAIL messages (D98a): `runtime.messages` is still there for every consumer (the journal, the chat), older ones
    // come with `chat.history` when the person scrolls up. `chatEpoch` changes when the log is cleared or condensed, so a page drops what it showed.
    const all = (p.runtime && p.runtime.messages) || [];
    p.messagesTotal = all.length;
    p.chatEpoch = (p.runtime && p.runtime.chatEpoch) || 0;
    if (all.length > CHAT_TAIL) p.runtime = { ...p.runtime, messages: all.slice(-CHAT_TAIL) };
    return p;
  },
  // Older chat messages (D98a): the `limit` messages before `before` (a message id, or an index into the log), oldest first. Read-only.
  'chat.history': async (root, { before, limit } = {}) => {
    const rt = store.readRuntime(root);
    const all = Array.isArray(rt.messages) ? rt.messages : [];
    let end = all.length;
    if (typeof before === 'number' && isFinite(before)) end = Math.max(0, Math.min(all.length, Math.floor(before)));
    else if (typeof before === 'string' && /^\d+$/.test(before)) end = Math.max(0, Math.min(all.length, Number(before)));
    else if (typeof before === 'string' && before) { const i = all.findIndex((m) => m && m.id === before); end = i >= 0 ? i : 0; }
    const n = Math.max(1, Math.min(CHAT_HISTORY_MAX, Math.floor(Number(limit)) || CHAT_TAIL));
    const start = Math.max(0, end - n);
    return { messages: all.slice(start, end), total: all.length, hasMore: start > 0, epoch: rt.chatEpoch || 0 };
  },
  // Read the new lines of this machine's agent transcripts now (the Costs tab's "Refresh") — local only: it reads files outside the project.
  // The run history of the Costs tab, a page at a time (D99b): `limit` runs after `offset`, newest first. Read-only, relayed with project.read.
  'costs.runs': async (root, { offset, limit } = {}) => costs.runsPage(store.readRuntime(root), { offset, limit }),
  'costs.refresh': async (root, _args, ctx) => {
    localOnly(ctx);
    const r = await terminalUsage.refresh(root, { budgetMs: 4000 });
    return changed(ctx, { ok: true, complete: !!r.complete, updatedAt: r.updatedAt });
  },
  'agentfile.read': async (root, { path: rel }) => readAgentFile(root, rel),

  'files.tree': async (root) => ({ tree: files.tree(seen(root)) }),
  'files.read': async (root, { path: rel }) => filesResult(files.readFile(seen(root), rel || '')),
  'files.write': async (root, { path: rel, content }, ctx) => changed(ctx, filesResult(files.writeFile(seen(root), rel, content, { remote: !!ctx.remote }))),
  'files.mkdir': async (root, { path: rel }, ctx) => changed(ctx, filesResult(files.mkdir(seen(root), rel, { remote: !!ctx.remote }))),

  // Allow, on this machine, the custom command config.json sets for one agent (D76). Local only: the relay
  // doesn't list this op, and ctx.remote is refused here too.
  'runners.trust': async (root, { agent }, ctx) => {
    if (ctx && ctx.remote) throw new OpError(404, 'Unknown operation.');
    const cmd = ((store.readConfig(root).runners) || {})[agent];
    if (typeof cmd !== 'string' || !cmd.trim()) notFound(`No custom command set for "${agent}".`);
    runnerTrust.trust(root, agent, cmd);
    return changed(ctx, { ok: true, agent, command: cmd });
  },

  'task.add': async (root, { title, phase, file, owner, level }, ctx) => {
    const t = store.addTask(seen(root), { title: text(title, 'A title is required.'), phase, file, owner, level });
    return changed(ctx, { task: t });
  },
  'task.update': async (root, { id, patch }, ctx) => {
    const at = seen(root);
    const file = findPlanFileForTask(at, id); if (!file) notFound(`Task ${id} not found.`);
    const { status, ...rest } = patch || {};
    if (Object.keys(rest).length) store.updateTaskLine(at, file, id, rest);
    if (status) store.setTaskStatus(at, file, id, status, { by: 'me' }); // a click in the dashboard: the history says "@me"
    return changed(ctx, { ok: true });
  },
  'task.comment': async (root, { id, text: body, action }, ctx) => {
    const at = seen(root);
    const msg = text(body, 'Empty comment.');
    const file = findPlanFileForTask(at, id); if (!file) notFound(`Task ${id} not found.`);
    store.addTaskComment(at, file, id, msg, 'me');
    if (action === 'analyze') store.setTaskStatus(at, file, id, 'to_analyze', { by: 'me', note: msg });
    return changed(ctx, { ok: true });
  },
  // The user's verdict on a task the agent finished (D95b): Validate → done, Send back → to do with their comment (the agent reads it at its next
  // `spectoflow next`, and it is in the task's notes for an isolated run). Only a task that waits for validation; the history says "@me".
  'task.validate': async (root, { id, decision, comment }, ctx) => {
    const at = seen(root);
    const file = findPlanFileForTask(at, id); if (!file) notFound(`Task ${id} not found.`);
    const task = store.readPlans(at).flatMap((pl) => pl.phases.flatMap((ph) => ph.tasks)).find((x) => x.id === id);
    if (task.status !== 'to_validate') throw new OpError(409, `Task ${id} is not waiting for validation (it is ${tasksLib.LABEL[task.status] || task.status}).`);
    const said = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (decision === 'validate') store.setTaskStatus(at, file, id, 'done', { by: 'me', note: said ? `validated — ${said}` : 'validated' });
    else if (decision === 'reject') {
      if (!said) bad('Say what to fix: a comment is required to send a task back.');
      store.addTaskComment(at, file, id, `sent back: ${said}`, 'me');
      store.setTaskStatus(at, file, id, 'todo', { by: 'me', note: said });
    } else bad('decision must be "validate" or "reject".');
    return changed(ctx, { ok: true, status: decision === 'validate' ? 'done' : 'todo' });
  },
  // The agent's own worktree, brought into the project: a merge into the checkout's branch (lib/follow.js, D94). Local only — it changes the
  // owner's branch — and it needs the page's own fetch, like the approval of a gate.
  'follow.bring': async (root, { branch } = {}, ctx) => {
    localOnly(ctx);
    if (!ctx.browser) throw new OpError(403, 'This button works from the dashboard page itself.');
    return changed(ctx, gitOp(() => follow.bringBack(root, { branch: typeof branch === 'string' ? branch : undefined })));
  },
  'workflow.toggle': async (root, { name }, ctx) => {
    const at = seen(root);
    const wf = path.join(at, '.spectoflow', 'workflow.md');
    const lines = fs.readFileSync(wf, 'utf8').split('\n');
    // Strip the trailing {cap:... skill:... policy} annotation BEFORE "(optional)" — the same order as
    // store.readWorkflow(), which is what the client's step names come from (D60).
    const stepName = (rest) => { const ann = rest.match(/\{([^}]*)\}\s*$/); if (ann) rest = rest.slice(0, ann.index).trim(); return rest.replace(/\s*\(optional\)\s*$/i, '').trim(); };
    const hit = lines.map((l, i) => ({ m: l.match(/^(\s*- \[)( |x|X)(\]\s+)(.*)$/), i })).filter((x) => x.m && stepName(x.m[4]) === name);
    const stepNow = hit.length ? store.readWorkflow(at).find((s) => s.name === name) : null;
    const lacking = stepNow ? modulesLib.missingModule(at, stepNow) : null; // ticked but its module is missing: the click means "make it work", not "switch it off"
    const turningOn = hit.length > 0 && (hit.some((x) => !x.m[2].trim()) || !!lacking);
    // Switching a step ON whose module is not installed brings the module first (D95a): ticking the box is not enough, the step would be
    // skipped as "its module is not installed". Installing writes files (and, for the end-to-end module, an MCP entry that runs a command), so it
    // is a decision of the person at this machine: a remote caller is refused before anything changes.
    if (turningOn) {
      const mod = lacking;
      if (mod) {
        const label = moduleLabel(at, mod);
        if (ctx && ctx.remote) throw new OpError(403, `"${name}" needs the ${label} module, which is not installed in this project. A module is installed on the machine that owns the project (the dashboard there, or spectoflow add ${mod}).`);
        const r = modulesLib.enableSteps(at, MODULES_DIR, [name]);
        return changed(ctx, { ok: true, enabled: true, installed: r.installed.map((m) => ({ name: m, label: moduleLabel(at, m) })), ...catchUpOf(at, name) });
      }
    }
    for (const x of hit) lines[x.i] = x.m[1] + (x.m[2].trim() ? ' ' : 'x') + x.m[3] + x.m[4];
    fs.writeFileSync(wf, lines.join('\n'));
    return changed(ctx, { ok: true, enabled: turningOn, installed: [], ...(turningOn ? catchUpOf(at, name) : {}) });
  },

  // Re-analysis (D75): what would fit the project now, and applying the steps the user picked. Apply
  // recomputes the suggestion server-side and writes only those of the listed names it still contains.
  'workflow.suggest': async (root) => {
    const s = workflowDetect.suggest(root, { projectType: store.readConfig(root).projectType });
    return { ...s, reasons: workflowDetect.REASONS };
  },
  'workflow.apply': async (root, { names }, ctx) => {
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) bad('names must be a list of step names.');
    const s = workflowDetect.suggest(root);
    const picked = s.changes.filter((c) => names.includes(c.name));
    const written = workflowDetect.applySteps(root, Object.fromEntries(picked.map((c) => [c.name, c.to])));
    return written.length ? changed(ctx, { changed: written }) : { changed: written };
  },

  'run.start': async (root, { prompt, agent, display, model }, ctx) => {
    const who = runIdentity(root, ctx);
    // The model of this one message (D97a): the person at the machine's choice. A remote caller's runs use the project's configured models.
    if (model !== undefined && model !== null && model !== '') {
      if (ctx.remote) throw new OpError(403, 'Choosing a model for a message is done on the owner\'s machine; online runs use the models configured for the project.');
      if (!modelsLib.validId(model)) bad('That is not a valid model id.');
    }
    text(prompt, 'Empty request.');
    if (isRunning(root, 'chat')) throw new OpError(409, 'An agent is already running: stop it or wait for it to finish.');
    // The conversation goes on in the agent's own session when it can (D84); a fresh run is told how to ask a question. The run happens where the
    // work is (the agent's own worktree when the dashboard follows one, D94) and is told how the project stands (D97b).
    const cwd = chatCwd(root);
    const rt0 = store.readRuntime(root);
    const sess = (rt0.sessions || {}).chat;
    const resume = sess ? resumeFor(root, { agent, session: sess, cwd, remote: !!ctx.remote, model: model || undefined }) : null;
    const ctxNote = chatContext(root, rt0, { resume: !!resume, protocol: resume ? askLib.ASK_REMINDER : askLib.PROTOCOL_NOTE });
    const r = startRun(root, { prompt, agent, display, model: model || undefined, learn: !ctx.remote, remote: !!ctx.remote, session: resume || undefined, cwd: cwd === root ? undefined : cwd, note: ctxNote.note, ...who }, ctx.emit);
    if (r.error) bad(r.error);
    store.updateRuntime(root, (rt) => { delete rt.ask; rt.chatState = ctxNote.state; }); // typing on supersedes a question card still waiting
    return { runId: r.runId };
  },
  // The user answers a structured question (lib/ask.js) — one a workflow step is waiting on, or the one the last chat run
  // ended on. The answer is built from option ids and words (never labels a client sends), recorded in the spec's
  // decision ledger when the agent asked for that, and the agent continues: in its own session when it can be resumed,
  // otherwise in a fresh run with a compact hand-off.
  'ask.answer': async (root, { id, selected, other, decide }, ctx) => {
    const wanted = typeof id === 'string' ? id : '';
    // A question the user's agent asks in its TERMINAL (`spectoflow ask`, D93): only answerable here when that agent chose to block on
    // `spectoflow ask --wait` (the card shows buttons then); otherwise it is answered where it was asked. Local, a browser page only —
    // the same speed bump as flow.approve (D90): a script, an agent's own `curl`, cannot answer in the user's name.
    const pendingHere = store.readRuntime(root).terminalAsk;
    if (pendingHere && pendingHere.id && pendingHere.id === wanted) {
      if (ctx.remote || !ctx.browser) throw new OpError(403, 'That question is answered in the terminal it was asked in, or by a click on this machine\'s own dashboard page.');
      const r = terminalAsk.submit(root, { id: wanted, selected, other, decide: decide === true });
      if (r.error) throw new OpError(r.status || 400, r.error);
      return changed(ctx, { ok: true, answer: r.answer, terminal: true });
    }
    const who = runIdentity(root, ctx);
    // The decision the dashboard just wrote into the spec is said in the chat, so it is never a silent edit.
    const noteLedger = (l) => { if (l && l.id) { const m = store.appendMessage(root, { role: 'orchestrator', agent: 'orchestrator', kind: 'status', text: `recorded ${l.id} in ${l.spec}` }); ctx.emit({ type: 'message', message: m }); } };
    const answerOf = (ask) => { try { return askLib.answerFrom(ask, { selected, other, decide: decide === true }); } catch (e) { if (e instanceof askLib.AskError) bad(e.message); throw e; } };
    const pend = orchestrator.pendingInfo(root);
    if (pend && pend.kind === 'answer' && pend.ask && pend.ask.id === wanted) {
      const ans = answerOf(pend.ask);
      const ledger = askLedger.record(root, pend.ask, ans, { remote: !!ctx.remote });
      noteLedger(ledger);
      if (!orchestrator.submitDecision('answer', ans.text, root)) throw new OpError(409, 'That question is no longer waiting.');
      return changed(ctx, { ok: true, answer: ans.text, ledger });
    }
    const rt = store.readRuntime(root);
    const ask = rt.ask;
    if (!ask || ask.id !== wanted) throw new OpError(409, 'That question is no longer waiting.');
    if (isRunning(root, 'chat')) throw new OpError(409, 'An agent is already running: stop it or wait for it to finish.');
    const ans = answerOf(ask);
    const ledger = askLedger.record(root, ask, ans, { remote: !!ctx.remote });
    noteLedger(ledger);
    const opened = openGateFromAnswer(root, ask, ans, { selected, other }, ctx);
    const openedNote = opened ? ` The user's "yes" also approved "${opened.name}" (its gate is open: spectoflow next carries on — do not ask again and do not run flow approve).` : '';
    const sess = (rt.sessions || {}).chat;
    const cwd = chatCwd(root);
    const keepModel = sess && sess.modelSource === 'message' ? sess.modelAsked : undefined; // the answer continues the run the person chose a model for
    const resume = sess ? resumeFor(root, { agent: ask.agent, session: sess, cwd, remote: !!ctx.remote, model: keepModel }) : null;
    const ctxNote = chatContext(root, rt, { resume: !!resume, protocol: resume ? '' : askLib.PROTOCOL_NOTE });
    const prompt = resume
      ? `The user answered your question.\nQuestion: ${ask.question}\nAnswer: ${ans.text}${openedNote}\nCarry on.`
      : `${ask.request ? `Earlier request: ${ask.request}\n` : ''}You asked the user: ${ask.question}\nThe user answered: ${ans.text}${openedNote}\nCarry on from there.`;
    const r = startRun(root, { prompt, agent: ask.agent, display: ans.decided ? 'You decide' : ans.text, model: keepModel, learn: !ctx.remote, remote: !!ctx.remote, session: resume || undefined, cwd: cwd === root ? undefined : cwd, note: ctxNote.note || undefined, ...who }, ctx.emit);
    if (r.error) bad(r.error);
    store.updateRuntime(root, (cur) => { if (cur.ask && cur.ask.id === ask.id) delete cur.ask; cur.chatState = ctxNote.state; });
    return changed(ctx, { ok: true, answer: ans.text, ledger, runId: r.runId, ...(opened ? { approved: opened } : {}) });
  },
  // Bring the project's framework files up to the installed spectoflow (same as `spectoflow update`). Local
  // only: it writes framework files on the owner's machine (D77).
  'project.update': async (root, _args, ctx) => {
    if (ctx && ctx.remote) throw new OpError(404, 'Unknown operation.');
    const r = require('../update').runUpdate({ projectRoot: root, templatesDir: path.join(__dirname, '..', '..', 'templates'), version: PKG_VERSION });
    return changed(ctx, { fromVersion: r.fromVersion, toVersion: r.toVersion, refreshed: r.refreshed.length + r.created.length + r.forced.length + r.removed.length, review: r.newSidecar });
  },
  'run.stop': async (root, _args, ctx) => changed(ctx, { stopped: stopRuns(root) }),

  // A task worked on in isolation, in its own git worktree (D79). Merge and pull request change the owner's
  // branches or push: local only, absent from the relay.
  'worktree.start': async (root, { id }, ctx) => gitOp(() => { const who = runIdentity(root, ctx); return isolation.start(root, { id }, ctx.emit, { remote: !!ctx.remote, ...who }); }),
  'worktree.feedback': async (root, { id, text: body }, ctx) => gitOp(() => {
    const who = runIdentity(root, ctx);
    const msg = text(body, 'Empty feedback.');
    const file = findPlanFileForTask(root, id); if (!file) notFound(`Task ${id} not found.`);
    store.addTaskComment(root, file, id, msg, 'me');
    return isolation.start(root, { id, feedback: msg }, ctx.emit, { remote: !!ctx.remote, ...who });
  }),
  'worktree.diff': async (root, { id }, ctx) => gitOp(() => isolation.diff(root, { id }, { remote: !!ctx.remote })),
  'worktree.stop': async (root, { id }, ctx) => changed(ctx, isolation.stop(root, { id })),
  'worktree.discard': async (root, { id }, ctx) => changed(ctx, gitOp(() => isolation.discard(root, { id }))),
  'worktree.merge': async (root, { id }, ctx) => { localOnly(ctx); return changed(ctx, gitOp(() => isolation.merge(root, { id }))); },
  'worktree.pr': async (root, { id }, ctx) => { localOnly(ctx); return changed(ctx, gitOp(() => isolation.openPr(root, { id }))); },
  // The team server's repository operations (D86). Not routes: the server sends these frames itself, with a credential it just
  // minted for this one call. Remote only — a local user has `worktree.pr` and their own git.
  'repo.sync': async (root, _args, ctx) => {
    const auth = repoCall(root, ctx);
    const r = await repoOp(() => teamRepo.syncRepo({ dir: root, auth }));
    return changed(ctx, r);
  },
  'repo.push': async (root, { id, title, body }, ctx) => {
    const auth = repoCall(root, ctx);
    const r = await repoOp(() => isolation.pushForReview(root, { id, title, body }, auth));
    return changed(ctx, r);
  },
  'repo.pr': async (root, { id, url }, ctx) => {
    remoteOnly(ctx); requireRunRights(root, ctx); // records a URL: no credential travels with it
    if (typeof url !== 'string' || !/^https:\/\/[^\s]{1,500}$/.test(url)) bad('A pull request URL is required.');
    return changed(ctx, await repoOp(() => isolation.recordPr(root, { id, url })));
  },
  'chat.summarize': async (root, { agent }, ctx) => {
    const who = runIdentity(root, ctx);
    store.updateRuntime(root, (rt) => { delete rt.ask; if (rt.sessions) delete rt.sessions.chat; }); // the log is about to be replaced: so is the memory
    const r = runSummarize(root, { agent, remote: !!ctx.remote, account: who.account }, ctx.emit);
    if (r.error) bad(r.error);
    return { ok: true };
  },
  'meeting.generate': async (root, { agent, date }, ctx) => {
    requireRunRights(root, ctx);
    const r = runMeetingGenerate(root, { agent, date, remote: !!ctx.remote }, ctx.emit);
    if (r.error) bad(r.error);
    return { ok: true };
  },
  'chat.clear': async (root, _args, ctx) => {
    store.updateRuntime(root, (rt) => { rt.messages = []; rt.chatEpoch = (rt.chatEpoch || 0) + 1; delete rt.ask; if (rt.sessions) delete rt.sessions.chat; });
    return changed(ctx, { ok: true });
  },
  // Deliver an environment (D83): build, bring up, health-check, smoke-test. From this machine's own dashboard any
  // environment may be delivered; from the online dashboard (D86) only an ssh environment — or compose on a team runner — by
  // someone holding project.deliver (the relay checks), when the owner allowed remote runs, and the environment must be named.
  // Returns at once; progress reaches the page as 'change' events and the result is kept in runtime.delivery.
  'deliver.run': async (root, { env } = {}, ctx) => {
    if (env !== undefined && env !== null && env !== '' && (typeof env !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(env))) bad('Unknown environment.');
    if (ctx.remote && !env) bad('Say which environment to deliver.');
    const picked = environments.pick(root, env || undefined);
    if (picked.error) bad(picked.error);
    if (ctx.remote) requireRemoteDeploy(root, ctx, picked.env);
    if (deliver.status(root).running) throw new OpError(409, 'A delivery is already running.');
    const done = () => ctx.emit({ type: 'change' });
    const startedBy = ctx.remote && ctx.actor ? { userId: ctx.actor.userId, via: 'online' } : undefined;
    deliver.run(root, { env: picked.env.name, onUpdate: done, startedBy }).then(done, (e) => ctx.emit({ type: 'message', message: { role: 'orchestrator', kind: 'status', text: 'delivery error: ' + e.message } }));
    return { started: true, env: picked.env.name };
  },
  'orchestrate.start': async (root, { request, facts, task }, ctx) => {
    const who = runIdentity(root, ctx);
    const req = text(request, 'Empty request.');
    const active = store.readRuntime(root).orchestration;
    if (active && ['running', 'awaiting_approval', 'awaiting_answer'].includes(active.status)) throw new OpError(409, 'An orchestration is already active.');
    const mode = store.readConfig(root).mode || 'semi';
    orchestrator.runOrchestration({ root, request: req, mode, facts: facts && typeof facts === 'object' ? facts : undefined, task: typeof task === 'string' && task ? task : undefined, runStep: orchestrator.defaultRunStep, confirm: orchestrator.defaultConfirm, learn: !ctx.remote, remote: !!ctx.remote, ...who }, ctx.emit)
      .catch((e) => ctx.emit({ type: 'message', message: { role: 'orchestrator', kind: 'status', text: 'orchestration error: ' + e.message } }));
    const o = store.readRuntime(root).orchestration;
    return { orchestrationId: o && o.id };
  },
  // Continue a run that stopped (failed, blocked, interrupted by a restart): the steps already done are not run
  // again. Same rights as starting one.
  'orchestrate.resume': async (root, _args, ctx) => {
    const who = runIdentity(root, ctx);
    const active = store.readRuntime(root).orchestration;
    if (!active || !active.runId) throw new OpError(409, 'Nothing to resume.');
    if (['running', 'awaiting_approval', 'awaiting_answer'].includes(active.status)) throw new OpError(409, 'An orchestration is already active.');
    if (!['paused', 'failed', 'blocked', 'interrupted'].includes(active.status)) throw new OpError(409, `A run that is ${active.status} cannot be resumed.`);
    const mode = store.readConfig(root).mode || 'semi';
    orchestrator.runOrchestration({ root, resume: true, mode, runStep: orchestrator.defaultRunStep, confirm: orchestrator.defaultConfirm, learn: !ctx.remote, remote: !!ctx.remote, ...who }, ctx.emit)
      .catch((e) => ctx.emit({ type: 'message', message: { role: 'orchestrator', kind: 'status', text: 'orchestration error: ' + e.message } }));
    return { orchestrationId: active.id };
  },
  // A gate takes decision 'approve' | 'cancel'; a step's question takes 'answer' (note = the answer) | 'cancel'.
  'orchestrate.approve': async (root, { decision, note }, ctx) => {
    requireRunRights(root, ctx);
    if (!orchestrator.submitDecision(decision, note, root)) throw new OpError(409, 'No pending approval.');
    return { ok: true };
  },
  // The Approve / Cancel button for a run the user's AGENT started with `spectoflow next` (D90): there is no process of ours holding
  // that run's gate (orchestrate.approve resolves one in memory), so this reads the stored run and applies the decision to it, as
  // `spectoflow flow approve` would from a terminal. Local only (absent from the relay): it is the person at this machine's dashboard, and
  // only a browser page counts — a script on the machine, an agent's `curl` included, is refused like the agent's shell is.
  'flow.approve': async (root, { run, step, decision } = {}, ctx) => {
    if (ctx.remote) throw new OpError(403, 'A run your agent started is approved on the machine it runs on, in its own dashboard or terminal.');
    if (!ctx.browser) throw new OpError(403, 'Approve from the dashboard page. A script — an agent\'s shell included — cannot approve a gate.');
    if (typeof step !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,60}$/.test(step)) bad('Which step?');
    if (decision !== 'approve' && decision !== 'cancel') bad('decision must be "approve" or "cancel".');
    if (run !== undefined && (typeof run !== 'string' || !flow.runs.validId(run))) bad('Not a run id.');
    const rec = run ? { id: run } : flow.active(root, 'agent');
    if (!rec) throw new OpError(409, 'No run started by your agent is waiting.');
    let state;
    try { state = flow.load(root, rec.id); } catch (e) { throw new OpError(e.status || 404, e.message); }
    if (state.driver !== 'agent') throw new OpError(409, 'This run is driven by the dashboard: use the Approve button of its chat card.');
    const n = state.nodes[step];
    if (!n) notFound('No such step in this run.');
    if (n.state !== 'awaiting_approval') throw new OpError(409, 'That step is not waiting for approval.');
    let r;
    try { r = flow.approve(root, state.runId, step, decision === 'cancel' ? 'cancel' : 'approve', 'approved in the dashboard'); }
    catch (e) { throw new OpError(e.status || 409, e.message); }
    if (r.state.nodes[step].state === 'running') require('../flow/agent-guard').takeBase(root, r.state, step); // `done` compares with the folder as it is now
    ctx.emit({ type: 'change' });
    const carryOn = decision === 'cancel' ? null : gateRaisedInChat(root, state.runId, step);
    return { ok: true, run: state.runId, step, state: r.state.nodes[step].state, status: r.state.status, ...(carryOn ? { carryOn } : {}) };
  },

  // The command catalog's Run button (D98c). offer → the exact command and a one-time, signed offer; run → starts it (output over SSE
  // 'command-line' / 'command-end'); escalate → a terminal window or administrator rights, for an offer a failed run handed back.
  'command.offer': async (root, { id, params } = {}, ctx) => commandOp(ctx, (r) => r.offer(root, { id, params })),
  'command.run': async (root, { offerId } = {}, ctx) => commandOp(ctx, (r) => r.run(root, { offerId }, ctx)),
  'command.escalate': async (root, { offerId, how } = {}, ctx) => commandOp(ctx, (r) => r.escalate(root, { offerId, how }, ctx)),
  // What this computer is connected to (the Connections tab): the CLIs' own status commands, cached a minute. Local only (it names accounts).
  'connections.status': async (root, { refresh } = {}, ctx) => {
    localOnly(ctx);
    return connectionsLib.status(root, { refresh: refresh === true });
  },
  // The repository, the CI file and the CI secrets (D100a): local only, the writes are a browser click (repo-ops.js).
  ...require('./repo-ops')({ OpError }),

  'settings.save': async (root, patch, ctx) => {
    const before = modelsLib.clean(store.readConfig(root).models);
    const config = writeConfig(root, patch || {}, ctx.env ? { env: ctx.env } : undefined, { remote: !!ctx.remote });
    // models.default also goes to the agent's own project file, so a session started in a terminal follows it (D97a).
    const modelFiles = patch && patch.models !== undefined ? modelsLib.syncDefaults(root, before && before.default, config.models && config.models.default) : [];
    return changed(ctx, { config, ...(modelFiles.length ? { modelFiles } : {}) });
  },
  // What can be picked for an agent's model (D97a). Read-only: a caller on the online relay gets the static aliases, the cache and the models seen
  // in this project's runs — nothing is run and nothing is fetched for it; the provider refresh is local, by a click.
  'models.list': async (root, { agent, refresh }, ctx) => {
    const cfg = store.readConfig(root);
    const which = typeof agent === 'string' && agent ? agent : cfg.agent || 'claude';
    if (!adapters.REGISTRY.some((a) => a.id === which)) bad(`Unknown agent: ${String(which).slice(0, 40)}.`);
    const seenModels = Object.keys((((store.readRuntime(root) || {}).usage) || {}).byModel || {});
    return modelsLib.list(root, which, cfg, { remote: !!ctx.remote, refresh: refresh === true, seen: seenModels });
  },

  'attention.add': async (root, { text: body }, ctx) => {
    const msg = text(body, 'Empty note.');
    const item = { id: 'att' + Date.now().toString(36), at: new Date().toISOString(), by: 'me', source: 'user', status: 'open', text: msg };
    store.updateRuntime(root, (rt) => { rt.attention = rt.attention || []; rt.attention.unshift(item); });
    return changed(ctx, { item });
  },
  'attention.promote': async (root, { id }, ctx) => {
    const rt = store.readRuntime(root); const it = (rt.attention || []).find((x) => x.id === id);
    if (!it) notFound('Note not found.');
    const t = store.addTask(root, { phase: 'Attention', title: it.text, owner: 'user' });
    it.status = 'resolved'; it.promotedTo = t.id; store.writeRuntime(root, rt);
    return changed(ctx, { task: t });
  },
  'attention.update': async (root, { id, patch }, ctx) => {
    const item = store.updateRuntime(root, (rt) => {
      const it = (rt.attention || []).find((x) => x.id === id);
      if (!it) notFound('Note not found.');
      const p = patch || {};
      if (typeof p.text === 'string' && p.text.trim()) it.text = p.text.trim();
      if (p.status && ['open', 'resolved'].includes(p.status)) it.status = p.status;
      return it;
    });
    return changed(ctx, { item });
  },
  'brain.read': async (_root, _args, ctx) => brainOp(ctx, () => ({ ...brain.read(), path: brain.brainPath(), agents: brainSetup.status() })),
  'brain.add': async (_root, { category, text: body }, ctx) => brainOp(ctx, () => brain.add({ category, text: body, by: 'user' })),
  'brain.update': async (_root, { id, patch }, ctx) => brainOp(ctx, () => ({ entry: brain.update(id, patch || {}) })),
  'brain.remove': async (_root, { id }, ctx) => brainOp(ctx, () => brain.remove(id)),
  'brain.confirm': async (_root, { id }, ctx) => brainOp(ctx, () => ({ entry: brain.confirm(id) })),
  'brain.settings': async (_root, { autoAdd }, ctx) => brainOp(ctx, () => {
    if (typeof autoAdd !== 'boolean') bad('autoAdd must be true or false.');
    return { autoAdd: globalConfig.set('brain.autoAdd', autoAdd) };
  }),

  'memory.read': async (root) => storeOp(() => ({ ...projectMemory.read(projectMemory.fileFor(seen(root))), path: projectMemory.REL, card: projectCard.status(seen(root)) })),
  'memory.add': async (root, { category, text: body }, ctx) => memOp(root, ctx, (f) => projectMemory.add({ category, text: body, by: 'user' }, f)),
  'memory.update': async (root, { id, patch }, ctx) => memOp(root, ctx, (f) => ({ entry: projectMemory.update(id, patch || {}, f) })),
  'memory.remove': async (root, { id }, ctx) => memOp(root, ctx, (f) => projectMemory.remove(id, f)),
  'memory.confirm': async (root, { id }, ctx) => memOp(root, ctx, (f) => ({ entry: projectMemory.confirm(id, f) })),
  // The agent picked the wrong memory: move one entry to the other, under the category the user chose. Added
  // to the target first, removed from the source after — a failure never loses the fact. Local only: one of
  // the two files is always the user's personal brain.
  'memory.move': async (root, { from, id, category }, ctx) => brainOp(ctx, () => {
    if (from !== 'user' && from !== 'project') bad('from must be "user" or "project".');
    const pf = projectMemory.fileFor(root);
    const [src, srcFile, dst, dstFile] = from === 'user' ? [brain, undefined, projectMemory, pf] : [projectMemory, pf, brain, undefined];
    const entry = src.get(id, srcFile);
    if (!dst.CATEGORIES.includes(category)) bad(`Unknown category: ${category}.`);
    const added = dst.add({ category, text: entry.text, by: entry.by }, dstFile);
    src.remove(id, srcFile);
    ctx.emit({ type: 'change' });
    return added;
  }),

  'attention.remove': async (root, { id }, ctx) => {
    store.updateRuntime(root, (rt) => { rt.attention = (rt.attention || []).filter((x) => x.id !== id); });
    return changed(ctx, { ok: true });
  },
};

module.exports = { ops, OpError };
