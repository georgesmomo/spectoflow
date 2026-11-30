'use strict';
/*
 * Putting a project on GitHub or GitLab (D100a): "Create a repository and push", from the dashboard's Connections tab and from
 * `spectoflow repo create`. spectoflow does not talk to either service itself: it runs THEIR command-line tools (`gh repo create …
 * --push`, `glab repo create`), which hold the login — spectoflow never reads, keeps or sends a token (D98c).
 *
 * The rules, all enforced here and tested:
 *  - private unless the person says public;
 *  - never a force push (there is no `--force` anywhere in this file) and never a second remote: a project that already has one is refused;
 *  - uncommitted work stops the publish — unless the person asked to commit it first (`commit: true`), and then the commit is shown as a
 *    message they can read, files that look like secrets (`.env`, private keys) are refused outright, and the commit is a plain `git add -A`
 *    + `git commit` (the project's own hooks and .gitignore apply);
 *  - every command is an argv array, no shell, a timeout, no prompt (lib/safe-exec.js); `exec` is injectable.
 * What the agent can and cannot do: `git push` stays denied to an agent (lib/permissions.js); `spectoflow repo` is not on the list of commands an
 * agent may run, and the CLI refuses to create without a person at a terminal. The dashboard operation answers a browser click only (ops.js).
 */
const fs = require('fs');
const path = require('path');
const safe = require('./safe-exec');
const which = require('./which');
const connections = require('./connections');

class RepoError extends Error { constructor(code, message, extra = {}) { super(message); this.code = code; this.status = extra.status || 409; Object.assign(this, extra); } }

const PROVIDERS = { github: { tool: 'gh', name: 'GitHub' }, gitlab: { tool: 'glab', name: 'GitLab' } };
const NAME_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/)?[A-Za-z0-9._-]{1,100}$/; // name or owner/name
const SECRETISH = [/^\.env$/i, /^\.env\.(?!example$|sample$|template$|dist$)[^/]+$/i, /\.(pem|key|p12|pfx|jks|keystore)$/i, /^id_(rsa|dsa|ecdsa|ed25519)$/i, /^credentials\.json$/i, /^\.netrc$/i];
const MAX_FILES = 40;

const looksSecret = (p) => { const base = String(p).split('/').pop(); return SECRETISH.some((re) => re.test(base)); };

// ---- URLs ---------------------------------------------------------------------------------------------------------------
// A remote URL as a person may read it: no user or password (https://user:token@host/…). `web` is the https page of the repository, or null.
function cleanRemote(url) {
  const raw = String(url || '').trim();
  let m = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(raw);
  if (m) {
    const scheme = m[1].toLowerCase(), host = m[2].toLowerCase(), repo = m[3];
    return { url: raw.replace(/\/\/[^@/]*@/, '//'), web: scheme === 'file' ? null : `https://${host}/${repo}`, host };
  }
  m = /^(?:[^@\s]+@)?([^:\s/]+):(?!\/\/)(.+?)(?:\.git)?\/?$/.exec(raw);
  if (m) return { url: raw, web: `https://${m[1].toLowerCase()}/${m[2]}`, host: m[1].toLowerCase() };
  return { url: raw.replace(/\/\/[^@/]*@/, '//'), web: null, host: '' };
}
const providerOfHost = (host) => (host === 'github.com' || /(^|\.)github\./.test(host) ? 'github' : /(^|\.)gitlab\./.test(host) ? 'gitlab' : 'other');

// ---- git ----------------------------------------------------------------------------------------------------------------
const gitRunner = (root, exec, env) => (args, opts = {}) => exec('git', args, { cwd: root, env, timeoutMs: 30 * 1000, ...opts });

