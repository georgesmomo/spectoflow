'use strict';
/*
 * Which model an agent runs (D97a). Nothing used to set one: the dashboard's `claude -p` ran on the account's default, which can be the
 * most expensive model there is. `config.json → models`:
 *
 *   "models": { "default":   { "claude": "sonnet", "codex": "gpt-5.1-codex" },
 *               "byPersona": { "security-engineer": { "claude": "opus" } },
 *               "byStep":    { "develop": { "claude": "haiku" } } }
 *
 * All optional. For a run the dashboard starts, the model is, in order: the one chosen for that message (op argument) > byStep >
 * byPersona > default[agent] > none (the agent's own default). It is applied ONLY to the registry's own command (adapters.js
 * `modelArgs`), like the permission profiles: a custom runner string is run as written. `default` is also written to the agent's own project
 * file for the agents that have one (setProjectDefault), so a session started in a terminal follows it too.
 *
 * Lists (list()): what a person can pick from — static aliases (Claude), the agent's own listing (`codex debug models`, `opencode models`,
 * `cursor-agent models`, cached an hour in the dashboard workspace), models seen in this project's runs, and — only when asked for, and only if
 * the hub's environment holds the key — the provider's /v1/models. An id that is in none of them is fine: a custom id is advisory, never blocked.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const adapters = require('./adapters');

// Plain tokens that cannot be read as an option and cannot break a command line (they are argv entries, never a shell string).
const ID_RE = /^[A-Za-z0-9._:/[\]#@-]{1,100}$/;
const validId = (v) => typeof v === 'string' && v[0] !== '-' && ID_RE.test(v);
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/; // a persona name or a step id
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const validKey = (k) => typeof k === 'string' && KEY_RE.test(k) && !FORBIDDEN_KEYS.has(k);
const has = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const modelAgents = () => adapters.REGISTRY.filter((a) => typeof a.modelArgs === 'function').map((a) => a.id);

// ---- config ----------------------------------------------------------------------------------------------------------------------------

// A model map { agent: id } → why not, or null. `''` / null clear an entry.
function validateMap(map, where) {
  if (!isObj(map)) return `${where} must be an object like { "claude": "sonnet" }.`;
  for (const [agent, id] of Object.entries(map)) {
    if (FORBIDDEN_KEYS.has(agent) || !adapters.REGISTRY.some((a) => a.id === agent)) return `${where}: "${agent}" is not an agent spectoflow knows.`;
    if (!adapters.supportsModel(agent)) return `${where}: spectoflow cannot pick a model for ${agent} (no documented one-shot model flag) — it runs on its own default. Agents that can: ${modelAgents().join(', ')}.`;
    if (id === null || id === '') continue;
    if (!validId(id)) return `${where}: "${String(id).slice(0, 40)}" is not a valid model id (letters, digits and . _ : / [ ] # @ -, at most 100, not starting with "-").`;
  }
  return null;
}
// What a settings patch may carry → null when fine, else why not. `null` / `{}` clears the models.
function validate(raw) {
  if (raw === null || raw === undefined) return null;
  if (!isObj(raw)) return 'models must be an object like { "default": { "claude": "sonnet" } }.';
  for (const k of Object.keys(raw)) if (!['default', 'byPersona', 'byStep'].includes(k)) return `models: unknown key "${k}" (default, byPersona, byStep).`;
  if (raw.default !== undefined && raw.default !== null) { const e = validateMap(raw.default, 'models.default'); if (e) return e; }
  for (const level of ['byPersona', 'byStep']) {
    const t = raw[level];
    if (t === undefined || t === null) continue;
    if (!isObj(t)) return `models.${level} must be an object keyed by ${level === 'byPersona' ? 'persona' : 'step id'}.`;
    for (const [key, map] of Object.entries(t)) {
      if (!validKey(key)) return `models.${level}: "${String(key).slice(0, 40)}" is not a valid ${level === 'byPersona' ? 'persona name' : 'step id'}.`;
      const e = validateMap(map, `models.${level}.${key}`);
      if (e) return e;
    }
  }
  return null;
}
const cleanMap = (map) => {
  const out = {};
  for (const [agent, id] of Object.entries(isObj(map) ? map : {})) if (!FORBIDDEN_KEYS.has(agent) && adapters.supportsModel(agent) && validId(id)) out[agent] = id;
  return Object.keys(out).length ? out : null;
};
// The validated models, empty entries dropped → the object to store, or null when nothing is left (the key is then removed).
function clean(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  const d = cleanMap(raw.default);
  if (d) out.default = d;
  for (const level of ['byPersona', 'byStep']) {
    const t = {};
    for (const [key, map] of Object.entries(isObj(raw[level]) ? raw[level] : {})) {
      if (!validKey(key)) continue;
      const m = cleanMap(map);
      if (m) t[key] = m;
    }
    if (Object.keys(t).length) out[level] = t;
  }
  return Object.keys(out).length ? out : null;
}

// The model a run of `agent` gets → { id, source } or null. `ctx`: { explicit (the one chosen for this message), persona, step }.
// Reads the stored config tolerantly: an entry that is not valid is skipped, never an error.
function resolve(cfg, agent, ctx) {
  const c = ctx || {};
  if (typeof c.explicit === 'string' && c.explicit && validId(c.explicit)) return { id: c.explicit, source: 'message' };
  const m = cfg && isObj(cfg.models) ? cfg.models : null;
  if (!m) return null;
  const pick = (table, key, source) => {
    if (!key || !has(table, key) || !isObj(table[key]) || !has(table[key], agent)) return null;
    const id = table[key][agent];
    return validId(id) ? { id, source } : null;
  };
  return pick(m.byStep, c.step, 'models.byStep') || pick(m.byPersona, c.persona, 'models.byPersona') || pick({ default: m.default }, 'default', 'models.default');
}
// The same, for what the registry's own command would get (null when the agent takes no model flag).
const effective = (cfg, agent, ctx) => (adapters.supportsModel(agent) ? resolve(cfg, agent, ctx) : null);

// ---- the agent's own project file ------------------------------------------------------------------------------------------------------
// `default` is also what a session started in a terminal should run on, so it goes where the agent reads its project settings — ONE key
// merged into the file (never a rewrite), nothing written when it already holds the value, an unreadable file left alone.
//   Claude    .claude/settings.local.json → "model"   (personal and gitignored by Claude Code; `.claude/settings.json` would share it with the team)
//   Gemini    .gemini/settings.json → model.name
//   OpenCode  opencode.json → "model"  (provider/model)
//   Codex     .codex/config.toml → model = "…" — only printed: TOML is not edited here, and Codex reads that file for a trusted project only
//   Cursor, Copilot: no project-level file — the dashboard's own runs only.
const PROJECT_FILES = {
  claude: { file: '.claude/settings.local.json', keys: ['model'], ignore: true, note: 'personal and local, kept out of git; put "model" in .claude/settings.json instead to share it with the team' },
  gemini: { file: '.gemini/settings.json', keys: ['model', 'name'] },
  opencode: { file: 'opencode.json', keys: ['model'] },
};
const MANUAL = {
  codex: (id) => ({ file: '.codex/config.toml', line: `model = "${id}"`, note: 'Codex reads this file only for a trusted project; spectoflow does not edit TOML' }),
};

// A personal file we create is kept out of git: its line goes into the project's .gitignore (appended; created only in a git repository) unless
// the file is already ignored or listed. → true when .gitignore was changed.
function ensureIgnored(root, rel) {
  try {
    const gi = path.join(root, '.gitignore');
    const text = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : null;
    if (text === null && !fs.existsSync(path.join(root, '.git'))) return false;
    const dir = path.posix.dirname(rel);
    if (text !== null && text.split(/\r?\n/).some((l) => { const t = l.trim().replace(/^\//, ''); return t === rel || t === dir + '/' || t === dir; })) return false;
    try { require('child_process').execFileSync('git', ['check-ignore', '-q', rel], { cwd: root, stdio: 'ignore' }); return false; } catch { /* not ignored (or no git): add the line */ }
    fs.writeFileSync(gi, (text === null ? '' : text.replace(/\s*$/, '\n')) + `# personal agent settings (spectoflow model)\n${rel}\n`);
    return true;
  } catch { return false; }
}

