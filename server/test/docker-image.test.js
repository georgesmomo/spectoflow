'use strict';
// server/ shares a few files with the local package (the route table, the front-end, the design stamp, the agent-account
// catalog) by relative require from outside server/. The Docker image is built from the repo root and must COPY every one of
// them — it once did not (inject-design.js), so the image could not start. This keeps that list honest.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const dockerfile = fs.readFileSync(path.join(ROOT, 'server', 'Dockerfile'), 'utf8');
const copies = [...dockerfile.matchAll(/^COPY\s+(lib\/\S+)\s+\/app\/(lib\/\S+)\s*$/gm)].map((m) => ({ from: m[1], to: m[2] }));

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jsFiles(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
}
function resolveRequire(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}
// Everything under repo-root lib/ that server/src reaches, following relative requires inside lib/ too.
function reachedFromServer() {
  const seen = new Set();
  const visit = (file) => {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/require\('(\.{1,2}\/[^']+)'\)/g)) {
      const target = resolveRequire(file, m[1]);
      if (!target) continue;
      const rel = path.relative(ROOT, target).split(path.sep).join('/');
      if (!rel.startsWith('lib/') || seen.has(rel)) continue;
      seen.add(rel);
      visit(target);
    }
  };
  for (const f of jsFiles(path.join(ROOT, 'server', 'src'))) visit(f);
  return [...seen].sort();
}

test('every file of the local package that server/src requires is copied into the Docker image, at the same path', () => {
  assert.ok(copies.length >= 4, 'the Dockerfile copies shared lib/ files');
  const covered = (rel) => copies.some((c) => c.from === c.to && (rel === c.from || rel.startsWith(c.from.replace(/\/$/, '') + '/')));
  const reached = reachedFromServer();
  assert.ok(reached.includes('lib/dashboard/routes.js') && reached.includes('lib/dashboard/inject-design.js') && reached.includes('lib/agent-accounts.js'), reached.join(', '));
  const missing = reached.filter((r) => !covered(r));
  assert.deepStrictEqual(missing, [], `add a COPY line to server/Dockerfile for: ${missing.join(', ')}`);
});