async function readRemotes(git) {
  const r = await git(['config', '--get-regexp', '^remote\\..*\\.url$']);
  if (r.code !== 0) return [];
  const out = [];
  for (const line of String(r.stdout).split('\n')) {
    const m = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
    if (!m || out.some((x) => x.name === m[1])) continue;
    const c = cleanRemote(m[2]);
    out.push({ name: m[1], url: c.url, web: c.web, provider: providerOfHost(c.host) });
  }
  return out;
}

// → the state of the project's git, as the Connections tab and the CLI need it.
async function status(root, { exec = safe.defaultExec, env = process.env } = {}) {
  const git = gitRunner(root, exec, env);
  const top = await git(['rev-parse', '--show-toplevel']);
  const base = path.basename(root).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100) || 'my-project';
  if (top.code !== 0) {
    return { isRepo: false, gitMissing: !!top.notFound, nested: false, branch: null, hasCommit: false, dirty: { count: 0, files: [], truncated: false }, secretFiles: [], remotes: [], origin: null, sync: { state: 'none', ahead: 0 }, defaultName: base, suggestedMessage: 'chore: initial commit' };
  }
  const same = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return path.resolve(a) === path.resolve(b); } };
  const nested = !same(String(top.stdout).trim(), root);
  const [br, head, st, remotes] = await Promise.all([git(['symbolic-ref', '--short', '-q', 'HEAD']), git(['rev-parse', '--verify', '-q', 'HEAD']), git(['status', '--porcelain=v1', '-z', '--untracked-files=all']), readRemotes(git)]);
  const branch = br.code === 0 ? String(br.stdout).trim() || null : null;
  const hasCommit = head.code === 0;
  const files = [];
  const parts = String(st.stdout).split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (!e) continue;
    const x = e[0], y = e[1], p = e.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++; // the rename's other path
    files.push({ status: (x + y).trim() || '?', path: p });
  }
  const secretFiles = files.filter((f) => looksSecret(f.path)).map((f) => f.path).slice(0, 10);
  const origin = remotes.find((r) => r.name === 'origin') || remotes[0] || null;
  let sync = { state: origin ? 'unknown' : 'none', ahead: 0 };
  if (origin && hasCommit && branch) {
    const up = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (up.code === 0) {
      const n = await git(['rev-list', '--count', '@{u}..HEAD']);
      const ahead = parseInt(String(n.stdout).trim(), 10);
      sync = Number.isFinite(ahead) ? { state: ahead > 0 ? 'ahead' : 'up-to-date', ahead, upstream: String(up.stdout).trim() } : { state: 'unknown', ahead: 0 };
    } else sync = { state: 'never', ahead: 0 };
  }
  const suggestedMessage = !hasCommit ? 'chore: initial commit' : files.length === 1 ? `chore: update ${files[0].path}`.slice(0, 100) : `chore: save work in progress (${files.length} files)`;
  return { isRepo: true, gitMissing: false, nested, branch, hasCommit, dirty: { count: files.length, files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES }, secretFiles, remotes, origin, sync, defaultName: base, suggestedMessage };
}

// ---- the plan: what would be run, in order ------------------------------------------------------------------------------------
const validMessage = (m) => typeof m === 'string' && m.trim().length >= 1 && m.trim().length <= 200 && !/[\u0000-\u001f\u007f]/.test(m);

function planOf(st, { provider, name, visibility, commit, message }) {
  const steps = [];
  if (commit && (st.dirty.count > 0 || !st.hasCommit)) { steps.push({ kind: 'add', argv: ['git', 'add', '-A'] }); steps.push({ kind: 'commit', argv: ['git', 'commit', '-m', message.trim()] }); }
  const vis = visibility === 'public' ? '--public' : '--private';
  if (provider === 'github') steps.push({ kind: 'create', argv: ['gh', 'repo', 'create', name, vis, '--source', '.', '--remote', 'origin', '--push'] });
  else { steps.push({ kind: 'create', argv: ['glab', 'repo', 'create', name, vis] }); steps.push({ kind: 'push', argv: ['git', 'push', '--set-upstream', 'origin', 'HEAD'] }); }
  return steps;
}
const quote = (w) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `"${String(w).replace(/(["\\$`])/g, '\\$1')}"`);
const show = (argv) => argv.map(quote).join(' ');

