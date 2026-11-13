'use strict';
/*
 * Repository credentials on the wire (D86) — what the team server and a machine (the runner image, or a member's own hub)
 * both need to agree on when the server hands a machine short-lived access to a git repository. Zero dependency, shared:
 * the server requires it (the Docker image copies this one file), the hub too.
 *
 * The server mints the credential on demand — a GitHub App installation token (valid one hour), a GitLab OAuth access token,
 * or a personal / project access token a member pasted — and sends it, once, over the machine's authenticated WebSocket, inside
 * the frame that asks for the git operation. The machine puts it in the environment of that ONE git process (an
 * `http.<url>.extraheader` through GIT_CONFIG_*), never in a remote URL, a file, `process.env`, a log or an event. A machine
 * trusts nothing it is told: the shape of every field is checked here before a git command is built from it.
 *
 * Commits are authored by the app (identity.name/email); the member who asked is named in a `Co-authored-by:` trailer.
 */

const PROVIDERS = ['github', 'gitlab'];
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}(:\d{1,5})?$/;
const USER_RE = /^[A-Za-z0-9._-]{1,40}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const PATH_RE = /^\/[A-Za-z0-9._~/-]{1,300}\.git$/;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[A-Za-z0-9][A-Za-z0-9.-]{0,189}$/;
// A token goes into an Authorization header: printable ASCII, no spaces. GitHub's newer installation tokens are JWT-shaped.
const SECRET_RE = /^[\x21-\x7e]{8,4096}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// One line of printable text for a name or a title: control characters and angle brackets (they delimit an email in a
// trailer) removed, whitespace collapsed, bounded.
function oneLine(v, max = 100) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
function normalizePerson(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = oneLine(raw.name), email = typeof raw.email === 'string' ? raw.email.trim() : '';
  return name && EMAIL_RE.test(email) ? { name, email } : null;
}

// `Co-authored-by: Name <email>` — GitHub and GitLab both credit the person when the email belongs to their account.
const trailer = (person) => `Co-authored-by: ${person.name} <${person.email}>`;
// The commit message: a one-line title, an optional body, and the trailer as the last paragraph (a blank line before it).
function commitMessage({ title, body, coAuthor }) {
  const head = oneLine(title, 200) || 'spectoflow change';
  const paragraphs = [head];
  // The trailer is the app's to write: a line in the body that looks like one is dropped, so nobody is credited by a forged line.
  const text = typeof body === 'string' ? body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').split('\n').filter((l) => !/^\s*co-authored-by\s*:/i.test(l)).join('\n').trim().slice(0, 4000) : '';
  if (text) paragraphs.push(text);
  const person = normalizePerson(coAuthor);
  if (person) paragraphs.push(trailer(person));
  return paragraphs.join('\n\n') + '\n';
}

// The credential reference a frame carries → a validated object, or null. `raw` arrived on the wire: untrusted until here.
//   { provider, host, cloneUrl, defaultBranch?, username, secret, identity:{name,email}, coAuthor?:{name,email} }
function normalizeRepoAuth(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { provider, host, cloneUrl, defaultBranch, username, secret } = raw;
  if (!PROVIDERS.includes(provider) || typeof host !== 'string' || !HOST_RE.test(host)) return null;
  if (typeof username !== 'string' || !USER_RE.test(username) || typeof secret !== 'string' || !SECRET_RE.test(secret)) return null;
  let url;
  try { url = new URL(cloneUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.host.toLowerCase() !== host.toLowerCase() || !PATH_RE.test(url.pathname) || url.pathname.includes('..')) return null;
  if (defaultBranch !== undefined && defaultBranch !== null && (typeof defaultBranch !== 'string' || !REF_RE.test(defaultBranch) || defaultBranch.includes('..'))) return null;
  const identity = normalizePerson(raw.identity);
  if (!identity) return null;
  const coAuthor = raw.coAuthor === undefined || raw.coAuthor === null ? null : normalizePerson(raw.coAuthor);
  if (raw.coAuthor && !coAuthor) return null;
  return { provider, host: url.host, cloneUrl: url.origin + url.pathname, defaultBranch: defaultBranch || null, username, secret, identity, coAuthor };
}
// What may be written down about a credential: never the secret.
const publicAuth = (a) => (a ? { provider: a.provider, host: a.host, cloneUrl: a.cloneUrl } : null);

// The environment of one git process that must authenticate to `auth.host` over HTTPS. The header is scoped to that host (a
// redirect elsewhere never receives it), credential helpers are switched off, and git never prompts.
function gitAuthEnv(auth) {
  const basic = Buffer.from(`${auth.username}:${auth.secret}`, 'utf8').toString('base64');
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `http.https://${auth.host}/.extraheader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
  };
}
// Text that came back from git, with the credential (as is, and as the Basic header encodes it) masked.
function scrub(text, auth) {
  let out = String(text || '');
  if (!auth) return out;
  const basic = Buffer.from(`${auth.username}:${auth.secret}`, 'utf8').toString('base64');
  for (const s of [auth.secret, basic]) if (s) out = out.split(s).join('[redacted]');
  return out;
}

// What a relay op frame adds for a repository operation ({ repo }) → validated, or throws a 400.
function fromOpFrame(meta) {
  const m = meta || {};
  if (m.repo === undefined || m.repo === null) return { repo: undefined };
  const repo = normalizeRepoAuth(m.repo);
  if (!repo) { const e = new Error('The repository credential sent with this operation is not valid.'); e.status = 400; throw e; }
  return { repo };
}

module.exports = { PROVIDERS, TASK_ID_RE, oneLine, normalizePerson, trailer, commitMessage, normalizeRepoAuth, publicAuth, gitAuthEnv, scrub, fromOpFrame };
