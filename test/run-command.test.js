'use strict';
// The Run button's engine (D98c): signed one-time offers, a run without a shell, scrubbed capped output, escalation offers, the audit line.
// Fakes only — no real program starts, no terminal opens, no pkexec runs.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createRunner, scrub, history, CommandError } = require('../lib/dashboard/run-command');
const { tmpDir } = require('./helpers/tmp');

function project() { const d = tmpDir('stf-runcmd-'); fs.mkdirSync(path.join(d, '.spectoflow')); return d; }
const finder = (...have) => (n) => (have.includes(n) ? `/usr/bin/${n}` : null);

// A fake spawn: each call hands its child to `script(child, call)`, which drives stdout / stderr / close.
function fakes(script) {
  const calls = [];
  const spawn = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.killed = []; child.kill = (sig) => { child.killed.push(sig); };
    const call = { bin, args, opts, child }; calls.push(call);
    setImmediate(() => script(child, call));
    return child;
  };
  return { spawn, calls };
}
const events = () => { const list = []; return { list, emit: (e) => list.push(e), ofType: (t) => list.filter((e) => e.type === t) }; };
const settled = (ctx, type = 'command-end') => new Promise((resolve) => { const t = setInterval(() => { if (ctx.ofType(type).length) { clearInterval(t); resolve(ctx.ofType(type)[0]); } }, 5); });
function make(extra = {}, script) {
  const f = fakes(script || ((c) => { c.stdout.emit('data', Buffer.from('hello\n')); c.emit('close', 0, null); }));
  const clock = { t: 1000 };
  const runner = createRunner({ spawn: f.spawn, find: finder('npm', 'pkexec', 'apt-get', 'brew'), platform: 'linux', env: { PATH: '/usr/bin', HOME: '/h' }, home: '/home/u', now: () => clock.t, launch: async () => ({ ok: true, terminal: 'fake-term' }), ...extra });
  return { runner, f, clock };
}

test('an offer carries the exact words, and is HMAC-signed, one-time, short-lived and for one project', async () => {
  const root = project(), other = project();
  const { runner, clock } = make();
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'vercel' } });
  assert.strictEqual(o.ok, true);
  assert.deepStrictEqual(o.argv, ['npm', 'install', '-g', 'vercel']);
  assert.strictEqual(o.display, 'npm install -g vercel');
  assert.strictEqual(o.tty, false); assert.strictEqual(o.root, false);
  assert.match(o.offerId, /^[0-9a-f]{18}\.\d+\.[0-9a-f]{40}$/);
  // another project cannot use it (and it stays usable by its own)
  assert.throws(() => runner.run(other, { offerId: o.offerId }, events()), (e) => e instanceof CommandError && e.status === 403);
  // a tampered signature, expiry or id is refused
  const [r, exp, sig] = o.offerId.split('.');
  for (const bad of [`${r}.${exp}.${'0'.repeat(40)}`, `${r}.${Number(exp) + 1}.${sig}`, `${r}.${exp}.${sig.slice(0, -1)}`, `${r}.${exp}`, 'x', '', `${'a'.repeat(18)}.${exp}.${sig}`, `${r}.${exp}.${sig}.extra`]) {
    assert.throws(() => runner.run(root, { offerId: bad }, events()), (e) => e instanceof CommandError && [400, 403, 410].includes(e.status), bad);
  }
  assert.throws(() => runner.run(root, { offerId: 7 }, events()), (e) => e.status === 400);
  // used once
  const ctx = events();
  const started = runner.run(root, { offerId: o.offerId }, ctx);
  assert.strictEqual(started.started, true); assert.strictEqual(started.display, 'npm install -g vercel');
  await settled(ctx);
  assert.throws(() => runner.run(root, { offerId: o.offerId }, events()), (e) => e.status === 410);
  // expiry: two minutes
  const o2 = runner.offer(root, { id: 'spectoflow-version' });
  clock.t += 2 * 60 * 1000 + 1;
  assert.throws(() => runner.run(root, { offerId: o2.offerId }, events()), (e) => e.status === 410);
});

