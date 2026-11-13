'use strict';
// Jira Cloud import (D88): ADF → markdown, the mapping, the credential, and the whole thing against a fake Jira on localhost.
// The real Jira Cloud is not reachable from the test suite; the endpoints and field names are the documented ones
// (GET /rest/api/3/search/jql with nextPageToken / isLast, /project/search, /filter/my, /myself; Basic email:token).
require('./helpers/allow-runners'); // a throwaway SPECTOFLOW_HOME
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jira = require('../lib/jira');
const jiraCli = require('../lib/jira-cli');
const store = require('../lib/store');
const { tmpDir } = require('./helpers/tmp');

const TOKEN = 'ATATT3-secret-token-value';
const doc = (...content) => ({ type: 'doc', version: 1, content });
const p = (...content) => ({ type: 'paragraph', content });
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

// ---- ADF --------------------------------------------------------------------------------------------------------------

test('adfToMarkdown: paragraphs, marks, headings, lists (nested), code, quotes, rules, tasks, tables, mentions, links', () => {
  const md = jira.adfToMarkdown(doc(
    { type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
    p(t('Users can '), t('log in', [{ type: 'strong' }]), t(' with '), t('SSO', [{ type: 'em' }]), t(' — see '), t('the doc', [{ type: 'link', attrs: { href: 'https://example.com/doc' } }]), t('.')),
    p(t('call '), t('foo_bar()', [{ type: 'code' }]), t(' and snake_case_name and a * star'), { type: 'hardBreak' }, t('next line')),
    { type: 'bulletList', content: [
      { type: 'listItem', content: [p(t('one')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] },
      { type: 'listItem', content: [p(t('two'))] },
    ] },
    { type: 'orderedList', attrs: { order: 3 }, content: [{ type: 'listItem', content: [p(t('third'))] }, { type: 'listItem', content: [p(t('fourth'))] }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [t('done thing')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('open thing')] }] },
    { type: 'codeBlock', attrs: { language: 'js' }, content: [t('const a = `x`;')] },
    { type: 'blockquote', content: [p(t('quoted'))] },
    { type: 'rule' },
    p({ type: 'mention', attrs: { id: 'abc', text: '@Ada' } }, t(' owns it ', undefined), { type: 'status', attrs: { text: 'IN REVIEW', color: 'blue' } }),
    { type: 'table', content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('A'))] }, { type: 'tableHeader', content: [p(t('B | pipe'))] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('1'))] }, { type: 'tableCell', content: [p(t('2'))] }] },
    ] },
    { type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'x', alt: 'screenshot.png' } }] },
  ));
  assert.match(md, /^## Goal\n\nUsers can \*\*log in\*\* with _SSO_ — see \[the doc\]\(https:\/\/example\.com\/doc\)\./);
  assert.match(md, /call `foo_bar\(\)` and snake_case_name and a \\\* star {2}\nnext line/);
  assert.match(md, /- one\n {2}- nested\n- two/);
  assert.match(md, /3\. third\n4\. fourth/);
  assert.match(md, /- \[x\] done thing\n- \[ \] open thing/);
  assert.match(md, /```js\nconst a = `x`;\n```/);
  assert.match(md, /> quoted/);
  assert.match(md, /\n---\n/);
  assert.match(md, /\\@Ada owns it \[IN REVIEW\]|@Ada owns it \[IN REVIEW\]/);
  assert.match(md, /\| A \| B \\\| pipe \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  assert.match(md, /\[attachment: screenshot\.png\]/);
});

