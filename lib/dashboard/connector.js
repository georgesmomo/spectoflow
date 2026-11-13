'use strict';
/*
 * The local hub's outbound connector to an online dashboard (docs/online-dashboard-connector-design.md §2).
 * One connection per machine; JSON frames:
 *   up:   auth {token,version} · hello {machineName,projects,runner?} · event {p,event} · snapshot {p,project} · reply {reqId,result|error} · pong
 *   down: auth-ok {machineId} · op {reqId,p,op,args,actor?,account?,repo?} · provision {reqId,args} · ping
 * `provision` (D86) asks a team runner to clone a repository and host it as a project; `hello.runner` says this machine is one.
 * The transport is Node's native WebSocket client (zero-dep, Node ≥ 22) — the HTTP long-poll fallback
 * was removed along with shared-hosting support. The hub decides nothing here: it hands in
 * listPublished/readSnapshot/execOp and tees its emit into pushEvent/pushSnapshot. Reconnection:
 * exponential backoff 1 s → 30 s with jitter, forever (a rejected token just keeps reporting why).
 * The token travels in-band (auth frame / Authorization header) — never in a URL, never logged.
 */
const DEFAULT_TIMING = { backoffMin: 1000, backoffMax: 30000, wsOpenTimeout: 15000 };
const REJECTED = 'token rejected by the server — run `spectoflow dashboard login` again';

function createConnector(opts) {
  const { token, machineName, listPublished, readSnapshot, execOp } = opts;
  const version = opts.version || '0.0.0';
  const base = String(opts.url || '').replace(/\/+$/, '');
  // `opts.transport` (remote.json's old `transport` field) is tolerated and ignored: WebSocket only.
  const timing = { ...DEFAULT_TIMING, ...(opts.timing || {}) };
  const log = opts.log || (() => {});

  const state = { connected: false, lastError: null, machineId: null, attempts: 0, since: null };
  let stopped = true;
  let active = null;             // the live transport: { send(frame), close() }
  let generation = 0;            // bumps on every connect/stop so a stale transport's callbacks are ignored
  let reconnectTimer = null;

  function status() {
    return { url: base, machineName, connected: state.connected, transport: 'ws', lastError: state.lastError, machineId: state.machineId, since: state.since };
  }

  // ---- frames ----
  async function handleDownward(frame, send) {
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'auth-ok') { state.machineId = frame.machineId || null; onConnected(); return; }
    if (frame.type === 'ping') { send({ type: 'pong' }); return; }
    if (frame.type === 'op' || frame.type === 'provision') {
      let reply;
      try {
        let result;
        if (frame.type === 'op') result = await execOp(frame.p, frame.op, frame.args || {}, { actor: frame.actor, account: frame.account, ...(frame.repo ? { repo: frame.repo } : {}) });
        else if (typeof opts.provision === 'function') result = await opts.provision(frame.args || {});
        else { const e = new Error('This machine does not accept projects from the server.'); e.status = 403; throw e; }
        reply = { type: 'reply', reqId: frame.reqId, result: result === undefined ? {} : result };
      } catch (e) {
        reply = { type: 'reply', reqId: frame.reqId, error: { status: Number(e && e.status) || 500, message: String(e && e.message || e) } };
      }
      send(reply);
    }
  }
  function onConnected() {
    state.connected = true; state.lastError = null; state.attempts = 0; state.since = new Date().toISOString();
    log(`online dashboard: connected to ${base}`);
    announce();
  }
  async function announce() {
    const t = active;
    if (!t || !state.connected) return;
    const projects = listPublished();
    t.send({ type: 'hello', machineName, projects, ...(opts.runner ? { runner: true } : {}) });
    for (const p of projects) {
      try { const project = await readSnapshot(p.localId); if (project && t === active) t.send({ type: 'snapshot', p: p.localId, project }); }
      catch (e) { log(`online dashboard: snapshot of ${p.localId} failed: ${e.message}`); }
    }
  }
  function pushEvent(localId, event) { if (active && state.connected) active.send({ type: 'event', p: localId, event }); }
  function pushSnapshot(localId, project) { if (active && state.connected) active.send({ type: 'snapshot', p: localId, project }); }

  // ---- lifecycle ----
  function onDisconnected(gen, err) {
    if (gen !== generation) return;           // a transport we already replaced
    const was = state.connected;
    state.connected = false; active = null;
    if (err) state.lastError = String(err.message || err);
    if (was) log(`online dashboard: disconnected from ${base}${err ? ' — ' + state.lastError : ''}`);
    if (stopped) return;
    scheduleReconnect();
  }
  function backoff() {
    const exp = Math.min(timing.backoffMax, timing.backoffMin * 2 ** Math.min(state.attempts, 10));
    state.attempts++;
    return Math.round(exp * (0.75 + Math.random() * 0.5));
  }
  function scheduleReconnect() { clearTimeout(reconnectTimer); reconnectTimer = setTimeout(connect, backoff()); }
  function connect() {
    if (stopped) return;
    clearTimeout(reconnectTimer);
    const gen = ++generation;
    active = wsTransport(gen);
  }
  function start() { if (!stopped) return; stopped = false; state.attempts = 0; connect(); }
  function stop() {
    stopped = true; generation++;
    clearTimeout(reconnectTimer);
    const t = active; active = null; state.connected = false;
    if (t) t.close();
  }
  function forceReconnect() {
    if (stopped) return;
    const t = active; generation++; active = null; state.connected = false; state.attempts = 0;
    if (t) t.close();
    connect();
  }

  // ---- native WebSocket ----
  // A handshake that never resolves (no open/error/close at all — observed on some platforms when
  // the server rejects the upgrade with a plain HTTP response) must still fail: wsOpenTimeout bounds
  // it so the connector always retries instead of hanging forever.
  function wsTransport(gen) {
    let ws, settled = false, lastErr = null;
    const settle = (err) => { if (settled) return; settled = true; clearTimeout(openTimer); onDisconnected(gen, err); };
    try { ws = new WebSocket(base.replace(/^http/, 'ws') + '/connector/ws'); }
    catch (e) { setImmediate(() => settle(e)); return { send() {}, close() {} }; }
    const openTimer = setTimeout(() => {
      try { ws.close(); } catch (_) {}
      settle(new Error('WebSocket handshake timed out'));
    }, timing.wsOpenTimeout);
    const send = (frame) => { if (ws.readyState === 1) ws.send(JSON.stringify(frame)); };
    ws.addEventListener('open', () => { clearTimeout(openTimer); send({ type: 'auth', token, version }); });
    ws.addEventListener('message', (ev) => { let f; try { f = JSON.parse(String(ev.data)); } catch { return; } handleDownward(f, send); });
    ws.addEventListener('error', (ev) => { lastErr = new Error((ev && ev.message) || 'websocket error'); });
    ws.addEventListener('close', (ev) => {
      const code = ev && ev.code;
      const err = code === 4401 ? new Error(REJECTED) : lastErr || (code && code !== 1000 && code !== 1005 ? new Error(`connection closed (${code}${ev.reason ? ' ' + ev.reason : ''})`) : null);
      settle(err);
    });
    return { send, close: () => { clearTimeout(openTimer); try { ws.close(1000); } catch (_) {} } };
  }

  return { start, stop, status, announce, pushEvent, pushSnapshot, forceReconnect };
}

module.exports = { createConnector, DEFAULT_TIMING };