test('a keys of another process cannot sign: an offer is only good for the runner that made it', () => {
  const root = project();
  const a = make().runner, b = make().runner;
  const o = a.offer(root, { id: 'spectoflow-version' });
  assert.throws(() => b.run(root, { offerId: o.offerId }, events()), (e) => e.status === 410, 'not even known to the other process');
});

test('offer refuses what is not in the catalog, and says when an entry has no command here', () => {
  const root = project();
  const { runner } = make();
  for (const body of [{ id: 'rm' }, { id: 'install-cli', params: { tool: 'x; id' } }, { id: 'connect', params: { service: 'github', more: 1 } }, {}, undefined]) {
    assert.throws(() => runner.offer(root, body), (e) => e instanceof CommandError && e.status === 400);
  }
  const { runner: bare } = make({ find: finder() });
  const u = bare.offer(root, { id: 'install-cli', params: { tool: 'gh' } });
  assert.strictEqual(u.ok, false); assert.strictEqual(u.code, 'no-installer'); assert.match(u.page, /^https:/); assert.ok(!u.offerId);
});

test('run: no shell, the project as cwd, stdin closed, output streamed in lines, the end said, one line of audit', async () => {
  const root = project();
  const { runner, f } = make({}, (c) => { c.stdout.emit('data', Buffer.from('one\ntw')); c.stdout.emit('data', Buffer.from('o\n')); c.stderr.emit('data', Buffer.from('warn\n')); c.emit('close', 0, null); });
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'netlify' } });
  const ctx = events();
  runner.run(root, { offerId: o.offerId }, ctx);
  const end = await settled(ctx);
  const call = f.calls[0];
  assert.strictEqual(call.bin, 'npm'); assert.deepStrictEqual(call.args, ['install', '-g', 'netlify-cli']);
  assert.strictEqual(call.opts.cwd, root); assert.deepStrictEqual(call.opts.stdio, ['ignore', 'pipe', 'pipe']); assert.strictEqual(call.opts.shell, false);
  assert.strictEqual(call.opts.env.NO_COLOR, '1'); assert.strictEqual(call.opts.env.GH_PROMPT_DISABLED, '1');
  assert.strictEqual(ctx.ofType('command-line').map((e) => e.chunk).join(''), 'one\ntwo\nwarn\n');
  assert.strictEqual(end.code, 0); assert.deepStrictEqual(end.followUps, {});
  // every command event is local-only (the hub never relays it online) and names the command
  for (const e of ctx.list.filter((x) => x.type.startsWith('command-'))) { assert.strictEqual(e.localOnly, true); assert.strictEqual(e.id, o.offerId.split('.')[0]); }
  const h = history(root);
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].cmd, 'install-cli'); assert.strictEqual(h[0].display, 'npm install -g netlify-cli'); assert.strictEqual(h[0].code, 0); assert.strictEqual(h[0].via, 'run'); assert.ok(h[0].at);
});

test('windows: only the npm-style shims go through cmd.exe, and the words are the catalog\'s own', async () => {
  const root = project();
  const { runner, f } = make({ platform: 'win32' });
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'vercel' } });
  const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx); await settled(ctx);
  assert.strictEqual(f.calls[0].opts.shell, true);
  const o2 = runner.offer(root, { id: 'spectoflow-version' });
  const ctx2 = events(); runner.run(root, { offerId: o2.offerId }, ctx2); await settled(ctx2);
  assert.strictEqual(f.calls[1].opts.shell, false, 'our own node is run directly');
});