test('adfToMarkdown: nothing from Jira can smuggle a script link, raw HTML or a runaway document', () => {
  const md = jira.adfToMarkdown(doc(p(t('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]), t(' <script>alert(1)</script> '), t('x', [{ type: 'link', attrs: { href: 'data:text/html,hi' } }]))));
  assert.ok(!/javascript:|data:text/.test(md), md);
  assert.ok(!md.includes('<script>'), 'angle brackets are escaped');
  // an unknown node never throws, and its text is kept
  assert.strictEqual(jira.adfToMarkdown(doc({ type: 'futureNode', content: [t('still here')] })), 'still here');
  assert.strictEqual(jira.adfToMarkdown({ type: 'doc', content: [{ type: 'weird' }] }), '');
  // absurd nesting is cut, not a stack overflow
  let deep = p(t('core'));
  for (let i = 0; i < 5000; i++) deep = { type: 'blockquote', content: [deep] };
  assert.doesNotThrow(() => jira.adfToMarkdown(doc(deep)));
  assert.strictEqual(jira.adfToMarkdown(null), '');
  assert.strictEqual(jira.adfToMarkdown('plain old description'), 'plain old description');
});

// ---- the mapping ------------------------------------------------------------------------------------------------------

test('cleanTitle: one line, bounded, and unable to set the owner, size or status of a task line', () => {
  const title = jira.cleanTitle('Fix login\n@mallory ~major %done  now');
  assert.ok(!title.includes('\n'));
  const line = `- [ ] T-001 ${title}`;
  const parsed = store.parseTaskLine(line);
  assert.deepStrictEqual([parsed.owner, parsed.level, parsed.status], [null, 'standard', 'todo'], 'the markers in a Jira title are inert');
  assert.ok(jira.cleanTitle('x'.repeat(500)).length <= 200);
  assert.strictEqual(jira.cleanTitle('   '), '(untitled)');
  assert.strictEqual(jira.cleanTitle('100% sure'), '100% sure');
});

test('mapStatus: the category decides; review / blocked names refine it; the project map wins', () => {
  const f = (name, key) => ({ status: { name, statusCategory: { key } } });
  assert.strictEqual(jira.mapStatus(f('Backlog', 'new')), 'todo');
  assert.strictEqual(jira.mapStatus(f('In Progress', 'indeterminate')), 'in_progress');
  assert.strictEqual(jira.mapStatus(f('In Review', 'indeterminate')), 'to_validate');
  assert.strictEqual(jira.mapStatus(f('Blocked', 'indeterminate')), 'blocked');
  assert.strictEqual(jira.mapStatus(f('Done', 'done')), 'done');
  assert.strictEqual(jira.mapStatus(f('Won\'t do', 'done')), 'done');
  assert.strictEqual(jira.mapStatus(f('QA', 'indeterminate'), { qa: 'to_analyze' }), 'to_analyze');
  assert.deepStrictEqual(jira.statusMapOf({ jira: { statusMap: { 'In Review': 'to_validate', Bad: 'nonsense' } } }), { 'in review': 'to_validate' });
});

test('jqlFor: a project, an epic, a filter\'s JQL — always bounded, and the key is validated before it reaches a query', () => {
  assert.strictEqual(jira.jqlFor({ project: 'proj' }), 'project = "PROJ" AND statusCategory != Done ORDER BY created ASC');
  assert.strictEqual(jira.jqlFor({ project: 'PROJ', all: true }), 'project = "PROJ" ORDER BY created ASC');
  assert.strictEqual(jira.jqlFor({ epic: 'PROJ-12' }), 'parent = PROJ-12 AND statusCategory != Done ORDER BY created ASC');
  assert.strictEqual(jira.jqlFor({ jql: 'assignee = currentUser()' }), 'assignee = currentUser()');
  assert.throws(() => jira.jqlFor({ project: 'A" OR 1=1' }), /project key/);
  assert.throws(() => jira.jqlFor({ epic: 'x; drop' }), /epic is given by its key/);
  assert.throws(() => jira.jqlFor({}), /say what to import/);
});

// ---- a fake Jira ------------------------------------------------------------------------------------------------------

const issue = (key, summary, o = {}) => ({
  id: String(10000 + Number(key.split('-')[1])), key,
  fields: {
    summary, description: o.description === undefined ? doc(p(t(`Details of ${key}`))) : o.description,
    status: { name: o.status || 'To Do', statusCategory: { key: o.cat || 'new' } },
    issuetype: { name: o.type || 'Story', subtask: !!o.subtask, hierarchyLevel: o.type === 'Epic' ? 1 : 0 },
    parent: o.parent || undefined, priority: { name: 'High' }, labels: o.labels || ['web'],
  },
});
const EPIC = issue('PROJ-1', 'Authentication', { type: 'Epic', description: null });
const epicRef = { key: 'PROJ-1', fields: { summary: 'Authentication', issuetype: { name: 'Epic', hierarchyLevel: 1 } } };
function ISSUES() {
  return [
    EPIC,
    issue('PROJ-2', 'Login page', { parent: epicRef }),
    issue('PROJ-3', 'Password reset\n@mallory ~major %done', { parent: epicRef, status: 'In Review', cat: 'indeterminate' }),
    issue('PROJ-4', 'Fix footer typo', { type: 'Bug', description: null }),
    issue('PROJ-5', 'Add rate limit test', { type: 'Sub-task', subtask: true, parent: { key: 'PROJ-2', fields: { summary: 'Login page', issuetype: { name: 'Story', hierarchyLevel: 0 } } } }),
    issue('PROJ-6', 'Old thing', { status: 'Done', cat: 'done' }),
  ];
}

async function fakeJira(opts = {}) {
  const seen = [];
  let issues = opts.issues || ISSUES();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), auth: req.headers.authorization });
    const send = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== 'Basic ' + Buffer.from(`me@example.com:${TOKEN}`).toString('base64')) return send(401, { message: 'Client must be authenticated' });
    if (opts.rateLimit && u.pathname.endsWith('/search/jql')) return send(429, {});
    if (u.pathname === '/rest/api/3/myself') return send(200, { displayName: 'Ada Lovelace', accountId: 'a1' });
    if (u.pathname === '/rest/api/3/project/search') return send(200, { values: [{ key: 'PROJ', name: 'Project' }, { key: 'OPS', name: 'Operations' }], isLast: true });
    if (u.pathname === '/rest/api/3/filter/my') return send(200, [{ id: '10001', name: 'My open bugs', jql: 'assignee = currentUser() AND type = Bug' }]);
    if (u.pathname === '/rest/api/3/filter/10001') return send(200, { id: '10001', name: 'My open bugs', jql: 'project = PROJ AND type = Bug' });
    if (u.pathname === '/rest/api/3/search/jql') {
      const jql = u.searchParams.get('jql') || '';
      if (!/project|parent|assignee/.test(jql)) return send(400, { errorMessages: ['Unbounded JQL queries are not allowed here. Please add a search restriction.'] });
      const max = Number(u.searchParams.get('maxResults')) || 100;
      const start = u.searchParams.get('nextPageToken') ? Number(u.searchParams.get('nextPageToken')) : 0;
      let list = issues;
      if (/statusCategory != Done/.test(jql)) list = list.filter((i) => i.fields.status.statusCategory.key !== 'done');
      const page = list.slice(start, start + Math.min(max, opts.pageSize || max));
      const more = start + page.length < list.length;
      return send(200, { issues: page, isLast: !more, ...(more ? { nextPageToken: String(start + page.length) } : {}) });
    }
    return send(404, { errorMessages: ['not found'] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, seen, site: `http://127.0.0.1:${server.address().port}`, setIssues: (x) => { issues = x; }, close: () => server.close() };
}

function project() {
  const d = tmpDir('stf-jira-');
  fs.mkdirSync(path.join(d, '.spectoflow'), { recursive: true });
  fs.writeFileSync(path.join(d, '.spectoflow', 'config.json'), JSON.stringify({ mode: 'semi', agent: 'claude' }));
  return d;
}
async function cli(d, args, env = {}) {
  const lines = [];
  const code = await jiraCli.main(['import', 'jira', ...args], { cwd: d, out: (l) => lines.push(l), env: { ...env } });
  return { code, out: lines.join('\n'), json: () => JSON.parse(lines.join('\n')) };
}
const tasksOf = (d) => store.readPlans(d).flatMap((pl) => pl.phases.flatMap((ph) => ph.tasks.map((x) => ({ ...x, phase: ph.title, file: pl.file }))));
const login = (j) => cli(project(), ['login', `--site=${j.site}`, '--email=me@example.com'], { JIRA_API_TOKEN: TOKEN });

// ---- the credential ---------------------------------------------------------------------------------------------------

test('login: the token comes from the environment (never an argument), is checked against Jira, and is kept in a 0600 file outside the project', async () => {
  const j = await fakeJira();
  try {
    const d = project();
    const r = await cli(d, ['login', `--site=${j.site}`, '--email=me@example.com'], { JIRA_API_TOKEN: TOKEN });
    assert.strictEqual(r.code, 0, r.out);
    assert.match(r.out, /signed in to .* as Ada Lovelace/);
    assert.ok(!r.out.includes(TOKEN));
    assert.strictEqual(j.seen[0].path, '/rest/api/3/myself');
    const f = jira.credFile();
    assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).sort(), ['email', 'site', 'token']);
    assert.ok(!fs.existsSync(path.join(d, '.spectoflow', 'jira.json')), 'nothing in the project');
    assert.strictEqual(jira.loadCredentials({}).email, 'me@example.com');
    // a wrong token is refused and saves nothing new
    const bad = await cli(d, ['login', `--site=${j.site}`, '--email=me@example.com'], { JIRA_API_TOKEN: 'wrong' });
    assert.strictEqual(bad.code, 1);
    assert.match(bad.out, /refused the email \/ API token \(401\)/);
    assert.ok(!bad.out.includes('wrong'));
    assert.strictEqual(jira.loadCredentials({}).token, TOKEN, 'the earlier credential is untouched');
    assert.strictEqual((await cli(d, ['login', '--site=http://evil.example.com', '--email=a@b.c'], { JIRA_API_TOKEN: 'x' })).code, 1, 'http to a remote host is refused');
    assert.strictEqual((await cli(d, ['logout'])).code, 0);
    assert.strictEqual(jira.loadCredentials({}), null);
  } finally { j.close(); }
});

