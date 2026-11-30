'use strict';
/*
 * "Add a CI secret" (D100a): the repository's own secret store, filled through the provider's command-line tool — `gh secret set NAME` or
 * `glab variable set NAME --masked` — with the VALUE ON STDIN. Never as an argument (an argument is readable in the process list), never
 * in a file, never in config.json, never in the audit line (only the name), never in an answer, an event or a log: the value goes from the
 * browser's password field to the tool's stdin and is forgotten. spectoflow does not store it and cannot show it again; the tool's own output is
 * scrubbed of it before any part of it is shown (an error message that echoes the value would still not reveal it).
 *
 * Local and a browser click only (ops.js). `exec` is injectable: the tests assert what reached stdin and what did not reach argv.
 */
const safe = require('./safe-exec');
const which = require('./which');
const repo = require('./repo-publish');
const { scrub } = require('./dashboard/run-command');

class SecretError extends Error { constructor(code, message, extra = {}) { super(message); this.code = code; this.status = extra.status || 409; Object.assign(this, extra); } }

const NAME_RE = /^[A-Z_][A-Z0-9_]{0,99}$/;
const MAX_VALUE = 48 * 1024; // GitHub's own limit
const MASKABLE = /^[A-Za-z0-9+/=@:.~-]{8,}$/; // GitLab's masked-variable rule: one line, no spaces, these characters, 8 or more

const TOOLS = {
  github: { bin: 'gh', args: (name) => ['secret', 'set', name], label: 'GitHub Actions secret' },
  gitlab: { bin: 'glab', args: (name) => ['variable', 'set', name, '--masked'], label: 'GitLab CI/CD variable (masked)' },
};

// The words shown for a secret that will be set — the value is never part of them.
const display = (provider, name) => [TOOLS[provider].bin, ...TOOLS[provider].args(name)].join(' ');

// → the values to scrub from the tool's output: the whole value and each of its lines (a multi-line key echoed line by line).
const needles = (value) => [value, ...String(value).split(/\r?\n/)].filter((v, i, a) => v.length >= 4 && a.indexOf(v) === i);

async function set(root, { name, value, provider } = {}, { exec = safe.defaultExec, env = process.env, probe, find = which.find } = {}) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new SecretError('bad-name', 'A secret name uses capital letters, digits and "_", starts with a letter or "_", at most 100 characters (for example API_TOKEN).', { status: 400 });
  if (typeof value !== 'string' || !value.length) throw new SecretError('empty-value', 'Type the value of the secret.', { status: 400 });
  if (value.length > MAX_VALUE || value.includes('\0')) throw new SecretError('bad-value', 'That value cannot be stored as a secret (too long, or it contains a null character).', { status: 400 });
  const prov = provider || await repo.providerOfRemote(root, { exec, env });
  if (!prov) throw new SecretError('no-remote', 'This project is not on GitHub or GitLab yet: create its repository first.');
  if (!Object.prototype.hasOwnProperty.call(TOOLS, prov)) throw new SecretError('bad-provider', 'Pick GitHub or GitLab.', { status: 400 });
  const tool = TOOLS[prov];
  if (prov === 'gitlab' && !MASKABLE.test(value)) throw new SecretError('not-maskable', 'GitLab can only hide a value that is one line, has no spaces, uses letters, digits and + / = @ : . ~ - and is at least 8 characters long. Add it in GitLab (Settings > CI/CD > Variables) instead.', { status: 400 });
  const missing = () => new SecretError('tool-missing', `The ${tool.bin} tool is not installed: install it from the Connections tab.`, { tool: tool.bin });
  if (!find(tool.bin, { env })) throw missing();
  const p = probe ? await probe(prov) : await repo.probeLogin(prov, exec, env);
  if (!p.installed) throw missing();
  if (!p.connected) throw new SecretError('not-connected', `You are not signed in to ${prov === 'github' ? 'GitHub' : 'GitLab'}: connect it from the Connections tab.`, { tool: tool.bin });
  const r = await exec(tool.bin, tool.args(name), { cwd: root, env, timeoutMs: 60 * 1000, input: value });
  if (r.code !== 0) {
    const why = scrub(safe.tail(r), needles(value));
    throw new SecretError('set-failed', `${tool.bin} did not store the secret${r.timedOut ? ' (it took too long)' : ''}${why ? `: ${why}` : '.'}`);
  }
  return { ok: true, provider: prov, name, display: display(prov, name), label: tool.label };
}

module.exports = { set, display, SecretError, NAME_RE, MASKABLE, TOOLS };
