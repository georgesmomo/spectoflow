'use strict';
/*
 * `spectoflow model` — pick the model an agent runs, from a terminal (D97a); the same thing as Personalize → Models.
 *
 *   spectoflow model show [--json]                          what is configured (config.json → models)
 *   spectoflow model list [--agent <a>] [--refresh] [--json]   what can be picked (aliases, the agent's own listing, models seen; --refresh asks the provider's API when its key is in the environment)
 *   spectoflow model set <agent> <id> [--persona <name> | --step <id>]
 *   spectoflow model unset <agent> [--persona <name> | --step <id>]
 *
 * It writes config.json → models (one key, the rest of the file as it is; an unreadable file is refused) — and, for the project default,
 * the agent's own project file when it has one (lib/models.js setProjectDefault), so the terminal session follows it. A custom id is accepted;
 * one that is in none of the lists only gets a remark.
 */
const fs = require('fs');
const path = require('path');
const adapters = require('./adapters');
const modelsLib = require('./models');

const plain = { g: String, y: String, dim: String, bold: String, cy: String };

function parse(argv) {
  const a = { pos: [], flags: {}, json: false, refresh: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--refresh') a.refresh = true;
    else if (/^--(persona|step|agent)(=|$)/.test(t)) {
      const k = t.slice(2).split('=')[0];
      a.flags[k] = t.includes('=') ? t.slice(t.indexOf('=') + 1) : argv[++i];
    } else if (t.startsWith('--')) a.unknown = a.unknown || t;
    else a.pos.push(t);
  }
  return a;
}

function readConfig(cwd) {
  const cp = path.join(cwd, '.spectoflow', 'config.json');
  if (!fs.existsSync(cp)) return { error: 'No spectoflow project here. Run: spectoflow init' };
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(cp, 'utf8')); } catch (e) { return { error: `.spectoflow/config.json is not valid JSON (${e.message}): left untouched — fix it first.` }; }
  return { cfg, cp };
}

// The models after `set` / `unset` — a pure edit of the stored object. → { models, scope }
function edit(models, { agent, id, persona, step }) {
  const m = JSON.parse(JSON.stringify(models && typeof models === 'object' ? models : {}));
  const level = persona ? 'byPersona' : step ? 'byStep' : 'default';
  const key = persona || step;
  const target = level === 'default' ? (m.default = m.default || {}) : ((m[level] = m[level] || {})[key] = (m[level][key] || {}));
  if (id) target[agent] = id; else delete target[agent];
  return { models: m, level, key };
}