function getAt(obj, keys) { let cur = obj; for (const k of keys) { if (!isObj(cur) || !has(cur, k)) return undefined; cur = cur[k]; } return cur; }
function indentOf(text) { const m = /\n([ \t]+)"/.exec(text); return m ? m[1] : 2; }

// Set (id) or clear (id null — only when the file still holds `prev`, the value we put there) the agent's project default.
// → { agent, status: 'written' | 'unchanged' | 'cleared' | 'refused' | 'manual' | 'none', file?, line?, message }. Never throws.
function setProjectDefault(root, agent, id, prev) {
  try {
    if (MANUAL[agent]) {
      if (!id) return { agent, status: 'none', message: `${agent}: nothing to undo (its project file is not edited by spectoflow).` };
      const m = MANUAL[agent](id);
      return { agent, status: 'manual', file: m.file, line: m.line, message: `${agent}: add ${m.line} to ${m.file} for terminal sessions (${m.note}).` };
    }
    const spec = PROJECT_FILES[agent];
    if (!spec) return { agent, status: 'none', message: `${agent}: no project-level model file — the model applies to dashboard runs only.` };
    const fp = path.join(root, spec.file);
    // OpenCode also reads opencode.jsonc (comments allowed): a file we cannot rewrite without losing them is not touched.
    if (agent === 'opencode' && !fs.existsSync(fp) && fs.existsSync(path.join(root, 'opencode.jsonc'))) {
      return id ? { agent, status: 'manual', file: 'opencode.jsonc', line: `"model": "${id}"`, message: `opencode: opencode.jsonc exists (comments are kept by hand): add "model": "${id}" to it.` } : { agent, status: 'none', message: 'opencode: nothing to undo.' };
    }
    let obj = {}, indent = 2, existed = false;
    if (fs.existsSync(fp)) {
      existed = true;
      const text = fs.readFileSync(fp, 'utf8');
      try { obj = text.trim() ? JSON.parse(text) : {}; } catch (e) { return { agent, status: 'refused', file: spec.file, message: `${spec.file} is not valid JSON (${e.message}): left untouched — set the model there yourself.` }; }
      if (!isObj(obj)) return { agent, status: 'refused', file: spec.file, message: `${spec.file} is not a JSON object: left untouched.` };
      indent = indentOf(text);
    }
    const cur = getAt(obj, spec.keys);
    if (id) {
      if (cur === id) return { agent, status: 'unchanged', file: spec.file, message: `${spec.file} already says ${id}.` };
      let at = obj;
      for (const k of spec.keys.slice(0, -1)) {
        if (!has(at, k)) at[k] = {};
        if (!isObj(at[k])) return { agent, status: 'refused', file: spec.file, message: `${spec.file}: "${k}" is not an object: left untouched.` };
        at = at[k];
      }
      at[spec.keys[spec.keys.length - 1]] = id;
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, JSON.stringify(obj, null, indent) + '\n');
      const ignored = spec.ignore ? ensureIgnored(root, spec.file) : false;
      return { agent, status: 'written', file: spec.file, ...(ignored ? { gitignore: true } : {}), message: `${spec.file} → ${spec.keys.join('.')} = ${id}${spec.note ? ` (${spec.note}${ignored ? '; added to .gitignore' : ''})` : ''}.` };
    }
    // Clearing: only what we wrote is taken back.
    if (!existed || cur === undefined || cur !== prev) return { agent, status: 'unchanged', file: spec.file, message: `${spec.file} left as it is.` };
    let at = obj; const chain = [obj];
    for (const k of spec.keys.slice(0, -1)) { at = at[k]; chain.push(at); }
    delete at[spec.keys[spec.keys.length - 1]];
    for (let i = spec.keys.length - 2; i >= 0 && Object.keys(chain[i + 1]).length === 0; i--) delete chain[i][spec.keys[i]];
    fs.writeFileSync(fp, JSON.stringify(obj, null, indent) + '\n');
    return { agent, status: 'cleared', file: spec.file, message: `${spec.file}: the model was removed.` };
  } catch (e) {
    return { agent, status: 'refused', message: `${agent}: could not update its project file (${e.message}).` };
  }
}
// The dashboard (or the CLI) changed models.default: bring each agent's project file along. → results, only for agents that changed.
function syncDefaults(root, before, after) {
  const b = isObj(before) ? before : {}, a = isObj(after) ? after : {};
  const out = [];
  for (const agent of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (!adapters.supportsModel(agent)) continue;
    const was = validId(b[agent]) ? b[agent] : null, now = validId(a[agent]) ? a[agent] : null;
    if (was === now) continue;
    out.push(setProjectDefault(root, agent, now, was));
  }
  return out;
}

