'use strict';
// The connector's part of D86: a runner says so in its hello, a `provision` frame is answered with the provisioner's result or its
// own error (a machine without a provisioner refuses), and an op frame's repository credential reaches execOp only when it is there.
const { test } = require('node:test');
const assert = require('node:assert');
const { createConnector } = require('../lib/dashboard/connector');

// Drives the connector through a fake WebSocket: returns what it sent, and a way to push a frame to it.
async function harness(opts) {
  const sent = [];
  const realWS = global.WebSocket;
  const handlers = {};
  global.WebSocket = class { constructor() { this.readyState = 1; setImmediate(() => handlers.open && handlers.open()); } addEventListener(n, f) { handlers[n] = f; } send(s) { sent.push(JSON.parse(s)); } close() {} };
  const c = createConnector({ url: 'http://x', token: 't', machineName: 'm', listPublished: () => [], readSnapshot: async () => null, execOp: async () => ({ ok: true }), ...opts });
  c.start();
  await new Promise((r) => setTimeout(r, 30));
  const push = async (frame) => { handlers.message({ data: JSON.stringify(frame) }); await new Promise((r) => setTimeout(r, 30)); };
  await push({ type: 'auth-ok', machineId: 'm1' });
  return { sent, push, done: () => { c.stop(); global.WebSocket = realWS; } };
}

test('a runner announces itself in its hello; any other hub does not', async () => {
  for (const runner of [true, false]) {
    const h = await harness({ runner });
    try {
      const hello = h.sent.find((f) => f.type === 'hello');
      assert.strictEqual('runner' in hello, runner);
      if (runner) assert.strictEqual(hello.runner, true);
    } finally { h.done(); }
  }
});

test('a provision frame is answered with the provisioner\'s result, or its error with its status', async () => {
  const calls = [];
  const h = await harness({ provision: async (args) => { calls.push(args); if (args.fail) { const e = new Error('git clone failed: nope'); e.status = 409; throw e; } return { localId: 'abc123', cloned: true }; } });
  try {
    await h.push({ type: 'provision', reqId: 'p1', args: { repo: { provider: 'github', fullName: 'a/b' } } });
    await h.push({ type: 'provision', reqId: 'p2', args: { fail: true } });
    assert.deepStrictEqual(calls[0], { repo: { provider: 'github', fullName: 'a/b' } });
    assert.deepStrictEqual(h.sent.find((f) => f.reqId === 'p1'), { type: 'reply', reqId: 'p1', result: { localId: 'abc123', cloned: true } });
    assert.deepStrictEqual(h.sent.find((f) => f.reqId === 'p2'), { type: 'reply', reqId: 'p2', error: { status: 409, message: 'git clone failed: nope' } });
  } finally { h.done(); }
});

test('a machine with no provisioner refuses a provision frame', async () => {
  const h = await harness({});
  try {
    await h.push({ type: 'provision', reqId: 'p1', args: {} });
    const reply = h.sent.find((f) => f.reqId === 'p1');
    assert.strictEqual(reply.error.status, 403);
    assert.match(reply.error.message, /does not accept projects/);
  } finally { h.done(); }
});

test('an op frame\'s repository credential reaches execOp as meta.repo, and only when the frame has one', async () => {
  const seen = [];
  const h = await harness({ execOp: async (...a) => { seen.push(a); return { ok: true }; } });
  try {
    const repo = { provider: 'github', host: 'github.com' };
    await h.push({ type: 'op', reqId: 'r1', p: 'aaaaaa', op: 'repo.push', args: { id: 'T-1' }, actor: { userId: 'u1' }, repo });
    await h.push({ type: 'op', reqId: 'r2', p: 'aaaaaa', op: 'task.add', args: { title: 'x' }, actor: { userId: 'u1' } });
    assert.deepStrictEqual(seen[0], ['aaaaaa', 'repo.push', { id: 'T-1' }, { actor: { userId: 'u1' }, account: undefined, repo }]);
    assert.ok(!('repo' in seen[1][3]), 'no credential, no key');
    assert.ok(!JSON.stringify(h.sent.filter((f) => f.type === 'reply')).includes('github.com'), 'a reply never echoes the credential');
  } finally { h.done(); }
});
