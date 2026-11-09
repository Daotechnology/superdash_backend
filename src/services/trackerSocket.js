'use strict';

const { WebSocketServer } = require('ws');
const logger = require('../utils/logger');
const { hasPermission } = require('../middlewares/auth');
const { registerWsRoute, authenticateSocket, startHeartbeat } = require('./wsRouter');
const trackerLive = require('./trackerLive');

// Live tracker positions for the map: wss://<host>/ws/trackers?token=<JWT>
//
// Server → client:
//   { "type": "snapshot",  "trackers": [...], "server_time" }  on connect, after
//        a filter change, and whenever the server resyncs with the aggregator
//   { "type": "positions", "trackers": [...], "server_time" }  changed trackers
//        only, at most once a second
//   { "type": "error", "message" }
//
// Client → server (optional):
//   { "action": "filter", "fleet_id": "<id>" }       one fleet's trackers
//   { "action": "filter", "asset_ids": ["…", …] }    specific trackers
//   { "action": "filter" }                           all trackers again
//
// A tracker row has the same fields as GET /trackers, plus speed_kmh, course,
// ignition, online and motion. Needs trackers.view, as GET /trackers does.

const PATH = '/ws/trackers';
const MAX_ASSET_FILTER = 500;

const send = (ws, msg) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

const matches = (filter, row) => {
  if (!filter) return true;
  if (filter.fleetId) return row.fleet_id === filter.fleetId;
  if (filter.assetIds) return filter.assetIds.has(row.asset_id);
  return true;
};

const sendSnapshot = async (ws) => {
  try {
    const rows = (await trackerLive.snapshot()).filter((r) => matches(ws.filter, r));
    send(ws, { type: 'snapshot', trackers: rows, server_time: new Date().toISOString() });
  } catch (err) {
    logger.warn({ err: err.message }, 'tracker socket: snapshot unavailable');
    send(ws, { type: 'error', message: 'Live positions temporarily unavailable; retrying' });
  }
};

const handleMessage = (ws, raw) => {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    send(ws, { type: 'error', message: 'Messages must be JSON' });
    return;
  }
  if (msg?.action !== 'filter') {
    send(ws, { type: 'error', message: 'Expected { action: "filter", fleet_id | asset_ids }' });
    return;
  }
  if (msg.fleet_id) {
    ws.filter = { fleetId: String(msg.fleet_id) };
  } else if (Array.isArray(msg.asset_ids)) {
    if (msg.asset_ids.length > MAX_ASSET_FILTER) {
      send(ws, { type: 'error', message: `asset_ids is limited to ${MAX_ASSET_FILTER}` });
      return;
    }
    ws.filter = { assetIds: new Set(msg.asset_ids.map(String)) };
  } else {
    ws.filter = null;
  }
  sendSnapshot(ws);
};

const attachTrackerSocket = (server) => {
  const wss = new WebSocketServer({ noServer: true });
  registerWsRoute(server, PATH, wss);
  startHeartbeat(wss);

  wss.on('connection', (ws, req) => {
    ws.user = authenticateSocket(ws, req);
    if (!ws.user) return;
    if (!hasPermission(ws.user, 'trackers.view')) {
      send(ws, { type: 'error', message: 'Missing required permission: trackers.view' });
      ws.close(4003, 'Forbidden');
      return;
    }
    ws.filter = null;

    const unsubscribe = trackerLive.subscribe((rows, { snapshot }) => {
      if (snapshot) {
        sendSnapshot(ws);
        return;
      }
      const mine = rows.filter((r) => matches(ws.filter, r));
      if (mine.length) send(ws, { type: 'positions', trackers: mine, server_time: new Date().toISOString() });
    });

    ws.on('message', (raw) => handleMessage(ws, raw.toString()));
    ws.on('close', unsubscribe);
    sendSnapshot(ws);
  });

  return wss;
};

module.exports = { attachTrackerSocket, PATH };
