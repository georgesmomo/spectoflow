'use strict';
const http = require('http');
const { createStore } = require('./lib/notes');

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function createServer(store = createStore()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/notes') return send(res, 200, store.list());
      if (req.method === 'POST' && url.pathname === '/notes') return send(res, 201, store.add(await readJson(req)));
      const m = /^\/notes\/(\d+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && m) return store.remove(Number(m[1])) ? send(res, 204, {}) : send(res, 404, { error: 'not found' });
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 400, { error: e.message });
    }
  });
}

module.exports = { createServer };

if (require.main === module) {
  createServer().listen(process.env.PORT || 3000, () => console.log('notes-app listening'));
}
