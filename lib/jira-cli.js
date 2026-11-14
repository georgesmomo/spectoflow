'use strict';
/*
 * `spectoflow import jira` — bring Jira Cloud issues into the project as tasks (D88, d12; lib/jira.js says how they are mapped).
 * It runs on the machine that has the project, so the markdown is written here — nothing about a Jira issue goes through a server.
 *
 *   spectoflow import jira login --site=https://your-team.atlassian.net --email=you@example.com   (the token: $JIRA_API_TOKEN,
 *                                                       --token-stdin, or typed — it is never an argument) → ~/.spectoflow/jira.json, mode 0600
 *   spectoflow import jira logout
 *   spectoflow import jira projects                     the projects this account can see
 *   spectoflow import jira filters                      its saved filters (with their JQL)
 *   spectoflow import jira (--project=KEY | --epic=KEY | --filter=ID | --jql="…" | --pick)
 *                          [--all] [--as=task|request] [--update] [--dry-run] [--limit=N] [--json]
 *
 *   --all      also what is already Done (the default leaves it out for --project / --epic)
 *   --as       `request` files the not-started issues as requests to analyse (Requests tab) instead of todo tasks
 *   --update   an issue imported before gets its title and status refreshed (never moved backwards); without it, it is left as it is
 *   --dry-run  say what would be imported, write nothing
 *   --pick     choose a project or a saved filter from a numbered list (needs a terminal)
 */
const fs = require('fs');
const path = require('path');
const jira = require('./jira');

const VALUE_FLAGS = new Set(['site', 'email', 'project', 'epic', 'filter', 'jql', 'as', 'limit']);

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