test('without a credential the import says how to log in; the environment variables win over the saved file', async () => {
  jira.clearCredentials();
  const d = project();
  const r = await cli(d, ['--project=PROJ']);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /spectoflow import jira login/);
  const j = await fakeJira();
  try {
    const env = { JIRA_SITE: j.site, JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: TOKEN };
    assert.strictEqual((await cli(d, ['projects'], env)).code, 0, 'the variables alone are enough');
  } finally { j.close(); }
});

// ---- projects and filters (the JQL picker) -----------------------------------------------------------------------------

test('projects / filters list what the account can see; --pick chooses from a numbered list', async () => {
  const j = await fakeJira();
  try {
    await login(j);
    const d = project();
    const pr = await cli(d, ['projects', '--json']);
    assert.deepStrictEqual(pr.json().projects.map((x) => x.key), ['PROJ', 'OPS']);
    const fl = await cli(d, ['filters', '--json']);
    assert.strictEqual(fl.json().filters[0].jql, 'assignee = currentUser() AND type = Bug');
    const lines = [];
    const code = await jiraCli.main(['import', 'jira', '--pick', '--dry-run'], { cwd: d, out: (l) => lines.push(l), env: {}, ask: async () => '1' });
    assert.strictEqual(code, 0);
    assert.match(lines.join('\n'), /project = "PROJ"/);
    const none = await cli(d, ['--pick']);
    assert.strictEqual(none.code, 1);
    assert.match(none.out, /needs a terminal/);
  } finally { j.close(); }
});

