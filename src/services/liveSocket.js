'use strict';

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const config = require('../config');
const logger = require('../utils/logger');
const { User } = require('../models/user');
const { Station } = require('../models/station');
const { liveSessionsForStation, liveSession } = require('./liveSessions');

// WebSocket feed for live charging sessions: wss://<host>/ws/sessions?token=<JWT>
//
// The token goes in the query string because a browser WebSocket cannot set
// an Authorization header. It is the same access token the REST API takes.
//
// Client → server (JSON):
//   { "action": "subscribe",   "station_id": "<station _id or code>" }
//   { "action": "subscribe",   "session_id": "<live session id>" }
//   { "action": "unsubscribe", "station_id" | "session_id": "..." }
//
// Server → client (JSON):
//   { "type": "station_sessions", "station_id", "sessions": [...], "server_time" }
//   { "type": "session", "session_id", "session": {...}, "server_time" }
//   { "type": "error", "message" }
//
// A snapshot is sent on subscribe and again whenever something changes —
// energy, power, SoC, a session starting or ending — never just because the
// clock moved: the client ticks the timer itself from started_at.

const PATH = '/ws/sessions';
const POLL_MS = 5 * 1000;
// Under nginx's 60s proxy_read_timeout, so an idle socket is never cut.
const PING_MS = 25 * 1000;
const MAX_SUBSCRIPTIONS = 20;

// One poller per station or session, shared by every socket watching it, so
// ten open screens on the same station cost one upstream call per interval.
const pollers = new Map();

const send = (ws, msg) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

// What a client would see change, minus the clock: elapsed_seconds and
// server_time move every poll and would otherwise push a message each time.
const fingerprint = (payload) => JSON.stringify(payload, (k, v) => (
  k === 'elapsed_seconds' || k === 'server_time' ? undefined : v
));

const startPoller = (key, fetch, toMessage, isFinal) => {
  const poller = { subscribers: new Set(), last: null, lastMessage: null, timer: null, running: false };

  const tick = async () => {
    if (poller.running) return;
    poller.running = true;
    try {
      const payload = await fetch();
      const fp = fingerprint(payload);
      if (fp !== poller.last) {
        poller.last = fp;
        poller.lastMessage = toMessage(payload);
        for (const ws of poller.subscribers) send(ws, poller.lastMessage);
      }
      // An ended session won't change again; stop asking.
      if (isFinal(payload)) clearInterval(poller.timer);
    } catch (err) {
      const message = err.statusCode === 404 ? 'Not found' : 'Live data temporarily unavailable';
      for (const ws of poller.subscribers) send(ws, { type: 'error', key, message });
      if (err.statusCode === 404) clearInterval(poller.timer);
      else logger.warn({ err, key }, 'live sessions poll failed');
    } finally {
      poller.running = false;
    }
  };

  poller.tick = tick;
  poller.timer = setInterval(tick, POLL_MS);
  pollers.set(key, poller);
  tick();
  return poller;
};

const subscribe = (ws, key, factory) => {
  if (ws.subs.has(key)) return;
  if (ws.subs.size >= MAX_SUBSCRIPTIONS) {
    send(ws, { type: 'error', message: `At most ${MAX_SUBSCRIPTIONS} subscriptions per connection` });
    return;
  }
  const poller = pollers.get(key) ?? factory();
  poller.subscribers.add(ws);
  ws.subs.add(key);
  // A late joiner gets the current snapshot now rather than at the next change.
  if (poller.lastMessage) send(ws, poller.lastMessage);
};

const unsubscribe = (ws, key) => {
  const poller = pollers.get(key);
  ws.subs.delete(key);
  if (!poller) return;
  poller.subscribers.delete(ws);
  if (!poller.subscribers.size) {
    clearInterval(poller.timer);
    pollers.delete(key);
  }
};

const resolveStation = (sid) => {
  const filter = mongoose.Types.ObjectId.isValid(sid) && String(sid).length === 24
    ? { _id: sid }
    : { station_id: String(sid).toUpperCase() };
  return Station.findOne(filter).lean();
};

const hasPermission = (user, perm) => {
  const perms = user.permissions ?? [];
  return perms.includes('*') || perms.includes(perm);
};

// Same rule as the REST station routes (middlewares/stationScope.js): a user
// without the wildcard only sees the stations assigned to them. Read fresh on
// each subscribe so an assignment change applies without reconnecting.
const canSeeStation = async (user, stationId) => {
  if ((user.permissions ?? []).includes('*')) return true;
  const u = await User.findById(user.id).select('station_ids').lean();
  return (u?.station_ids ?? []).some((id) => String(id) === String(stationId));
};

const handleMessage = async (ws, raw) => {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    send(ws, { type: 'error', message: 'Messages must be JSON' });
    return;
  }

  const { action, station_id: stationId, session_id: sessionId } = msg ?? {};
  if (!['subscribe', 'unsubscribe'].includes(action) || (!stationId && !sessionId)) {
    send(ws, { type: 'error', message: 'Expected { action: "subscribe"|"unsubscribe", station_id | session_id }' });
    return;
  }

  if (stationId) {
    if (!hasPermission(ws.user, 'stations:manage')) {
      send(ws, { type: 'error', message: 'Missing required permission: stations:manage' });
      return;
    }
    const station = await resolveStation(stationId);
    if (!station || !(await canSeeStation(ws.user, station._id))) {
      send(ws, { type: 'error', station_id: stationId, message: 'Station not found' });
      return;
    }
    const key = `station:${station._id}`;
    if (action === 'unsubscribe') return unsubscribe(ws, key);
    return subscribe(ws, key, () => startPoller(
      key,
      () => liveSessionsForStation(station),
      (p) => ({ type: 'station_sessions', station_id: String(station._id), ...p }),
      () => false,
    ));
  }

  if (!hasPermission(ws.user, 'charge_boxes:manage') && !hasPermission(ws.user, 'stations:manage')) {
    send(ws, { type: 'error', message: 'Missing required permission: charge_boxes:manage' });
    return;
  }
  const key = `session:${sessionId}`;
  if (action === 'unsubscribe') return unsubscribe(ws, key);
  return subscribe(ws, key, () => startPoller(
    key,
    () => liveSession(sessionId),
    (p) => ({ type: 'session', session_id: sessionId, ...p }),
    (p) => p.session?.status !== 'charging',
  ));
};

const attachLiveSocket = (server) => {
  const wss = new WebSocketServer({ server, path: PATH });

  wss.on('connection', (ws, req) => {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token');
    try {
      ws.user = jwt.verify(token ?? '', config.jwt.secret);
    } catch {
      ws.close(4001, 'Invalid or expired token');
      return;
    }
    ws.subs = new Set();
    ws.alive = true;

    // Close when the token expires, as the REST API would start refusing it.
    // The client reconnects with a refreshed token.
    if (ws.user.exp) {
      const ms = ws.user.exp * 1000 - Date.now();
      ws.expiry = setTimeout(() => ws.close(4001, 'Token expired'), Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    }

    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw) => {
      handleMessage(ws, raw.toString()).catch((err) => {
        logger.warn({ err }, 'live socket message failed');
        send(ws, { type: 'error', message: 'Request failed' });
      });
    });
    ws.on('close', () => {
      clearTimeout(ws.expiry);
      for (const key of [...ws.subs]) unsubscribe(ws, key);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, PING_MS);

  wss.on('close', () => clearInterval(heartbeat));
  return wss;
};

module.exports = { attachLiveSocket, PATH };