// Ask on the terminal (muted when `secret`); no terminal → null. `answer` is injectable for tests.
async function ask(question, { secret = false } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const readline = require('readline');
  const muted = { write: (s) => { if (!secret) process.stdout.write(s); }, end() {} };
  const rl = readline.createInterface({ input: process.stdin, output: secret ? muted : process.stdout, terminal: true });
  process.stdout.write(question);
  const answer = await new Promise((resolve) => rl.question('', resolve));
  rl.close();
  if (secret) process.stdout.write('\n');
  return String(answer).trim();
}
async function readStdin() { const chunks = []; for await (const c of process.stdin) chunks.push(c); return Buffer.concat(chunks).toString('utf8').trim(); }

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function run(argv, root, c, out, io) {
  // argv: ['import', 'jira', …]
  if (argv[0] !== 'import' || argv[1] !== 'jira') { out(`Usage: spectoflow import jira [login | logout | projects | filters | --project=KEY …]   (spectoflow import jira --help)`); return 1; }
  const sub = argv[2] && !argv[2].startsWith('--') ? argv[2] : null;
  const a = parseArgs(argv.slice(sub ? 3 : 2));
  const f = a.flags, json = !!f.json;
  const say = (text) => { if (!json) out(text); };

  if (sub === 'login') return login(a, c, out, io);
  if (sub === 'logout') { jira.clearCredentials(); out(`${c.g('✓')} the saved Jira credential is removed ${c.dim('(JIRA_API_TOKEN in your environment, if set, still applies)')}`); return 0; }
  if (sub && !['projects', 'filters'].includes(sub)) { out(`${c.y('!')} unknown command "${sub}" — login, logout, projects, filters, or the import flags`); return 1; }

  const creds = jira.loadCredentials(io.env);
  if (!creds) { out(`${c.y('!')} no Jira credential yet — run: spectoflow import jira login --site=https://your-team.atlassian.net --email=you@example.com`); return 1; }
  const client = jira.createClient({ site: creds.site, email: creds.email, token: creds.token, fetch: io.fetch });

  if (sub === 'projects') {
    const list = await client.projects();
    if (json) out(JSON.stringify({ projects: list }, null, 2)); else { out(`\n  ${c.bold('Jira projects')} ${c.dim(creds.site)}\n`); for (const p of list) out(`  ${c.cy(p.key.padEnd(10))} ${p.name}`); out(`\n  ${c.g('spectoflow import jira --project=KEY')}\n`); }
    return 0;
  }
  if (sub === 'filters') {
    const list = await client.filters();
    if (json) out(JSON.stringify({ filters: list }, null, 2)); else { out(`\n  ${c.bold('Jira filters')} ${c.dim(creds.site)}\n`); for (const x of list) out(`  ${c.cy(x.id.padEnd(8))} ${x.name}  ${c.dim(String(x.jql).slice(0, 90))}`); if (!list.length) out(`  ${c.dim('none')}`); out(`\n  ${c.g('spectoflow import jira --filter=ID')}\n`); }
    return 0;
  }

  // ---- import ----
  if (!fs.existsSync(path.join(root, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const as = f.as || 'task';
  if (!['task', 'request'].includes(as)) { out(`${c.y('!')} --as is task or request`); return 1; }
  let query = { project: f.project || null, epic: f.epic || null, jql: f.jql || null };
  if (f.filter) { const fl = await client.filter(f.filter); query = { jql: fl.jql }; say(`  ${c.dim('filter')} ${fl.name}`); }
  if (f.pick) {
    const picked = await pick(client, c, out, io);
    if (!picked) { out(`${c.y('!')} --pick needs a terminal — use --project=KEY, --filter=ID or --jql, or list them: spectoflow import jira projects | filters`); return 1; }
    query = picked;
  }
  const jql = jira.jqlFor({ ...query, all: !!f.all });
  say(`\n  ${c.bold('spectoflow import jira')} ${c.dim(creds.site)}\n  ${c.dim('jql')} ${jql}`);
  const limit = f.limit ? Math.min(Math.max(1, Number(f.limit) || 0), 2000) : undefined;
  const { issues, truncated } = await client.search(jql, limit ? { limit } : {});
  const report = jira.importIssues(root, issues, { site: creds.site, update: !!f.update, asRequest: as === 'request', dryRun: !!f['dry-run'] });
  report.found = issues.length; report.truncated = truncated; report.jql = jql;
  if (json) { out(JSON.stringify(report, null, 2)); return 0; }
  out(`  ${c.dim('found')} ${plural(issues.length, 'issue')}${truncated ? c.y(`  (stopped at ${issues.length}: more match — narrow the JQL or raise --limit)`) : ''}\n`);
  for (const x of report.created.slice(0, 40)) out(`  ${c.g(report.dryRun ? '+' : '✓')} ${c.cy(x.key.padEnd(10))} ${x.id ? x.id + '  ' : ''}${x.title} ${c.dim(`[${x.status}] ${x.phase}`)}`);
  if (report.created.length > 40) out(`  ${c.dim(`… and ${report.created.length - 40} more`)}`);
  for (const x of report.updated) out(`  ${c.y('↻')} ${c.cy(x.key.padEnd(10))} ${x.id}  ${c.dim('updated: ' + x.changes.join(', '))}`);
  const parts = [`${plural(report.created.length, 'task')} ${report.dryRun ? 'would be created' : 'created'}`, report.updated.length ? `${report.updated.length} updated` : null, report.unchanged.length ? `${report.unchanged.length} already there${f.update ? '' : ' (left as they are — --update refreshes them)'}` : null, report.epics.length ? `${plural(report.epics.length, 'epic')} used as phases, not as tasks` : null, report.skipped.length ? `${report.skipped.length} skipped` : null].filter(Boolean);
  out(`\n  ${c.g(report.dryRun ? '·' : '✓')} ${parts.join(' · ')}\n`);
  return 0;
}

async function login(a, c, out, io) {
  const f = a.flags;
  const site = f.site || (io.env.JIRA_SITE) || await ask('  Jira site (https://your-team.atlassian.net): ');
  const email = f.email || io.env.JIRA_EMAIL || await ask('  Atlassian account email: ');
  let token = io.env.JIRA_API_TOKEN;
  if (!token && f['token-stdin']) token = await readStdin();
  if (!token) token = await ask('  API token (id.atlassian.com/manage/api-tokens; not shown): ', { secret: true });
  if (!site || !email || !token) { out(`${c.y('!')} site, email and token are needed — give --site and --email, and the token in $JIRA_API_TOKEN or with --token-stdin`); return 1; }
  const addr = jira.siteAddress(site);
  if (!addr) { out(`${c.y('!')} the site must be the https address of your Jira Cloud, like https://your-team.atlassian.net`); return 1; }
  // Check it before keeping it: a typo should not become a saved credential.
  const who = await jira.createClient({ site: addr, email, token, fetch: io.fetch }).myself();
  jira.saveCredentials({ site: addr, email, token });
  out(`${c.g('✓')} signed in to ${c.bold(addr)} as ${c.bold(who.displayName || email)} ${c.dim('— saved in ' + jira.credFile() + ' (mode 0600), never in the project')}`);
  return 0;
}

// A numbered list of projects and filters → { project } | { jql } | null (no terminal / nothing chosen).
async function pick(client, c, out, io) {
  if (!io.ask && !(process.stdin.isTTY && process.stdout.isTTY)) return null;
  const asker = io.ask || ask;
  const [projects, filters] = await Promise.all([client.projects(), client.filters().catch(() => [])]);
  const items = [...projects.map((p) => ({ label: `project ${p.key} — ${p.name}`, query: { project: p.key } })), ...filters.map((x) => ({ label: `filter ${x.id} — ${x.name}`, query: { jql: x.jql } }))];
  if (!items.length) return null;
  items.forEach((it, i) => out(`  ${String(i + 1).padStart(3)}  ${it.label}`));
  const n = Number(await asker('\n  Import which? (number) '));
  return Number.isInteger(n) && items[n - 1] ? items[n - 1].query : null;
}

// io: { fetch, env, ask } — injected by tests.
function main(argv, { cwd = process.cwd(), c, out = console.log, fetch: fetchImpl, env = process.env, ask: askImpl } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String, amber: String };
  return run(argv, cwd, color, out, { fetch: fetchImpl, env, ask: askImpl }).then((code) => code || 0, (e) => { out(`${color.y('!')} ${e.message}`); return 1; });
}

module.exports = { main, parseArgs };