const busy = new Set();

/*
 * Validates, then (unless dryRun) does it. → { ok:true, dryRun?, plan:[display…], url, web, provider, … }; throws RepoError(code, message) —
 * codes: bad-provider bad-name bad-visibility bad-message git-missing not-a-repo nested-repo has-remote detached tool-missing not-connected
 * dirty secret-files no-commit busy commit-failed git-identity create-failed push-failed remote-missing.
 */
// The lock is taken before anything is awaited: two clicks close together cannot both get past it (a test raced it under load).
async function create(root, opts = {}, deps = {}) {
  if (busy.has(root)) throw new RepoError('busy', 'A repository is already being created for this project.');
  busy.add(root);
  try { return await createLocked(root, opts, deps); } finally { busy.delete(root); }
}

async function createLocked(root, opts = {}, { exec = safe.defaultExec, env = process.env, probe, find = which.find } = {}) {
  const provider = opts.provider;
  if (!Object.prototype.hasOwnProperty.call(PROVIDERS, provider)) throw new RepoError('bad-provider', 'Pick GitHub or GitLab.', { status: 400 });
  const visibility = opts.visibility == null ? 'private' : opts.visibility;
  if (visibility !== 'private' && visibility !== 'public') throw new RepoError('bad-visibility', 'The repository is private or public.', { status: 400 });
  const st = await status(root, { exec, env });
  const name = opts.name == null || opts.name === '' ? st.defaultName : opts.name;
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.endsWith('.git')) throw new RepoError('bad-name', 'A repository name uses letters, digits, "-", "_" and ".", at most 100 characters (or owner/name).', { status: 400 });
  const commit = opts.commit === true;
  const message = opts.message == null || opts.message === '' ? st.suggestedMessage : opts.message;
  if (commit && !validMessage(message)) throw new RepoError('bad-message', 'The commit message is one line of at most 200 characters.', { status: 400 });
  const tool = PROVIDERS[provider];

  if (st.gitMissing) throw new RepoError('git-missing', 'git is not installed on this computer.');
  if (!st.isRepo) throw new RepoError('not-a-repo', 'This folder is not a git repository yet. Run "git init" first.');
  if (st.nested) throw new RepoError('nested-repo', 'This project is a sub-folder of a bigger git repository: publish that one instead.');
  if (st.remotes.length) throw new RepoError('has-remote', `This project already has a remote (${st.remotes[0].url}). spectoflow never adds a second one.`, { url: st.remotes[0].url, web: st.remotes[0].web });
  if (!st.branch) throw new RepoError('detached', 'You are not on a branch (detached HEAD): switch to a branch first.');
  if (st.dirty.count > 0 && !commit) throw new RepoError('dirty', `You have ${st.dirty.count} change${st.dirty.count === 1 ? '' : 's'} that are not committed. Commit them first, or let spectoflow commit them.`, { files: st.dirty.files, count: st.dirty.count, suggestedMessage: st.suggestedMessage });
  if (commit && st.secretFiles.length) throw new RepoError('secret-files', `These files look like secrets and would be committed: ${st.secretFiles.join(', ')}. Add them to .gitignore (or remove them) first.`, { files: st.secretFiles });
  if (!st.hasCommit && !(commit && st.dirty.count > 0)) throw new RepoError('no-commit', 'There is nothing to publish yet: the project has no commit.');

  const steps = planOf(st, { provider, name, visibility, commit, message });
  const plan = steps.map((s) => show(s.argv));
  const commitPlan = steps.some((s) => s.kind === 'commit') ? { message: message.trim(), files: st.dirty.count } : null;
  if (opts.dryRun) return { ok: true, dryRun: true, provider, name, visibility, branch: st.branch, plan, commit: commitPlan };

  const missing = () => new RepoError('tool-missing', `${tool.name}'s command-line tool (${tool.tool}) is not installed: install it from the Connections tab.`, { tool: tool.tool });
  try {
  if (!find(tool.tool, { env })) throw missing();
  const p = probe ? await probe(provider) : await probeLogin(provider, exec, env);
  if (!p.installed) throw missing();
  if (!p.connected) throw new RepoError('not-connected', `You are not signed in to ${tool.name}: connect it from the Connections tab.`, { tool: tool.tool });

    const run = (argv, timeoutMs) => exec(argv[0], argv.slice(1), { cwd: root, env, timeoutMs });
    for (const s of steps) {
      const r = await run(s.argv, s.kind === 'create' || s.kind === 'push' ? 3 * 60 * 1000 : 60 * 1000);
      if (s.kind === 'add' && r.code !== 0) throw new RepoError('commit-failed', `git add failed: ${safe.tail(r)}`);
      if (s.kind === 'commit' && r.code !== 0) {
        const t = safe.clean(r.stderr) + safe.clean(r.stdout);
        if (/please tell me who you are|empty ident|unable to auto-detect email|user\.email|user\.name/i.test(t)) throw new RepoError('git-identity', 'git does not know who you are yet. Run: git config --global user.name "Your Name" and git config --global user.email "you@example.com", then try again.');
        if (/nothing (added )?to commit/i.test(t)) continue;
        throw new RepoError('commit-failed', `git commit failed: ${safe.tail(r)}`);
      }
      if (s.kind === 'create' && r.code !== 0) throw new RepoError('create-failed', `${tool.name} did not create the repository: ${safe.tail(r)}`, { timedOut: !!r.timedOut });
      if (s.kind === 'create' && provider === 'gitlab') {
        // glab adds the remote inside a repository; when this version does not, take the address it printed — and only an https address.
        const have = await readRemotes(gitRunner(root, exec, env));
        if (!have.some((x) => x.name === 'origin')) {
          const m = /https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._\/-]+/.exec(safe.clean(r.stdout) + '\n' + safe.clean(r.stderr));
          if (!m) throw new RepoError('remote-missing', 'GitLab created the repository but did not say where it is: add the remote yourself, then push.');
          const url = m[0].replace(/\/+$/, '').replace(/(\.git)?$/, '.git');
          const add = await run(['git', 'remote', 'add', 'origin', url], 30000);
          if (add.code !== 0) throw new RepoError('remote-missing', `The repository exists (${m[0]}) but its address could not be added as a remote: ${safe.tail(add)}`);
        }
      }
      if (s.kind === 'push' && r.code !== 0) {
        const after = await status(root, { exec, env });
        throw new RepoError('push-failed', `The repository was created, but the push failed: ${safe.tail(r)}`, { created: true, url: after.origin && after.origin.url, web: after.origin && after.origin.web });
      }
    }
    const after = await status(root, { exec, env });
    if (!after.origin) throw new RepoError('remote-missing', 'The repository was created but this project has no remote: check the Connections tab.');
    return { ok: true, provider, name, visibility, branch: after.branch, url: after.origin.url, web: after.origin.web, sync: after.sync, plan };
  } finally { busy.delete(root); }
}