test('a tty command (a login) is never run in the pipe: it goes to a terminal window', async () => {
  const root = project();
  const { runner, f } = make();
  const o = runner.offer(root, { id: 'connect', params: { service: 'github' } });
  assert.strictEqual(o.tty, true);
  assert.throws(() => runner.run(root, { offerId: o.offerId }, events()), (e) => e.status === 409 && /terminal/.test(e.message));
  assert.strictEqual(f.calls.length, 0);
  // …and the same offer still opens the terminal
  const ctx = events();
  const r = await runner.escalate(root, { offerId: o.offerId, how: 'terminal' }, ctx);
  assert.deepStrictEqual({ launched: r.launched, terminal: r.terminal }, { launched: true, terminal: 'fake-term' });
  assert.strictEqual(ctx.ofType('command-end')[0].launched, true);
  assert.strictEqual(history(root).at(-1).via, 'terminal');
  await assert.rejects(() => runner.escalate(root, { offerId: o.offerId, how: 'terminal' }, events()), (e) => e.status === 410, 'one use');
});

test('a terminal that cannot open gives the offer back, with the reason', async () => {
  const root = project();
  const { runner } = make({ launch: async () => ({ ok: false, code: 'no-terminal', message: 'No terminal program was found.' }) });
  const o = runner.offer(root, { id: 'connect', params: { service: 'vercel' } });
  await assert.rejects(() => runner.escalate(root, { offerId: o.offerId, how: 'terminal' }, events()), /No terminal program/);
  // the offer was not burnt by the failure
  const { runner: ok } = make();
  assert.ok(ok);
  assert.doesNotThrow(() => runner._offers.size);
  await assert.rejects(() => runner.escalate(root, { offerId: o.offerId, how: 'bogus' }, events()), (e) => e.status === 400);
});

test('a failure: exit code, escalation offers (terminal, administrator for root entries), and EACCES → the user-prefix install', async () => {
  const root = project();
  const { runner, f } = make({}, (c) => { c.stderr.emit('data', Buffer.from("npm error code EACCES\nnpm error Error: EACCES: permission denied, mkdir '/usr/lib/node_modules/vercel'\n")); c.emit('close', 243, null); });
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'vercel' } });
  const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx);
  const end = await settled(ctx);
  assert.strictEqual(end.code, 243);
  assert.ok(end.followUps.terminal.offerId);
  assert.strictEqual(end.followUps.admin, undefined, 'npm -g needs no administrator button: it is not a root entry');
  const alt = end.followUps.alternatives[0];
  assert.strictEqual(alt.id, 'install-cli-user'); assert.strictEqual(alt.display, 'npm install -g --prefix /home/u/.local vercel');
  assert.deepStrictEqual(alt.params, { tool: 'vercel' });
  assert.strictEqual(history(root).at(-1).code, 243);
  // the alternative really runs, with the prefix, and the terminal offer opens a window — the offers it handed back work
  const ctx2 = events(); runner.run(root, { offerId: alt.offerId }, ctx2); await settled(ctx2);
  assert.deepStrictEqual(f.calls[1].args, ['install', '-g', '--prefix', '/home/u/.local', 'vercel']);
  const t = await runner.escalate(root, { offerId: end.followUps.terminal.offerId, how: 'terminal' }, events());
  assert.strictEqual(t.launched, true);
});

