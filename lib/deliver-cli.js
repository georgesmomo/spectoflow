'use strict';
/*
 * `spectoflow deliver` and `spectoflow env` — local delivery from the terminal (D83). Both for a person and for an
 * agent (the deploy skill calls `spectoflow deliver`): text output reads like a log, `--json` is for scripts.
 *
 *   spectoflow deliver [--env=<name>] [--json]            build, bring up, health-check and smoke-test an environment
 *   spectoflow env [list] [--json]                        the environments and the last delivery
 *   spectoflow env add <name> [--type=compose|ssh|coolify|dokploy|vercel|netlify|cloudflare-pages|render] [--file=…] [--url=…] [--health=/…] [--smoke=auto|http|playwright|none]
 *                             [--timeout=<sec>] [--host=… --user=… --path=… [--port=N]]
 *                             coolify: --api=https://… --uuid=…      dokploy: --api=https://… --application=<id> | --compose=<id>
 *                             vercel:  [--prod] [--org=team_… --project=prj_…]
 *                             netlify: [--prod] [--site=<name|id>] [--dir=<folder>] [--no-build]
 *                             cloudflare-pages: --project=<name> [--prod] [--branch=<b>] [--account=<id>] [--dir=<folder>] [--no-build]
 *                             render:  --service=srv-… [--api=https://…] [--clear-cache]      all of them: [--token-env=NAME]
 *   spectoflow env trust <name>      allow a platform environment to use its token on this machine (env add does it)
 *   spectoflow env remove <name>
 *
 * Exit code: 0 delivered, 1 anything else (the reason code is in the output and in `--json`).
 */
const fs = require('fs');
const path = require('path');
const environments = require('./environments');
const deliver = require('./deliver');
const policy = require('./policy');
const platforms = require('./platforms');

const VALUE_FLAGS = new Set(['env', 'type', 'file', 'url', 'health', 'smoke', 'timeout', 'host', 'user', 'port', 'path', 'api', 'uuid', 'application', 'compose', 'org', 'project', 'token-env', 'site', 'account', 'branch', 'dir', 'service']);

function parseArgs(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (VALUE_FLAGS.has(name)) flags[name] = eq > 0 ? a.slice(eq + 1) : (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--') ? argv[++i] : '');
    else flags[name] = true;
  }
  return { flags, pos };
}

// Ask on the terminal; no terminal (an agent's shell, a pipe, CI) = no approval.
async function ttyApprove(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(`\n  ${question} [y/N] `, resolve));
  rl.close();
  return /^y(es)?$/i.test(String(answer).trim());
}

const secs = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

function tailLines(text, n = 14) { return String(text || '').trim().split('\n').slice(-n).map((l) => '      ' + l).join('\n'); }

async function doDeliver(root, a, c, out, extra) {
  const json = !!a.flags.json;
  const picked = environments.pick(root, a.flags.env || undefined);
  // Policy (D87): some deliveries need the user's explicit approval whatever the autonomy mode (policy.md `gate` rules). An agent
  // running this command has no terminal to answer on, so it is refused; a person at a terminal is asked.
  if (picked.env) {
    const reasons = policy.deliverGate(root, picked.env);
    if (reasons.length) {
      const ask = extra && Object.prototype.hasOwnProperty.call(extra, 'approve') ? extra.approve : ttyApprove;
      const why = reasons.join('; ');
      if (!(await ask(`Deliver to ${picked.env.name} (${picked.env.type})? Policy asks: ${why}`))) {
        const result = { ok: false, code: 'policy-approval', reason: `policy: delivering to ${picked.env.name} needs the user's approval (${why}). Ask them to run \`spectoflow deliver --env=${picked.env.name}\` themselves, or use the Deliver button in the dashboard.` };
        if (json) out(JSON.stringify(result, null, 2)); else out(`\n  ${c.y('!')} ${c.bold(result.code)}: ${result.reason}\n`);
        return 1;
      }
    }
  }
  if (!json && picked.env) {
    const e = picked.env;
    out(`\n  ${c.bold('spectoflow deliver')} ${c.dim('—')} ${c.cy(e.name)} ${c.dim(platforms.isPlatform(e.type) ? `(${platforms.describe(e)})` : e.type === 'ssh' ? `(ssh ${e.user}@${e.host}:${e.path})` : `(compose ${e.file}${e.implicit ? ', detected' : ''})`)}\n`);
  }
  const result = await deliver.run(root, {
    ...(extra || {}),
    env: a.flags.env || undefined,
    onStep: json ? undefined : (s) => out(`  ${s.skipped ? c.dim('○') : s.ok ? c.g('✓') : c.y('✗')} ${s.name.padEnd(13)} ${c.dim(secs(s.ms))}${s.note ? c.dim('  ' + s.note) : ''}`),
  });
  if (json) { out(JSON.stringify(result, null, 2)); return result.ok ? 0 : 1; }
  if (result.ok) {
    const h = result.health, sm = result.smoke;
    out('');
    if (h) out(`  ${c.dim('health')} ${h.url} → ${h.status} ${c.dim(`(${h.attempts} attempt${h.attempts === 1 ? '' : 's'}, ${secs(h.ms)})`)}`);
    if (sm && !sm.skipped) out(`  ${c.dim('smoke ')} ${sm.kind}${sm.spec ? ' ' + sm.spec : sm.bytes ? ` (200, ${sm.bytes} bytes)` : ''}`);
    out(`\n  ${c.g('✓')} delivered to ${c.bold(result.env)}${result.url ? ` — ${c.cy(result.url)}` : ''} ${c.dim(`in ${secs(result.durationMs)}`)}\n`);
    return 0;
  }
  out(`\n  ${c.y('!')} ${c.bold(result.code)}${result.failedStep ? c.dim(` (step ${result.failedStep})`) : ''}: ${result.reason}`);
  if (result.output) out(`${c.dim(tailLines(result.output))}`);
  out('');
  return 1;
}

