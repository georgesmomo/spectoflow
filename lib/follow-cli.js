'use strict';
/*
 * `spectoflow bring` — bring the work done in a git worktree back into the user's project (D94).
 *
 * An agent that made its own worktree (Claude Code's auto mode: `.claude/worktrees/<name>`, branch `worktree-<name>`) leaves the user's
 * checkout empty until its branch is merged. Run from inside that worktree (or from the project), this merges the branch into the checkout's
 * branch — the same operation as the dashboard's "Bring the work into my project" button: `--no-ff`, aborted on a conflict (nothing changes),
 * refused while the checkout has unsaved changes of its own. Exit 0 when it went through, 1 when it was refused (the message says what to do).
 *
 *   spectoflow bring [--json]
 */
const follow = require('./follow');

function main(argv, { cwd = process.cwd(), c, out = console.log } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String };
  const json = argv.includes('--json');
  const say = (obj, text) => out(json ? JSON.stringify(obj, null, 2) : text);
  const linked = follow.linkedInfo(cwd);
  // From a linked worktree the project to merge INTO is the repository's own checkout.
  const target = linked ? linked.main : cwd;
  if (!target) { say({ ok: false, error: 'no-checkout' }, `${color.y('!')} Could not find the project's own folder.`); return 1; }
  if (linked && !linked.branch) { say({ ok: false, error: 'detached' }, `${color.y('!')} This worktree is not on a branch: make one (git switch -c <name>), then run spectoflow bring again.`); return 1; }
  try {
    const r = linked ? follow.bringFromWorktree(cwd, linked) : follow.bringBack(target);
    say({ ok: true, ...r }, `${color.g('✓')} ${r.branch} is merged into ${color.bold(r.into)}: the work is in the user's project now.${r.copiedRuns && r.copiedRuns.length ? color.dim(` (${r.copiedRuns.length} run${r.copiedRuns.length > 1 ? 's' : ''} copied, so its dashboard shows how it went)`) : ''}\n  Tell the user it is done, and that they can see it in the dashboard.`);
    return 0;
  } catch (e) {
    say({ ok: false, error: e.message }, `${color.y('!')} ${e.message}`);
    return 1;
  }
}

module.exports = { main };