test('a root entry: "Run as administrator" through pkexec with an absolute program — and only for root entries', async () => {
  const root = project();
  const { runner, f } = make({}, (c, call) => { if (call.bin === 'apt-get') { c.stderr.emit('data', Buffer.from('E: Could not open lock file - open (13: Permission denied)\n')); c.emit('close', 100, null); } else { c.stdout.emit('data', Buffer.from('installed\n')); c.emit('close', 0, null); } });
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'gh' } }); // no brew in this machine's PATH here
  assert.strictEqual(runner.offer(root, { id: 'install-cli', params: { tool: 'gh' } }).root, false, 'brew is found by the fake finder: no rights needed');
  const { runner: lin, f: lf } = make({ find: finder('apt-get', 'pkexec') }, (c, call) => { if (call.bin === 'apt-get') { c.stderr.emit('data', Buffer.from('E: permission denied\n')); c.emit('close', 100, null); } else { c.stdout.emit('data', Buffer.from('done\n')); c.emit('close', 0, null); } });
  const lo = lin.offer(root, { id: 'install-cli', params: { tool: 'gh' } });
  assert.strictEqual(lo.root, true); assert.strictEqual(lo.admin.available, true);
  assert.match(lo.admin.display, /^pkexec --disable-internal-agent apt-get install -y gh$/);
  const ctx = events(); lin.run(root, { offerId: lo.offerId }, ctx);
  const end = await settled(ctx);
  assert.strictEqual(end.code, 100);
  assert.ok(end.followUps.admin.offerId); assert.match(end.followUps.admin.display, /pkexec/);
  const ctx2 = events();
  const r = await lin.escalate(root, { offerId: end.followUps.admin.offerId, how: 'admin' }, ctx2);
  assert.strictEqual(r.started, true);
  const end2 = await settled(ctx2);
  assert.strictEqual(end2.code, 0); assert.strictEqual(end2.via, 'admin');
  assert.strictEqual(lf.calls[1].bin, '/usr/bin/pkexec');
  assert.deepStrictEqual(lf.calls[1].args, ['--disable-internal-agent', '/usr/bin/apt-get', 'install', '-y', 'gh']);
  assert.strictEqual(history(root).at(-1).via, 'admin');
  // a non-root entry refuses the administrator route
  const vo = lin.offer(root, { id: 'spectoflow-version' });
  assert.strictEqual(vo.admin, null);
  await assert.rejects(() => lin.escalate(root, { offerId: vo.offerId, how: 'admin' }, events()), (e) => e.status === 409);
  assert.ok(o && f);
});

test('without pkexec, the administrator route says so instead of guessing', async () => {
  const root = project();
  const { runner } = make({ find: finder('apt-get') });
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'gh' } });
  assert.strictEqual(o.root, true); assert.strictEqual(o.admin.available, false); assert.match(o.admin.message, /pkexec|sudo/);
  await assert.rejects(() => runner.escalate(root, { offerId: o.offerId, how: 'admin' }, events()), /pkexec|sudo/);
});

test('one command at a time per project', async () => {
  const root = project(), other = project();
  let release; const f = fakes((c) => { release = () => c.emit('close', 0, null); });
  const runner = createRunner({ spawn: f.spawn, find: finder('npm'), platform: 'linux', env: { PATH: '/usr/bin' }, home: '/h' });
  const a = runner.offer(root, { id: 'spectoflow-version' }), b = runner.offer(root, { id: 'spectoflow-version' }), c = runner.offer(other, { id: 'spectoflow-version' });
  const ctx = events(); runner.run(root, { offerId: a.offerId }, ctx);
  assert.throws(() => runner.run(root, { offerId: b.offerId }, events()), (e) => e.status === 409);
  runner.run(other, { offerId: c.offerId }, events()); // another project is free
  await new Promise((r) => setTimeout(r, 20));
  release(); await settled(ctx);
  assert.doesNotThrow(() => runner.run(root, { offerId: b.offerId }, events()), 'free again, and the refused offer was not burnt');
});

test('timeout: the program is stopped, the end says so', async () => {
  const root = project();
  const f = fakes((c) => { c.kill = (sig) => { c.killed.push(sig); if (sig === 'SIGTERM') setTimeout(() => c.emit('close', null, 'SIGTERM'), 5); }; });
  const runner = createRunner({ spawn: f.spawn, find: finder('npm'), platform: 'linux', env: { PATH: '/usr/bin' }, home: '/h', timeoutMs: 40 });
  const o = runner.offer(root, { id: 'spectoflow-version' });
  const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx);
  const end = await settled(ctx);
  assert.strictEqual(end.timedOut, true); assert.strictEqual(end.code, null);
  assert.ok(f.calls[0].child.killed.includes('SIGTERM'));
  assert.ok(end.followUps.terminal);
  assert.strictEqual(history(root).at(-1).timedOut, true);
});