function doList(root, a, c, out) {
  const st = deliver.status(root);
  if (a.flags.json) { out(JSON.stringify({ environments: st.environments, errors: st.errors, last: st.last }, null, 2)); return 0; }
  out(`\n  ${c.bold('spectoflow env')} ${c.dim('— where this project is delivered (.spectoflow/config.json → environments)')}\n`);
  if (!st.environments.length) out(`  ${c.dim('none yet')} — a Docker Compose project: ${c.g('spectoflow env add local --url=http://localhost:3000 --health=/health')}\n            a server over ssh:      ${c.g('spectoflow env add vps --host=app.example.com --user=deploy --path=/srv/app --url=https://app.example.com')}`);
  for (const e of st.environments) {
    const where = e.where || (e.type === 'ssh' ? `ssh ${e.user}@${e.host}:${e.path}` : `compose ${e.file}${e.implicit ? c.dim(' (detected, not in config.json)') : ''}`);
    out(`  ${c.cy(e.name.padEnd(10))} ${where.padEnd(34)} ${e.url ? e.url + (e.health || '') : c.dim('no url')}${e.trusted === false ? '  ' + c.y(`not allowed on this machine yet: spectoflow env trust ${e.name}`) : ''}`);
  }
  for (const er of st.errors) out(`  ${c.y('!')} ${er.name}: ${er.message}`);
  if (st.last) out(`\n  ${c.dim('last delivery')} ${st.last.env} — ${st.last.ok ? c.g('healthy') : c.y(`${st.last.code}`)} ${c.dim(st.last.endedAt || st.last.startedAt || '')}`);
  out(`\n  ${c.g('spectoflow deliver [--env=<name>]')}   ${c.g('spectoflow env add|remove <name>')}\n`);
  return 0;
}

// Keep the project card (stack, commands, how it is delivered) in step — only when one is already saved.
function refreshCard(root) {
  try { const card = require('./project-card'); if (card.status(root).saved) card.write(root); } catch { /* the card is a convenience */ }
}

// What stands between a configured environment and an agent delivering it through the workflow, or null.
function deliverStepHint(root) {
  try {
    const st = require('./store').readWorkflow(root).find((x) => x.name === 'Deliver');
    if (!st) return null;
    if (!require('./modules').stepResolves(root, st)) return 'the Deliver step needs the devops module: spectoflow add devops';
    if (!st.enabled) return 'the Deliver step is off in .spectoflow/workflow.md — switch it on (Workflow tab) to let your agent deliver';
  } catch { /* no workflow to look at */ }
  return null;
}