/*
 * Commit what changed in a project that already has history — "Commit" in the Connections tab (D101). The same rules as the commit that
 * `create` may make first: the message is one readable line the person can edit (a generated one is offered), files that look like secrets stop
 * it (never committed for the person — they are named so they can be ignored first), a plain `git add -A` + `git commit` so the project's own
 * hooks and .gitignore apply, no shell, no push. → { ok:true, dryRun?, plan:[display…], message, files, head? }; throws RepoError — codes:
 * bad-message git-missing not-a-repo nested-repo detached nothing-to-commit secret-files git-identity commit-failed busy.
 */
async function commit(root, opts = {}, { exec = safe.defaultExec, env = process.env } = {}) {
  const st = await status(root, { exec, env });
  const message = opts.message == null || opts.message === '' ? st.suggestedMessage : opts.message;
  if (!validMessage(message)) throw new RepoError('bad-message', 'The commit message is one line of at most 200 characters.', { status: 400 });
  if (st.gitMissing) throw new RepoError('git-missing', 'git is not installed on this computer.');
  if (!st.isRepo) throw new RepoError('not-a-repo', 'This folder is not a git repository yet. Run "git init" first.');
  if (st.nested) throw new RepoError('nested-repo', 'This project is a sub-folder of a bigger git repository: commit from that one.');
  if (!st.branch) throw new RepoError('detached', 'You are not on a branch (detached HEAD): switch to a branch first.');
  if (st.dirty.count === 0) throw new RepoError('nothing-to-commit', 'There is nothing to commit: every change is already committed.');
  if (st.secretFiles.length) throw new RepoError('secret-files', `These files look like secrets and would be committed: ${st.secretFiles.join(', ')}. Add them to .gitignore (or remove them) first.`, { files: st.secretFiles });
  const steps = [['git', 'add', '-A'], ['git', 'commit', '-m', message.trim()]];
  const plan = steps.map(show);
  if (opts.dryRun) return { ok: true, dryRun: true, plan, message: message.trim(), files: st.dirty.count };
  if (busy.has(root)) throw new RepoError('busy', 'A commit is already being made for this project.');
  busy.add(root);
  try {
    for (const argv of steps) {
      const r = await exec(argv[0], argv.slice(1), { cwd: root, env, timeoutMs: 60 * 1000 });
      if (r.code === 0) continue;
      if (argv[1] === 'add') throw new RepoError('commit-failed', `git add failed: ${safe.tail(r)}`);
      const t = safe.clean(r.stderr) + safe.clean(r.stdout);
      if (/please tell me who you are|empty ident|unable to auto-detect email|user\.email|user\.name/i.test(t)) throw new RepoError('git-identity', 'git does not know who you are yet. Run: git config --global user.name "Your Name" and git config --global user.email "you@example.com", then try again.');
      if (/nothing (added )?to commit/i.test(t)) throw new RepoError('nothing-to-commit', 'There is nothing to commit: every change is already committed.');
      throw new RepoError('commit-failed', `git commit failed: ${safe.tail(r)}`);
    }
    const after = await status(root, { exec, env });
    return { ok: true, plan, message: message.trim(), files: st.dirty.count, sync: after.sync, dirty: after.dirty.count };
  } finally { busy.delete(root); }
}

// Is the provider's tool installed and signed in? The Connections probe, for one service.
async function probeLogin(provider, exec, env) {
  const run = async (bin, args) => { try { return await exec(bin, args, { env, timeoutMs: 15 * 1000 }); } catch (e) { return { code: null, stdout: '', stderr: String(e && e.message), notFound: false }; } };
  const r = await connections.probeService(provider, run);
  return { installed: !!r.installed, connected: !!r.connected, account: r.account };
}

// The provider a project's remote points at (github | gitlab), else null.
async function providerOfRemote(root, { exec = safe.defaultExec, env = process.env } = {}) {
  const rs = await readRemotes(gitRunner(root, exec, env));
  const o = rs.find((r) => r.name === 'origin') || rs[0];
  return o && o.provider !== 'other' ? o.provider : null;
}

// The local branch names (for the branch a CI runs on).
async function branches(root, { exec = safe.defaultExec, env = process.env } = {}) {
  const r = await gitRunner(root, exec, env)(['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
  return r.code === 0 ? String(r.stdout).split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

module.exports = { status, create, commit, branches, probeLogin, providerOfRemote, cleanRemote, providerOfHost, looksSecret, RepoError, PROVIDERS, NAME_RE, planOf, show };
