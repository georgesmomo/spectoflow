'use strict';
/*
 * The dashboard's repository / CI / secret operations (D100a), gathered here so ops.js only spreads them in:
 *
 *   repo.status   read   the git state of the project (remote, branch, uncommitted files, unpushed commits)        — local only
 *   repo.create   write  create the GitHub / GitLab repository, optionally commit first, push (dryRun = the plan)   — local only, a browser click
 *   repo.commit   write  commit the uncommitted work with an editable message, never a secret-looking file, no push (D101) — local only, a browser click
 *   ci.detect     read  what a CI would hold for this project, per provider, and which CI files already exist       — local only
 *   ci.write      write  write .github/workflows/ci.yml or .gitlab-ci.yml (never over an existing file)              — local only, a browser click
 *   secret.set    write  a CI secret through `gh secret set` / `glab variable set --masked`, the value on stdin       — local only, a browser click
 *
 * "Local only": none is in the relay's list — the online dashboard cannot reach them, the machine's own tools hold the logins. "A browser click":
 * like the Run button (D98c), a script's request is refused — a speed bump against an agent's `curl`, not a wall; what protects the person is
 * that the commands are fixed (no free text reaches a shell, there is no shell), that the dashboard shows them before the click, and that
 * pushing / creating needs nothing the agent could not already do from its own shell EXCEPT the login, which only the person's tools hold.
 * Expected refusals (a dirty tree, an existing remote, an existing CI file…) come back as `{ ok:false, code, message, … }` with a 200: the page
 * explains them; a malformed request is a 400.
 */
const crypto = require('crypto');
const store = require('../store');
const repo = require('../repo-publish');
const ciGen = require('../ci-gen');
const ciSecrets = require('../ci-secrets');

module.exports = function repoOps({ OpError }) {
  const localOnly = (ctx) => { if (ctx && ctx.remote) throw new OpError(404, 'Unknown operation.'); };
  const browserOnly = (ctx) => {
    localOnly(ctx);
    if (!ctx.browser) throw new OpError(403, 'This button works from the dashboard page itself. A script — an agent\'s shell included — cannot do this for you.');
  };
  // An expected refusal → { ok:false, … } ; a malformed request → 400.
  const refuse = (e, kinds) => {
    if (!kinds.some((K) => e instanceof K)) throw e;
    if (e.status === 400) throw new OpError(400, e.message);
    const { code, message } = e;
    const extra = {};
    for (const k of ['files', 'count', 'suggestedMessage', 'url', 'web', 'created', 'tool', 'file', 'timedOut']) if (e[k] !== undefined) extra[k] = e[k];
    return { ok: false, code, message, ...extra };
  };
  // One line in `runtime.commands` (the audit the Connections tab lists): what was done, never a value.
  const audit = (root, cmd, display, ok) => {
    try {
      store.updateRuntime(root, (rt) => {
        rt.commands = Array.isArray(rt.commands) ? rt.commands : [];
        rt.commands.push({ cmdId: crypto.randomBytes(9).toString('hex'), cmd, display: String(display).slice(0, 300), via: 'run', at: new Date().toISOString(), code: ok ? 0 : 1 });
        if (rt.commands.length > 50) rt.commands = rt.commands.slice(-50);
      });
    } catch { /* an audit line that cannot be written must not hide the result */ }
  };
  const bool = (v) => v === true;
  const str = (v) => (typeof v === 'string' ? v : undefined);

  return {
    'repo.status': async (root, _args, ctx) => {
      localOnly(ctx);
      const s = await repo.status(root);
      return { ...s, providers: Object.fromEntries(Object.entries(repo.PROVIDERS).map(([k, v]) => [k, { tool: v.tool, name: v.name }])) };
    },

    'repo.create': async (root, args = {}, ctx) => {
      const dryRun = bool(args.dryRun);
      if (dryRun) localOnly(ctx); else browserOnly(ctx);
      const opts = { provider: str(args.provider), name: str(args.name), visibility: str(args.visibility), commit: bool(args.commit), message: str(args.message), dryRun };
      try {
        const r = await repo.create(root, opts);
        if (!dryRun) { audit(root, 'repo-create', (r.plan || []).slice(-1)[0] || 'repo create', true); ctx.emit({ type: 'change' }); }
        return r;
      } catch (e) {
        const out = refuse(e, [repo.RepoError]);
        if (!dryRun && !['bad-provider', 'busy'].includes(out.code)) audit(root, 'repo-create', `repo create ${opts.provider || ''}`.trim(), false);
        if (!dryRun && out.created) ctx.emit({ type: 'change' });
        return out;
      }
    },

    // Commit what changed (D101): a message the person can edit, never a secret-looking file, no push. dryRun = the plan, readable by a script.
    'repo.commit': async (root, args = {}, ctx) => {
      const dryRun = bool(args.dryRun);
      if (dryRun) localOnly(ctx); else browserOnly(ctx);
      const opts = { message: str(args.message), dryRun };
      try {
        const r = await repo.commit(root, opts);
        if (!dryRun) { audit(root, 'repo-commit', (r.plan || []).slice(-1)[0] || 'git commit', true); ctx.emit({ type: 'change' }); }
        return r;
      } catch (e) {
        const out = refuse(e, [repo.RepoError]);
        if (!dryRun && !['bad-message', 'busy'].includes(out.code)) audit(root, 'repo-commit', 'git commit', false);
        return out;
      }
    },

    'ci.detect': async (root, { provider } = {}, ctx) => {
      localOnly(ctx);
      const st = await repo.status(root);
      const names = await repo.branches(root);
      const fromRemote = st.origin && st.origin.provider !== 'other' ? st.origin.provider : null;
      const pick = provider === 'github' || provider === 'gitlab' ? provider : fromRemote || 'github';
      return { ...ciGen.overview(root, pick, { branches: names }), suggested: fromRemote };
    },

    'ci.write': async (root, args = {}, ctx) => {
      browserOnly(ctx);
      const provider = str(args.provider);
      const asNew = bool(args.asNew);
      try {
        const names = await repo.branches(root);
        const r = ciGen.write(root, provider, { asNew, branches: names });
        audit(root, 'ci-init', `spectoflow ci init --provider ${provider}${asNew ? ' --new' : ''}`, true);
        ctx.emit({ type: 'change' });
        const { content: _content, ...rest } = r;
        return rest;
      } catch (e) {
        const out = refuse(e, [ciGen.CiError]);
        audit(root, 'ci-init', `spectoflow ci init --provider ${provider || ''}`.trim(), false);
        return out;
      }
    },

    // The value is read from the request body, handed to the tool's stdin and dropped: it is in no answer, no event, no audit line, no file.
    'secret.set': async (root, args = {}, ctx) => {
      browserOnly(ctx);
      const { name, value, provider } = args || {};
      try {
        const r = await ciSecrets.set(root, { name, value, provider: provider === 'github' || provider === 'gitlab' ? provider : undefined });
        audit(root, 'secret-set', r.display, true);
        ctx.emit({ type: 'change' }); // the "commands run from here" list shows the line (its name only)
        return r;
      } catch (e) {
        const out = refuse(e, [ciSecrets.SecretError]);
        audit(root, 'secret-set', ciSecrets.NAME_RE.test(String(name)) ? `secret ${name}` : 'secret', false);
        return out;
      }
    },
  };
};