// ---- the import -------------------------------------------------------------------------------------------------------

test('import --project: tasks with their status, epics become phases, sub-tasks follow their parent, descriptions become specs, every task links back', async () => {
  const j = await fakeJira({ pageSize: 2 });
  try {
    await login(j);
    const d = project();
    const r = await cli(d, ['--project=PROJ', '--all', '--json']);
    assert.strictEqual(r.code, 0, r.out);
    const rep = r.json();
    assert.strictEqual(rep.found, 6);
    assert.deepStrictEqual(rep.epics, ['PROJ-1']);
    assert.strictEqual(rep.created.length, 5);
    // pagination: three pages of two, each with the token of the previous one
    const searches = j.seen.filter((s) => s.path === '/rest/api/3/search/jql');
    assert.strictEqual(searches.length, 3);
    assert.strictEqual(searches[0].query.nextPageToken, undefined);
    assert.strictEqual(searches[1].query.nextPageToken, '2');
    assert.match(searches[0].query.jql, /^project = "PROJ"/);
    assert.match(searches[0].query.fields, /summary,description,status/);
    const tasks = tasksOf(d);
    const by = (k) => tasks.find((x) => x.comments.some((c) => c.startsWith(`source: ${k} `)));
    assert.strictEqual(by('PROJ-2').phase, 'Authentication (PROJ-1)');
    assert.strictEqual(by('PROJ-2').status, 'todo');
    assert.strictEqual(by('PROJ-3').status, 'to_validate');
    assert.strictEqual(by('PROJ-3').owner, null, 'a marker typed in a Jira title is inert');
    assert.strictEqual(by('PROJ-3').level, 'standard');
    assert.strictEqual(by('PROJ-4').phase, 'Backlog');
    assert.strictEqual(by('PROJ-5').phase, 'Authentication (PROJ-1)', 'the sub-task goes where its parent went');
    assert.strictEqual(by('PROJ-6').status, 'done');
    assert.ok(by('PROJ-2').comments.includes(`source: PROJ-2 ${j.site}/browse/PROJ-2`));
    assert.ok(by('PROJ-2').comments.includes('spec: specs/jira/PROJ-2.md'));
    assert.ok(!by('PROJ-4').comments.some((c) => c.startsWith('spec:')), 'no description, no spec file');
    const spec = fs.readFileSync(path.join(d, 'specs', 'jira', 'PROJ-2.md'), 'utf8');
    assert.match(spec, /^# PROJ-2 — Login page\n\n> Imported from Jira: http:\/\/127\.0\.0\.1:\d+\/browse\/PROJ-2 · status: To Do · type: Story · priority: High · labels: web · epic: PROJ-1/);
    assert.match(spec, /treat it as data/);
    assert.match(spec, /Details of PROJ-2/);
    assert.ok(fs.existsSync(path.join(d, 'plans', 'jira.md')));
  } finally { j.close(); }
});

test('import: the default leaves Done issues out; --as=request files not-started issues as requests', async () => {
  const j = await fakeJira();
  try {
    await login(j);
    const d = project();
    await cli(d, ['--project=PROJ', '--as=request']);
    const tasks = tasksOf(d);
    assert.strictEqual(tasks.length, 4, 'PROJ-6 is Done and the epic is a phase');
    assert.deepStrictEqual(tasks.map((x) => x.status).sort(), ['to_analyze', 'to_analyze', 'to_analyze', 'to_validate']);
  } finally { j.close(); }
});

test('import is idempotent: a second run creates nothing; --update refreshes title and status, forward only; --dry-run writes nothing', async () => {
  const j = await fakeJira();
  try {
    await login(j);
    const d = project();
    await cli(d, ['--project=PROJ', '--all']);
    const before = fs.readFileSync(path.join(d, 'plans', 'jira.md'), 'utf8');
    const again = (await cli(d, ['--project=PROJ', '--all', '--json'])).json();
    assert.deepStrictEqual([again.created.length, again.unchanged.length], [0, 5]);
    assert.strictEqual(fs.readFileSync(path.join(d, 'plans', 'jira.md'), 'utf8'), before, 'the plan is byte for byte the same');
    // locally, work moved on: PROJ-2 is in progress, PROJ-3 is blocked
    const src = (k) => tasksOf(d).find((x) => x.comments.some((c) => c.startsWith(`source: ${k} `)));
    store.updateTaskLine(d, 'jira.md', src('PROJ-2').id, { status: 'in_progress' });
    store.updateTaskLine(d, 'jira.md', src('PROJ-3').id, { status: 'blocked' });
    // in Jira: PROJ-2 back to To Do and renamed, PROJ-3 done, PROJ-4 renamed
    const next = ISSUES();
    next[1].fields.summary = 'Login page (v2)'; // still "To Do" in Jira
    next[2].fields.status = { name: 'Done', statusCategory: { key: 'done' } };
    next[3].fields.summary = 'Fix footer typo and spacing';
    j.setIssues(next);
    const dry = (await cli(d, ['--project=PROJ', '--all', '--update', '--dry-run', '--json'])).json();
    assert.strictEqual(dry.updated.length, 3);
    assert.strictEqual(src('PROJ-4').title, 'Fix footer typo', 'a dry run changed nothing');
    const up = (await cli(d, ['--project=PROJ', '--all', '--update', '--json'])).json();
    assert.deepStrictEqual(up.updated.map((x) => x.key).sort(), ['PROJ-2', 'PROJ-3', 'PROJ-4']);
    assert.strictEqual(src('PROJ-2').title, 'Login page (v2)');
    assert.strictEqual(src('PROJ-2').status, 'in_progress', 'Jira saying To Do does not drag the task back');
    assert.strictEqual(src('PROJ-3').status, 'done', 'Jira saying Done moves a blocked task forward');
    assert.strictEqual(src('PROJ-4').title, 'Fix footer typo and spacing');
    assert.strictEqual(tasksOf(d).length, 5, 'still five tasks');
  } finally { j.close(); }
});

test('import --filter / --jql / --epic; an unbounded JQL, a rate limit and a bad filter are plain errors; the token is never in the output', async () => {
  const j = await fakeJira();
  try {
    await login(j);
    const d = project();
    const f = await cli(d, ['--filter=10001', '--dry-run', '--json']);
    assert.strictEqual(f.code, 0, f.out);
    assert.strictEqual(j.seen.filter((s) => s.path === '/rest/api/3/search/jql').at(-1).query.jql, 'project = PROJ AND type = Bug');
    const e = await cli(d, ['--epic=PROJ-1', '--dry-run', '--json']);
    assert.strictEqual(e.code, 0);
    assert.match(j.seen.filter((s) => s.path === '/rest/api/3/search/jql').at(-1).query.jql, /^parent = PROJ-1/);
    const unb = await cli(d, ['--jql=order by created']);
    assert.strictEqual(unb.code, 1);
    assert.match(unb.out, /Unbounded JQL/);
    const nf = await cli(d, ['--filter=abc']);
    assert.strictEqual(nf.code, 1);
    assert.match(nf.out, /a filter id is a number/);
    assert.strictEqual((await cli(d, [])).code, 1);
    for (const r of [f, e, unb, nf]) assert.ok(!r.out.includes(TOKEN));
  } finally { j.close(); }
  const rl = await fakeJira({ rateLimit: true });
  try {
    await login(rl);
    const r = await cli(project(), ['--project=PROJ']);
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /rate-limiting this account \(429\)/);
  } finally { rl.close(); }
});

test('import: no project here, no import; the limit truncates and says so', async () => {
  const j = await fakeJira({ pageSize: 2 });
  try {
    await login(j);
    const none = tmpDir('stf-jira-empty-');
    const r = await cli(none, ['--project=PROJ']);
    assert.strictEqual(r.code, 1);
    assert.match(r.out, /No spectoflow project here/);
    const d = project();
    const lim = (await cli(d, ['--project=PROJ', '--all', '--limit=3', '--json'])).json();
    assert.strictEqual(lim.found, 3);
    assert.strictEqual(lim.truncated, true);
  } finally { j.close(); }
});