// ---- lists ----------------------------------------------------------------------------------------------------------------------------

const CLAUDE_ALIASES = [
  { id: 'default', label: 'default' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }, { id: 'fable', label: 'Fable' },
  { id: 'opusplan', label: 'Opus plan' }, { id: 'sonnet[1m]', label: 'Sonnet 1M' }, { id: 'opus[1m]', label: 'Opus 1M' },
];
const STATIC = { claude: CLAUDE_ALIASES };
const SEEN = { claude: /^claude/i, codex: /^(gpt|o\d|codex)/i, gemini: /^gemini/i };
const CACHE_TTL_MS = 3600 * 1000;
const EXEC_TIMEOUT_MS = 5000;

const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
const dedupe = (list) => { const seen = new Set(); return list.filter((m) => m && validId(m.id) && !seen.has(m.id) && seen.add(m.id)); };

// Parse an agent's own listing. codex: `codex debug models` JSON (only `visibility: "list"`), the others: one id per line, optionally "id - label".
function parseCliOutput(agent, text) {
  if (agent === 'codex') {
    let j; try { j = JSON.parse(text); } catch { return []; }
    return dedupe((Array.isArray(j && j.models) ? j.models : []).filter((m) => m && m.visibility === 'list' && typeof m.slug === 'string').map((m) => ({ id: m.slug, label: typeof m.display_name === 'string' ? m.display_name.slice(0, 80) : m.slug })));
  }
  const out = [];
  for (const raw of stripAnsi(text).split(/\r?\n/)) {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._:/[\]#@-]*)(?:\s+-\s+(.+?))?\s*(?:\(.*\))?\s*$/.exec(raw);
    if (m) out.push({ id: m[1], label: (m[2] || m[1]).slice(0, 80) });
  }
  return dedupe(out);
}
const CLI_LIST = { codex: ['codex', ['debug', 'models']], opencode: ['opencode', ['models']], cursor: ['cursor-agent', ['models']] };

