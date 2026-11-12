'use strict';
/*
 * Drives the relay as if a machine had sent these frames over its authenticated WebSocket: the
 * connection layer (connector.js) is what turns a socket into `onFrame(machineId, frame)`, so tests
 * of relay behaviour call that entry point directly and await it — deterministic, no sleeping.
 * The machine is marked connected through a fake socket (one per machine, reused across calls).
 */
const sockets = new WeakMap();
function fakeSocket() { const sent = []; return { readyState: 1, send: (s) => sent.push(JSON.parse(s)), close() {}, sent }; }

async function feed(app, machine, frames) {
  let sock = sockets.get(machine);
  if (!sock) { sock = fakeSocket(); sockets.set(machine, sock); app.connectorRegistry.markWsConnected(machine.id, sock); }
  for (const f of frames) if (f.type !== 'auth') await app.relay.onFrame(machine.id, f);
  return sock;
}
module.exports = { feed, fakeSocket };
