'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');

// Routes WebSocket upgrades to the right server by path. Two `ws` servers
// created with { server, path } on one HTTP server fight over every upgrade —
// each one rejects the other's paths — so every socket registers here instead
// and the HTTP server has a single upgrade handler.
const routes = new Map();
let attached = false;

const registerWsRoute = (server, path, wss) => {
  routes.set(path, wss);
  if (attached) return;
  attached = true;
  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const target = routes.get(pathname);
    if (!target) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
  });
};

// Verifies the ?token= access token (a browser WebSocket can't send an
// Authorization header) and arranges for the socket to close when it expires,
// as the REST API would start refusing it. Returns the token payload, or null
// after closing the socket with 4001.
const authenticateSocket = (ws, req) => {
  const token = new URL(req.url, 'http://localhost').searchParams.get('token');
  let user;
  try {
    user = jwt.verify(token ?? '', config.jwt.secret);
  } catch {
    ws.close(4001, 'Invalid or expired token');
    return null;
  }
  if (user.exp) {
    const ms = user.exp * 1000 - Date.now();
    ws.expiry = setTimeout(() => ws.close(4001, 'Token expired'), Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    ws.on('close', () => clearTimeout(ws.expiry));
  }
  return user;
};

// Drops sockets that stop answering pings — under nginx's 60s read timeout,
// so an idle socket is never cut by the proxy either.
const startHeartbeat = (wss, everyMs = 25 * 1000) => {
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, everyMs);
  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
  });
  wss.on('close', () => clearInterval(timer));
};

module.exports = { registerWsRoute, authenticateSocket, startHeartbeat };
