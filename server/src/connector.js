'use strict';
/*
 * Server side of the local↔server connection (docs/online-dashboard-connector-design.md §2/§3).
 * Authenticates a machine by its Bearer token (hashed lookup in db.machines), keeps one live entry
 * per connected machine (its WebSocket sockets), and hands every recognized upward frame to
 * onFrame(machineId, frame) — relay.js is the real consumer; this file knows nothing about ROUTES or
 * op semantics, only the wire protocol and who is connected. WebSocket is the only transport (the
 * HTTP long-poll fallback was removed in 0.4.0 along with shared-hosting support).
 */

// A snapshot frame carries a whole project (plans, tasks, config) — generous, but bounded.
const WS_MAX_PAYLOAD = 10 * 1024 * 1024;
const REVOCATION_CHECK_MS = 30000;

function createRegistry() {
  const machines = new Map(); // machineId -> entry
  function entry(machineId) {
    let e = machines.get(machineId);
    if (!e) { e = { name: null, connected: false, transport: null, lastSeen: null, sockets: new Set() }; machines.set(machineId, e); }
    return e;
  }
  function markWsConnected(machineId, socket) { const e = entry(machineId); e.sockets.add(socket); e.connected = true; e.transport = 'ws'; e.lastSeen = new Date(); }
  function markWsDisconnected(machineId, socket) { const e = machines.get(machineId); if (!e) return; e.sockets.delete(socket); if (!e.sockets.size) e.connected = false; }
  function send(machineId, frame) {
    const e = machines.get(machineId);
    if (!e || !e.sockets.size) return false;
    const msg = JSON.stringify(frame);
    for (const s of e.sockets) s.send(msg);
    return true;
  }
  // Terminates every live socket of a machine (token revoked). The 'close' handlers do the cleanup.
  function closeMachine(machineId, code = 4401, reason = 'token revoked') {
    const e = machines.get(machineId);
    if (!e) return 0;
    let n = 0;
    for (const s of [...e.sockets]) {
      n++;
      try { if (typeof s.close === 'function') s.close(code, reason); } catch (_) { /* already closing */ }
      try { if (typeof s.terminate === 'function') s.terminate(); } catch (_) { /* already gone */ }
      e.sockets.delete(s);
    }
    e.connected = false;
    return n;
  }
  function status(machineId) {
    const e = machines.get(machineId);
    return e ? { connected: e.connected, transport: e.transport, lastSeen: e.lastSeen } : { connected: false, transport: null, lastSeen: null };
  }
  return { machines, entry, markWsConnected, markWsDisconnected, send, closeMachine, status };
}

async function registerConnector(app, { db, registry, onFrame, revocationCheckMs }) {
  await app.register(require('@fastify/websocket'), { options: { maxPayload: WS_MAX_PAYLOAD } });

  async function authenticate(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return null;
    return db.machineByToken(token);
  }

  app.post('/connector/whoami', async (req, reply) => {
    const m = await authenticate(req);
    if (!m) return reply.code(401).send({ error: 'Invalid or revoked token.' });
    await db.touchMachine(m.id);
    return { machineId: m.id, name: m.name };
  });

  app.get('/connector/ws', { websocket: true }, (socket, req) => {
    let machineId = null;
    const authTimeout = setTimeout(() => { if (!machineId) { try { socket.close(4408, 'auth timeout'); } catch (_) {} } }, 5000);
    socket.on('message', async (raw) => {
      let frame; try { frame = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (!frame || typeof frame !== 'object') return;
      if (!machineId) {
        if (frame.type !== 'auth') return;
        const m = await authenticate({ headers: { authorization: `Bearer ${frame.token}` } });
        if (!m) { try { socket.close(4401, 'unauthorized'); } catch (_) {} return; }
        clearTimeout(authTimeout);
        machineId = m.id;
        registry.entry(machineId).name = m.name;
        registry.markWsConnected(machineId, socket);
        await db.touchMachine(machineId);
        socket.send(JSON.stringify({ type: 'auth-ok', machineId }));
        return;
      }
      if (frame.type === 'pong') return;
      await db.touchMachine(machineId);
      registry.entry(machineId).lastSeen = new Date();
      onFrame(machineId, frame);
    });
    socket.on('close', () => { clearTimeout(authTimeout); if (machineId) registry.markWsDisconnected(machineId, socket); });
    socket.on('error', () => {});
    const pinger = setInterval(() => { if (socket.readyState === 1) { try { socket.send(JSON.stringify({ type: 'ping' })); } catch (_) {} } }, 25000);
    socket.on('close', () => clearInterval(pinger));
  });

  // A revoked machine token must cut the live connection immediately, not just refuse the next
  // handshake. In this process the revocation arrives as a db event; a revocation made by ANOTHER
  // process (`node cli.js token revoke`) is caught by the periodic re-check below.
  const onMachineRevoked = (machineId) => registry.closeMachine(machineId, 4401, 'token revoked');
  db.events.on('machine-revoked', onMachineRevoked);
  const sweeper = setInterval(async () => {
    for (const [machineId, e] of registry.machines) {
      if (!e.sockets.size) continue;
      try {
        const row = await db.findMachine(machineId);
        if (!row || row.revoked_at) registry.closeMachine(machineId, 4401, 'token revoked');
      } catch (_) { /* transient DB error — retry next tick */ }
    }
  }, revocationCheckMs || REVOCATION_CHECK_MS);
  sweeper.unref();
  app.addHook('onClose', (_i, done) => { clearInterval(sweeper); db.events.off('machine-revoked', onMachineRevoked); done(); });
}

module.exports = { registerConnector, createRegistry, WS_MAX_PAYLOAD };
