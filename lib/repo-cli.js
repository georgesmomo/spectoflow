'use strict';
/*
 * `spectoflow repo` and `spectoflow ci` (D100a) — the terminal side of the Connections tab.
 *
 *   spectoflow repo [status] [--json]
 *   spectoflow repo create [--provider github|gitlab] [--name <name>] [--public] [--commit] [--message "<one line>"] [--dry-run] [--yes] [--json]
 *   spectoflow ci init [--provider github|gitlab] [--dry-run] [--new] [--json]
 *
 * `repo create` makes the repository with `gh` / `glab` (private unless --public) and pushes the current branch. It needs uncommitted work
 * to be committed first — or `--commit`, which commits it with the message you give (or a generated one) — and it needs a PERSON at a
 * terminal: an agent's shell has none, so it is refused there (the same rule as `flow approve`, D88/D90); `--dry-run` shows the plan and
 * works anywhere. `ci init` writes the CI file from what the project has and never overwrites one (`--new` writes `<file>.new` beside it).
 * Exit code: 0 done, 1 refused or failed (the reason code is in the output and in `--json`).
 */
const repo = require('./repo-publish');
const ciGen = require('./ci-gen');
const safe = require('./safe-exec');

const VALUE_FLAGS = new Set(['provider', 'name', 'message', 'visibility']);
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

async function ttyApprove(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(`\n  ${question} [y/N] `, resolve));
  rl.close();
  return /^y(es)?$/i.test(String(answer).trim());
}
const hasTerminal = () => !!(process.stdin.isTTY && process.stdout.isTTY);

function main(argv, { cwd = process.cwd(), c, out = console.log, exec = safe.defaultExec, env = process.env, probe, approve = ttyApprove, terminal = hasTerminal } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String, amber: String };
  return run(argv, cwd, color, out, { exec, env, probe, approve, terminal }).then((code) => code || 0, (e) => { out(`${color.y('!')} ${e.message}`); return 1; });
}

async function run(argv, root, c, out, io) {
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (cmd === 'ci') return ciInit(rest, root, c, out, io);
  return repoCmd(rest, root, c, out, io);
}

const say = (out, c, e) => {
  out(`${c.y('!')} ${e.message}${e.code ? c.dim(`  [${e.code}]`) : ''}`);
  if (e.code === 'dirty') {
    (e.files || []).slice(0, 12).forEach((f) => out(c.dim(`    ${f.status.padEnd(2)} ${f.path}`)));
    if ((e.count || 0) > 12) out(c.dim(`    … and ${e.count - 12} more`));
    out(`  Add ${c.g('--commit')} to let spectoflow commit them (message: "${e.suggestedMessage}", or give ${c.g('--message "…"')}).`);
  }
};