function doAdd(root, a, c, out) {
  const name = a.pos[0];
  if (!name) { out(`${c.y('!')} Usage: spectoflow env add <name> [--type=compose|ssh] [--url=…] [--health=/…] [--file=…] [--host=… --user=… --path=…]`); return 1; }
  const f = a.flags;
  const fields = { type: f.type || (f.host ? 'ssh' : f.service ? 'render' : f.site ? 'netlify' : f.api ? (f.uuid ? 'coolify' : 'dokploy') : 'compose') };
  for (const k of ['file', 'url', 'health', 'smoke', 'host', 'user', 'path', 'api', 'uuid']) if (f[k]) fields[k] = f[k];
  if (f.port) fields.port = Number(f.port);
  if (f.timeout) fields.timeoutSec = Number(f.timeout);
  if (f.application) fields.applicationId = f.application;
  if (f.compose) fields.composeId = f.compose;
  if (f.org) fields.orgId = f.org;
  if (f.project) fields[fields.type === 'cloudflare-pages' ? 'project' : 'projectId'] = f.project; // Vercel's is a project id, Cloudflare Pages' a project name
  if (f.site) fields.site = f.site;
  if (f.service) fields.serviceId = f.service;
  if (f.account) fields.accountId = f.account;
  if (f.branch) fields.branch = f.branch;
  if (f.dir) fields.dir = f.dir;
  if (f['no-build']) fields.build = false;
  if (f['clear-cache'] && fields.type === 'render') fields.clearCache = true;
  if (f['token-env']) fields.tokenEnv = f['token-env'];
  if (f.prod) fields.production = true;
  if (f.force && fields.type === 'coolify') fields.force = true;
  let added;
  try { added = environments.add(root, name, fields); } catch (e) { out(`${c.y('!')} ${e.message}`); return 1; }
  // The person typing this is the one who decides where a token may be sent: a platform environment added here is allowed on this machine.
  if (platforms.isPlatform(added.env.type)) platforms.trust(root, added.env);
  refreshCard(root);
  out(`${c.g('✓')} environment ${c.bold(name)} saved in .spectoflow/config.json ${c.dim('— deliver it: spectoflow deliver --env=' + name)}`);
  if (platforms.isPlatform(added.env.type)) {
    const own = added.env.type === 'netlify' || added.env.type === 'cloudflare-pages';
    out(`  ${c.dim('·')} ${c.dim(own ? 'signed in with the CLI (Connections tab), or the token from $' + added.env.tokenEnv + ' when it is set; it is never written to config.json' : 'the token is read from $' + added.env.tokenEnv + ' (export it in the shell that runs spectoflow; it is never written to config.json)')}`);
  }
  const hint = deliverStepHint(root);
  if (hint) out(`  ${c.dim('·')} ${c.dim(hint)}`);
  return 0;
}

function doTrust(root, a, c, out) {
  const name = a.pos[0];
  if (!name) { out(`${c.y('!')} Usage: spectoflow env trust <name>`); return 1; }
  const picked = environments.pick(root, name);
  if (picked.error) { out(`${c.y('!')} ${picked.error}`); return 1; }
  if (!platforms.isPlatform(picked.env.type)) { out(`${c.dim('·')} "${name}" is a ${picked.env.type} environment: there is nothing to allow.`); return 0; }
  platforms.trust(root, picked.env);
  out(`${c.g('✓')} ${c.bold(name)} may use $${picked.env.tokenEnv} on this machine: ${platforms.describe(picked.env)}`);
  return 0;
}

function doRemove(root, a, c, out) {
  const name = a.pos[0];
  if (!name) { out(`${c.y('!')} Usage: spectoflow env remove <name>`); return 1; }
  const r = environments.remove(root, name);
  if (r.removed) refreshCard(root);
  out(r.removed ? `${c.g('✓')} environment ${c.bold(name)} removed from .spectoflow/config.json` : `${c.dim('·')} no environment named "${name}" in config.json`);
  return 0;
}

async function run(argv, root, c, out, extra) {
  const cmd = argv[0];
  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  if (cmd === 'deliver') return doDeliver(root, parseArgs(argv.slice(1)), c, out, extra);
  const sub = argv[1] && !argv[1].startsWith('--') ? argv[1] : 'list';
  const rest = parseArgs(argv.slice(sub === 'list' && (!argv[1] || argv[1].startsWith('--')) ? 1 : 2));
  if (sub === 'list') return doList(root, rest, c, out);
  if (sub === 'add') return doAdd(root, rest, c, out);
  if (sub === 'trust') return doTrust(root, rest, c, out);
  if (sub === 'remove' || sub === 'rm') return doRemove(root, rest, c, out);
  out(`Usage: spectoflow env [list] | add <name> [--url=…] … | trust <name> | remove <name>   (spectoflow env --help)`);
  return 1;
}

// deliverOpts: passed to deliver.run (an injected exec / http — tests).
function main(argv, { cwd = process.cwd(), c, out = console.log, deliverOpts } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String, amber: String };
  return run(argv, cwd, color, out, deliverOpts).then((code) => code || 0, (e) => { out(`${color.y('!')} ${e.message}`); return 1; });
}

module.exports = { main, parseArgs };