async function main(argv, { cwd = process.cwd(), c, out = console.log, now, exec, fetch: fetchFn, env } = {}) {
  const color = c || plain;
  const a = parse(argv);
  const sub = a.pos[0] || 'show';
  const loaded = readConfig(cwd);
  if (loaded.error) { out(a.json ? JSON.stringify({ ok: false, error: loaded.error }) : `${color.y('!')} ${loaded.error}`); return 1; }
  const { cfg, cp } = loaded;
  const fail = (msg) => { out(a.json ? JSON.stringify({ ok: false, error: msg }) : `${color.y('!')} ${msg}`); return 1; };
  if (a.unknown) return fail(`unknown option ${a.unknown} (spectoflow model --help)`);

  if (sub === 'show') {
    const m = modelsLib.clean(cfg.models) || {};
    const rows = adapters.REGISTRY.filter((x) => typeof x.modelArgs === 'function').map((x) => ({ agent: x.id, label: x.label, default: (m.default && m.default[x.id]) || null }));
    if (a.json) { out(JSON.stringify({ models: m, agents: rows, unsupported: adapters.REGISTRY.filter((x) => typeof x.modelArgs !== 'function').map((x) => x.id) }, null, 2)); return 0; }
    out(color.bold('Models') + color.dim('  — config.json → models; for a run: this message > step > persona > default > the agent\'s own default'));
    for (const r of rows) out(`  ${r.agent.padEnd(9)} ${r.default ? color.g(r.default) : color.dim('not set — the agent runs on its own default')}`);
    for (const [level, label] of [['byPersona', 'persona'], ['byStep', 'step']]) {
      for (const [key, map] of Object.entries(m[level] || {})) out(`  ${label} ${color.bold(key)}: ${Object.entries(map).map(([ag, id]) => `${ag} ${color.g(id)}`).join(', ')}`);
    }
    out(color.dim(`  ${adapters.REGISTRY.filter((x) => typeof x.modelArgs !== 'function').map((x) => x.id).join(', ')}: no documented one-shot model flag — spectoflow cannot pick a model for them.`));
    out(`\n  ${color.g('spectoflow model set <agent> <id> [--persona X | --step Y]')}   ${color.g('spectoflow model list')}`);
    return 0;
  }

  if (sub === 'list') {
    const agent = a.flags.agent || cfg.agent || 'claude';
    if (!adapters.REGISTRY.some((x) => x.id === agent)) return fail(`unknown agent: ${agent}`);
    const store = require('./store');
    const seen = Object.keys(((store.readRuntime(cwd).usage) || {}).byModel || {});
    const r = await modelsLib.list(cwd, agent, cfg, { refresh: a.refresh, seen, now, exec, fetch: fetchFn, env });
    if (a.json) { out(JSON.stringify(r, null, 2)); return 0; }
    if (!r.supported) return fail(`${agent}: spectoflow cannot pick a model for it (no documented one-shot model flag).`);
    const names = { alias: 'aliases', cli: `${agent}'s own list`, api: 'the provider\'s API', seen: 'seen in this project\'s runs' };
    out(color.bold(`Models for ${agent}`) + (r.current ? color.dim(`  — now: ${r.current.id} (${r.current.source})`) : color.dim('  — none set: the agent\'s own default')));
    for (const g of r.groups) {
      out(color.dim(`  ${names[g.id] || g.id}`));
      for (const m of g.models) out(`    ${color.g(m.id)}${m.label && m.label !== m.id ? color.dim(`  ${m.label}`) : ''}`);
    }
    if (r.apiError) out(color.y(`  provider list: ${r.apiError}`));
    if (!a.refresh && r.apiAvailable) out(color.dim('  spectoflow model list --refresh   also asks the provider\'s API (its key is in this environment)'));
    out(color.dim('  Any other id works too: spectoflow model set ' + agent + ' <id>'));
    return 0;
  }

  if (sub === 'set' || sub === 'unset') {
    const [, agent, id] = a.pos;
    const { persona, step } = a.flags;
    if (!agent) return fail(`which agent? spectoflow model ${sub} <agent>${sub === 'set' ? ' <id>' : ''} [--persona X | --step Y]`);
    if (!adapters.REGISTRY.some((x) => x.id === agent)) return fail(`unknown agent: ${agent} (${adapters.REGISTRY.map((x) => x.id).join(', ')})`);
    if (!adapters.supportsModel(agent)) return fail(`spectoflow cannot pick a model for ${agent}: it has no documented one-shot model flag, so it runs on its own default. Agents that can: ${modelsLib.modelAgents().join(', ')}.`);
    if (persona && step) return fail('give --persona or --step, not both.');
    if (persona !== undefined && !modelsLib.validKey(persona)) return fail(`"${persona}" is not a valid persona name.`);
    if (step !== undefined && !modelsLib.validKey(step)) return fail(`"${step}" is not a valid step id.`);
    if (sub === 'set') {
      if (!id) return fail(`which model? spectoflow model set ${agent} <id>   (spectoflow model list --agent ${agent})`);
      if (!modelsLib.validId(id)) return fail(`"${id.slice(0, 40)}" is not a valid model id (letters, digits and . _ : / [ ] # @ -, at most 100, not starting with "-").`);
    }
    const prevDefault = (modelsLib.clean(cfg.models) || {}).default;
    const e = edit(cfg.models, { agent, id: sub === 'set' ? id : null, persona, step });
    const err = modelsLib.validate(e.models);
    if (err) return fail(err);
    const next = modelsLib.clean(e.models);
    const before = JSON.stringify(cfg.models || null), after = JSON.stringify(next);
    const changed = before !== after;
    if (changed) {
      if (next) cfg.models = next; else delete cfg.models;
      fs.writeFileSync(cp, JSON.stringify(cfg, null, 2) + '\n');
    }
    let files = [];
    if (e.level === 'default') files = modelsLib.syncDefaults(cwd, prevDefault, next && next.default);
    // A project file the first time around when config.json already said so (the file is what the terminal reads): set again repairs it.
    if (e.level === 'default' && sub === 'set' && !files.length) files = [modelsLib.setProjectDefault(cwd, agent, id, undefined)];
    const store = require('./store');
    const advisory = sub === 'set' && modelsLib.known(agent, id, Object.keys(((store.readRuntime(cwd).usage) || {}).byModel || {})) === false;
    const where = e.level === 'default' ? 'the project default' : e.level === 'byPersona' ? `persona ${e.key}` : `step ${e.key}`;
    if (a.json) { out(JSON.stringify({ ok: true, changed, agent, model: sub === 'set' ? id : null, scope: e.level, ...(e.key ? { key: e.key } : {}), files, ...(advisory ? { advisory: 'not in the lists spectoflow knows — a custom id is fine' } : {}) }, null, 2)); return 0; }
    out(`${color.g('✓')} ${agent}: ${sub === 'set' ? `${color.bold(id)} for ${where}` : `${where} no longer has a model`}${changed ? '' : ' (it already was)'} — config.json → models.`);
    if (advisory) out(color.dim(`  ${id} is not in the lists spectoflow knows (spectoflow model list --agent ${agent}) — a custom id is fine; the agent will say if it does not exist.`));
    for (const f of files) out(`  ${f.status === 'refused' ? color.y('!') : color.dim('·')} ${f.message}`);
    if (e.level !== 'default') out(color.dim('  Applies to runs the dashboard starts; a terminal session picks the model itself.'));
    return 0;
  }

  return fail(`unknown subcommand "${sub}" — spectoflow model show | list | set <agent> <id> | unset <agent>`);
}

module.exports = { main, edit, parse };