// ---- spectoflow repo ------------------------------------------------------------------------------------------------------------
async function repoCmd(args, root, c, out, io) {
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'status';
  const a = parseArgs(sub === args[0] ? args.slice(1) : args);
  const json = !!a.flags.json;
  const o = { exec: io.exec, env: io.env };
  if (sub === 'status') {
    const s = await repo.status(root, o);
    if (json) { out(JSON.stringify(s, null, 2)); return 0; }
    if (!s.isRepo) { out(s.gitMissing ? 'git is not installed.' : 'This folder is not a git repository.'); return 1; }
    out(`${c.bold('Branch')}   ${s.branch || '(detached)'}${s.hasCommit ? '' : c.dim('  (no commit yet)')}`);
    out(`${c.bold('Remote')}   ${s.origin ? `${s.origin.url}${s.origin.web ? c.dim(`  ${s.origin.web}`) : ''}` : c.dim('none — spectoflow repo create')}`);
    if (s.origin) out(`${c.bold('Pushed')}   ${s.sync.state === 'up-to-date' ? 'up to date' : s.sync.state === 'ahead' ? `${s.sync.ahead} commit${s.sync.ahead === 1 ? '' : 's'} to push` : s.sync.state === 'never' ? 'this branch was never pushed' : 'unknown'}`);
    out(`${c.bold('Changes')}  ${s.dirty.count ? `${s.dirty.count} not committed` : 'none'}`);
    return 0;
  }
  if (sub !== 'create') { out(`Unknown subcommand: repo ${String(sub).slice(0, 30)}. Try: spectoflow repo [status] | create`); return 1; }

  // provider: the flag, else the only one this computer is signed in to
  let provider = a.flags.provider || '';
  if (!provider) {
    const found = [];
    for (const p of Object.keys(repo.PROVIDERS)) { try { const r = io.probe ? await io.probe(p) : await repo.probeLogin(p, io.exec, io.env); if (r.connected) found.push(p); } catch { /* not usable */ } }
    if (found.length === 1) provider = found[0];
    else { out(`${c.y('!')} ${found.length ? 'You are signed in to both GitHub and GitLab: say which with --provider github|gitlab.' : 'You are not signed in to GitHub or GitLab. Connect one first (the dashboard\'s Connections tab, or gh auth login / glab auth login).'}`); return 1; }
  }
  const opts = { provider, name: a.flags.name || undefined, visibility: a.flags.public ? 'public' : 'private', commit: !!a.flags.commit, message: a.flags.message || undefined };
  let plan;
  try { plan = await repo.create(root, { ...opts, dryRun: true }, { exec: io.exec, env: io.env, probe: io.probe }); }
  catch (e) { if (e instanceof repo.RepoError) { if (json) out(JSON.stringify({ ok: false, code: e.code, message: e.message })); else say(out, c, e); return 1; } throw e; }
  if (!json) {
    out(`${c.bold('Create')} ${plan.name} on ${repo.PROVIDERS[provider].name} — ${plan.visibility === 'public' ? c.y('public') : 'private'}, branch ${plan.branch}`);
    plan.plan.forEach((l) => out(`  ${c.dim('$')} ${l}`));
  }
  if (a.flags['dry-run']) { if (json) out(JSON.stringify(plan, null, 2)); else out(c.dim('  (dry run: nothing was done)')); return 0; }
  // Creating a repository on a person's account: a person at a terminal, or nothing.
  if (!io.terminal()) { const m = 'Creating a repository needs a person at a terminal (an agent\'s shell has none). Run this yourself in a terminal, or click "Create a repository" in the dashboard\'s Connections tab.'; if (json) out(JSON.stringify({ ok: false, code: 'needs-terminal', message: m })); else out(`${c.y('!')} ${m}`); return 1; }
  if (!a.flags.yes && !(await io.approve(`Create this ${plan.visibility} repository and push?`))) { out('Nothing was done.'); return 1; }
  try {
    const r = await repo.create(root, opts, { exec: io.exec, env: io.env, probe: io.probe });
    if (json) out(JSON.stringify(r, null, 2));
    else { out(`${c.g('✓')} Created ${r.web || r.url}`); out(c.dim('  Later work: git push (or the Push button in the dashboard).')); }
    return 0;
  } catch (e) {
    if (!(e instanceof repo.RepoError)) throw e;
    if (json) out(JSON.stringify({ ok: false, code: e.code, message: e.message, ...(e.url ? { url: e.url } : {}) })); else say(out, c, e);
    return 1;
  }
}

// ---- spectoflow ci --------------------------------------------------------------------------------------------------------------
async function ciInit(args, root, c, out, io) {
  if (args[0] !== 'init') { out('Usage: spectoflow ci init [--provider github|gitlab] [--dry-run] [--new] [--json]'); return 1; }
  const a = parseArgs(args.slice(1));
  const json = !!a.flags.json;
  const o = { exec: io.exec, env: io.env };
  let provider = a.flags.provider || '';
  if (provider && !ciGen.FILES[provider]) { out(`${c.y('!')} --provider is github or gitlab.`); return 1; }
  if (!provider) provider = (await repo.providerOfRemote(root, o)) || 'github';
  try {
    const branches = await repo.branches(root, o);
    const r = ciGen.write(root, provider, { dryRun: !!a.flags['dry-run'], asNew: !!a.flags.new, branches });
    if (json) { out(JSON.stringify({ ok: true, provider, file: r.file, written: r.written, dryRun: !!r.dryRun, stacks: r.stacks, jobs: r.jobs, notes: r.notes, ...(r.dryRun ? { content: r.content } : {}) }, null, 2)); return 0; }
    if (r.dryRun) { out(c.dim(`# ${r.file} — dry run, nothing written\n`)); out(r.content); }
    else out(`${c.g('✓')} Wrote ${r.file} ${c.dim(`(${r.jobs} job${r.jobs === 1 ? '' : 's'}: ${r.stacks.join(', ')})`)}`);
    r.notes.forEach((n) => out(c.dim(`  · ${n}`)));
    if (!r.dryRun) out(c.dim('  Review it, commit it, and push: the first run starts then.'));
    return 0;
  } catch (e) {
    if (!(e instanceof ciGen.CiError)) throw e;
    if (json) out(JSON.stringify({ ok: false, code: e.code, message: e.message })); else out(`${c.y('!')} ${e.message}${e.code ? c.dim(`  [${e.code}]`) : ''}`);
    return 1;
  }
}

module.exports = { main, parseArgs };