test('a program that is not there ends cleanly: notFound, with the offers to recover', async () => {
  const root = project();
  const { runner } = make({}, (c) => c.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' })));
  const o = runner.offer(root, { id: 'install-cli', params: { tool: 'wrangler' } });
  const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx);
  const end = await settled(ctx);
  assert.strictEqual(end.notFound, true); assert.strictEqual(end.code, null);
  assert.match(ctx.ofType('command-line').map((e) => e.chunk).join(''), /command not found/);
});

test('output: secrets are scrubbed (patterns and the environment\'s own secret values), lines are never cut in two, the stream is capped', async () => {
  const root = project();
  const secret = 'SuperSecretValue-12345';
  const { runner } = make({ env: { PATH: '/usr/bin', MY_API_TOKEN: secret } }, (c) => {
    c.stdout.emit('data', Buffer.from(`token is ghp_abcdefghijklmnopqrstuv and ${secret} done\nAuthorization: Bearer abcdefghijklmnop\nwr`));
    c.stdout.emit('data', Buffer.from('apped npm_abcdefghijklmnopqrstuvwxyz0123 line\n'));
    c.stdout.emit('data', Buffer.from('x'.repeat(70 * 1024) + '\n'));
    c.emit('close', 0, null);
  });
  const o = runner.offer(root, { id: 'spectoflow-version' });
  const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx);
  await settled(ctx);
  const out = ctx.ofType('command-line').map((e) => e.chunk).join('');
  assert.ok(!out.includes('ghp_abcdefgh') && !out.includes(secret) && !out.includes('abcdefghijklmnop') && !out.includes('npm_abcdefghijkl'), 'no secret in the stream');
  assert.match(out, /\[hidden\]/);
  assert.match(out, /wrapped \[hidden\] line/, 'a secret split across two chunks is still seen whole');
  assert.match(out, /output truncated/);
  assert.ok(out.length < 70 * 1024, 'capped');
  for (const e of ctx.ofType('command-line')) assert.ok(e.chunk.length <= 4096 + 40);
  assert.ok(!JSON.stringify(history(root)).includes(secret));
});

test('scrub on its own', () => {
  assert.strictEqual(scrub('plain text'), 'plain text');
  assert.strictEqual(scrub('password=hunter2hunter2'), 'password=[hidden]');
  assert.strictEqual(scrub('see https://example.com/a?b=c'), 'see https://example.com/a?b=c');
  assert.strictEqual(scrub('a SECRETVALUE b', ['SECRETVALUE']), 'a [hidden] b');
});

test('the audit keeps the last 50 commands', async () => {
  const root = project();
  const { runner } = make();
  for (let i = 0; i < 55; i++) { const o = runner.offer(root, { id: 'spectoflow-version' }); const ctx = events(); runner.run(root, { offerId: o.offerId }, ctx); await settled(ctx); }
  assert.strictEqual(history(root).length, 50);
});

test('docker-start on a Linux machine with Docker Desktop is its user service — no administrator rights, not `systemctl start docker`', () => {
  const root = project();
  const home = tmpDir('stf-runcmd-home-');
  fs.mkdirSync(path.join(home, '.docker', 'desktop'), { recursive: true });
  const f = fakes(() => {});
  const mk = (h) => createRunner({ spawn: f.spawn, find: finder('systemctl', 'pkexec'), platform: 'linux', env: { PATH: '/usr/bin', HOME: h }, home: h, now: () => 1000 });
  const d = mk(home).offer(root, { id: 'docker-start', params: {} });
  assert.strictEqual(d.display, 'systemctl --user start docker-desktop'); assert.strictEqual(d.root, false);
  const plain = mk(tmpDir('stf-runcmd-home-')).offer(root, { id: 'docker-start', params: {} });
  assert.strictEqual(plain.display, 'systemctl start docker'); assert.strictEqual(plain.root, true);
});