function run(file, args, exec) {
  return new Promise((resolve) => {
    try { exec(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout || ''))); }
    catch { resolve(null); }
  });
}

// The cache of the CLI listings and the provider listings: one file in the dashboard workspace, written atomically, an hour.
function cachePath() { return path.join(require('./workspace').dir(), 'models-cache.json'); }
function readCache() { try { const j = JSON.parse(fs.readFileSync(cachePath(), 'utf8')); return isObj(j) ? j : {}; } catch { return {}; } }
function writeCache(c) {
  try {
    const fp = cachePath(); fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c)); fs.renameSync(tmp, fp);
  } catch { /* a cache that cannot be written is only a slower next call */ }
}
const fresh = (e, now) => isObj(e) && typeof e.at === 'number' && now - e.at < CACHE_TTL_MS && Array.isArray(e.models);

// The provider's own list — only on an explicit refresh, only when the hub's environment already holds the key. The key goes into a header of
// ONE request to the provider's own host: never logged, never returned, never stored.
const API = {
  claude: { env: 'ANTHROPIC_API_KEY', url: 'https://api.anthropic.com/v1/models?limit=100', headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }), pick: (j) => (Array.isArray(j && j.data) ? j.data.map((m) => ({ id: m.id, label: m.display_name || m.id })) : []) },
  codex: { env: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1/models', headers: (k) => ({ authorization: `Bearer ${k}` }), pick: (j) => (Array.isArray(j && j.data) ? j.data.filter((m) => /^(gpt|o\d|codex)/i.test(m.id)).map((m) => ({ id: m.id, label: m.id })) : []) },
};
async function fetchApi(agent, env, fetchFn) {
  const a = API[agent];
  if (!a) return { error: `no provider listing for ${agent}` };
  const key = env && env[a.env];
  if (!key) return { error: `${a.env} is not set in the hub's environment` };
  try {
    const res = await (fetchFn || fetch)(a.url, { headers: a.headers(key), signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { error: `the provider answered ${res.status}` };
    return { models: dedupe(a.pick(await res.json())).slice(0, 300) };
  } catch (e) { return { error: 'the provider could not be reached' }; }
}

// What can be picked for `agent` → { agent, supported, current, groups: [{ id: 'alias' | 'cli' | 'api' | 'seen', models: [{ id, label }] }], apiAvailable, apiError? }.
// opts: { remote (a caller on the online relay: nothing is run, nothing is fetched — static + cache + what was seen), refresh (ask the provider too),
// exec / fetch / env / now (injectable), seen (runtime.usage.byModel keys) }.
async function list(root, agent, cfg, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const env = o.env || process.env, exec = o.exec || execFile;
  const supported = adapters.supportsModel(agent);
  const res = { agent, supported, current: supported ? resolve(cfg, agent, {}) : null, groups: [], apiAvailable: !!(API[agent] && env[API[agent].env] && !o.remote) };
  if (!supported) return res;
  const used = new Set();
  const add = (id, models) => { const m = dedupe(models).filter((x) => !used.has(x.id)); m.forEach((x) => used.add(x.id)); if (m.length) res.groups.push({ id, models: m }); };
  add('alias', STATIC[agent] || []);
  const cache = readCache(); const mine = isObj(cache[agent]) ? cache[agent] : {};
  let dirty = false;
  const spec = CLI_LIST[agent];
  if (spec) {
    let cli = fresh(mine.cli, now) ? mine.cli : null;
    if (!cli && !o.remote && require('./detect').binOnPath(spec[0])) {
      const text = await run(spec[0], spec[1], exec);
      if (text !== null) { cli = { at: now, models: parseCliOutput(agent, text) }; mine.cli = cli; dirty = true; }
    }
    if (!cli && isObj(mine.cli) && Array.isArray(mine.cli.models)) cli = mine.cli; // stale beats nothing
    if (cli) add('cli', cli.models);
  }
  if (o.refresh && !o.remote) {
    const r = await fetchApi(agent, env, o.fetch);
    if (r.models) { mine.api = { at: now, models: r.models }; dirty = true; } else res.apiError = r.error;
  }
  if (isObj(mine.api) && Array.isArray(mine.api.models)) add('api', mine.api.models);
  if (dirty) { cache[agent] = mine; writeCache(cache); }
  const pat = SEEN[agent];
  if (pat) add('seen', (o.seen || []).filter((id) => pat.test(id)).map((id) => ({ id, label: id })));
  return res;
}
// Is `id` something spectoflow has seen for `agent`? Static aliases, the cache and the models seen in runs — NO process is run and nothing is fetched
// (used for the advisory "this id is not in the list; a custom id is fine"). null = the list is empty: nothing can be said.
function known(agent, id, seen) {
  const ids = new Set((STATIC[agent] || []).map((m) => m.id));
  const mine = readCache()[agent];
  if (isObj(mine)) for (const k of ['cli', 'api']) if (isObj(mine[k]) && Array.isArray(mine[k].models)) mine[k].models.forEach((m) => ids.add(m.id));
  const pat = SEEN[agent];
  if (pat) (seen || []).filter((x) => pat.test(x)).forEach((x) => ids.add(x));
  return ids.size ? ids.has(id) : null;
}

module.exports = { ID_RE, validId, validKey, validate, clean, resolve, effective, setProjectDefault, syncDefaults, list, known, parseCliOutput, modelAgents, PROJECT_FILES, CLAUDE_ALIASES, CACHE_TTL_MS };
