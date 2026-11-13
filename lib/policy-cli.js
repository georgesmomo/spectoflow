'use strict';
/*
 * `spectoflow policy [--json]` — what the engine reads from .spectoflow/policy.md (D87): the rules it enforces and, when a rule
 * cannot be read, the line it is on. The same check that refuses a run, ahead of time: edit the file, run this, see it is fine.
 * Exit code 0 when the policy reads cleanly (or has no rules), 1 when a rule cannot be read.
 */
const fs = require('fs');
const path = require('path');
const policy = require('./policy');

const describe = (r) => [r.on ? `on ${r.on}` : null, r.when ? `when ${r.when}` : null, r.paths && r.paths.length ? r.paths.join(', ') : null, r.max ? `${r.max} files` : null, r.reason ? `“${r.reason}”` : null].filter(Boolean).join(' · ') || 'always';

function main(argv, { cwd = process.cwd(), c, out = console.log } = {}) {
  const color = c || { g: String, y: String, dim: String, bold: String, cy: String, amber: String };
  if (!fs.existsSync(path.join(cwd, '.spectoflow', 'config.json'))) { out('No spectoflow project here. Run: spectoflow init'); return 1; }
  const p = policy.load(cwd);
  if (argv.includes('--json')) {
    out(JSON.stringify({ exists: p.exists, rules: p.rules, builtin: policy.BUILTIN, errors: p.errors }, null, 2));
    return p.errors.length ? 1 : 0;
  }
  out(`\n  ${color.bold('spectoflow policy')} ${color.dim('— the rules the engine enforces, in every mode (.spectoflow/policy.md)')}\n`);
  if (!p.exists) out(`  ${color.dim('no policy.md here — run')} spectoflow update ${color.dim('to get the default one')}`);
  else if (!p.rules.length && !p.errors.length) out(`  ${color.dim('no machine-checked rules: policy.md is prose only (add a ```policy block — see the file)')}`);
  for (const r of p.rules) out(`  ${color.cy(r.kind.padEnd(8))} ${describe(r)} ${color.dim(`(line ${r.line})`)}`);
  for (const r of policy.BUILTIN) out(`  ${color.cy(r.kind.padEnd(8))} ${r.paths.join(', ')} ${color.dim(`(built in: ${r.reason})`)}`);
  for (const e of p.errors) out(`  ${color.y('!')} line ${e.line}: ${e.message}`);
  if (p.errors.length) out(`\n  ${color.y('Agent runs are refused until this is fixed')} — a policy that cannot be read is never ignored.\n`);
  else out('');
  return p.errors.length ? 1 : 0;
}

module.exports = { main };
