'use strict';
/*
 * Idempotent MCP server wiring for `spectoflow init`.
 *
 * MCP-capable clients (Claude Code, and others that read a project `.mcp.json`) discover MCP servers
 * from a JSON file with an `mcpServers` map. init seeds a `playwright` entry so the E2E agent can
 * drive a real browser and generate/run Playwright tests — WITHOUT ever touching an entry the user
 * (or another tool) already put there. Nothing is installed globally: the server runs via `npx`,
 * fetched on first use, so wiring this config IS the whole "install".
 *
 * spectoflow's own zero-runtime-dependency invariant is unaffected — this writes into the USER's
 * project, never into spectoflow.
 */
const fs = require('fs');
const path = require('path');

// The Playwright MCP server (Microsoft). npx fetches it on first use — no global install.
const PLAYWRIGHT_MCP = { command: 'npx', args: ['@playwright/mcp@latest'] };

// Merge a single MCP server into an MCP config file, idempotently and non-destructively. `key` is the
// map that holds servers (`mcpServers` for most clients, `mcp` for OpenCode). With `dryRun`, reports
// the same outcome without writing. Returns one of:
//   'created' — file did not exist, created with just this server.
//   'added'   — file existed; server inserted alongside the existing ones.
//   'exists'  — server already present; file left exactly as-is (idempotent).
//   'skipped' — file present but not parseable/shaped as expected; left untouched (never clobbered).
function mergeMcpServer(filePath, name, config, { key = 'mcpServers', dryRun = false } = {}) {
  if (fs.existsSync(filePath)) {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
    catch { return 'skipped'; }                 // never clobber a file we can't understand (JSONC included)
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'skipped';
    const servers = doc[key] && typeof doc[key] === 'object' && !Array.isArray(doc[key]) ? doc[key] : null;
    if (doc[key] !== undefined && !servers) return 'skipped';
    if (servers && Object.prototype.hasOwnProperty.call(servers, name)) return 'exists';
    doc[key] = { ...(servers || {}), [name]: config };
    if (!dryRun) fs.writeFileSync(filePath, JSON.stringify(doc, null, 2) + '\n');
    return 'added';
  }
  if (!dryRun) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ [key]: { [name]: config } }, null, 2) + '\n');
  }
  return 'created';
}

// The inverse, for `spectoflow remove e2e`: drop `name` only when it is exactly the entry we wrote (a server
// the user edited or added is theirs). A file left with no server and nothing else is deleted. Returns
// 'removed' | 'absent' | 'kept' (present but not ours / not parseable).
function removeMcpServer(filePath, name, config, { key = 'mcpServers' } = {}) {
  if (!fs.existsSync(filePath)) return 'absent';
  let doc;
  try { doc = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return 'kept'; }
  const servers = doc && typeof doc === 'object' && doc[key] && typeof doc[key] === 'object' ? doc[key] : null;
  if (!servers || !Object.prototype.hasOwnProperty.call(servers, name)) return 'absent';
  if (JSON.stringify(servers[name]) !== JSON.stringify(config)) return 'kept';
  delete servers[name];
  if (!Object.keys(servers).length && Object.keys(doc).length === 1) fs.unlinkSync(filePath);
  else fs.writeFileSync(filePath, JSON.stringify(doc, null, 2) + '\n');
  return 'removed';
}

module.exports = { mergeMcpServer, removeMcpServer, PLAYWRIGHT_MCP };
