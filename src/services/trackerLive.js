'use strict';

const WebSocket = require('ws');
const config = require('../config');
const logger = require('../utils/logger');
const { callAggregator } = require('../utils/aggregatorClient');
const { FleetAsset } = require('../models/fleet');

// Live tracker positions for the dashboard map.
//
// The aggregator receives positions from Traccar in real time and pushes each
// one over GET /api/v1/stream/trackers (WebSocket). This keeps a single
// upstream connection while anyone is watching, holds the current state of
// every tracker, and hands browsers (services/trackerSocket.js) a snapshot
// followed by batched changes.
//
// State is seeded from GET /trackers and re-seeded on every reconnect: the
// stream carries updates only, so anything published while disconnected is
// recovered from the snapshot rather than lost.

const FLUSH_MS = 1000; // browsers get at most one batch per second
const META_REFRESH_MS = 60 * 1000; // custom names, drivers, fleets
const IDLE_CLOSE_MS = 60 * 1000; // keep upstream open briefly after the last viewer
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 30 * 1000;
// The snapshot's last_seen is when the aggregator last heard from a tracker,
// which can be a little after its last GPS fix. A first position within this
// much of it is accepted rather than mistaken for an old one.
const SNAPSHOT_FIX_TOLERANCE_MS = 2 * 60 * 1000;

// Same rule as GET /trackers (api/trackers/controller.js deriveStatus).
const deriveStatus = (t) => {
  if (t.locked) return 'immobilized';
  if (t.online !== true) return 'offline';
  return t.motion ? 'moving' : 'idle';
};

// raw: the aggregator's view of one tracker; meta: its Fleet Asset record.
const shape = (raw, meta) => ({
  asset_id: raw.device_id,
  asset_name: raw.device_name ?? null,
  status: deriveStatus(raw),
  online: raw.online === true,
  motion: !!raw.motion,
  ignition: raw.ignition ?? null,
  speed_kmh: raw.speed_kmh ?? null,
  course: raw.course ?? null,
  battery: raw.battery_level ?? null,
  location: raw.latitude != null && raw.longitude != null
    ? { latitude: raw.latitude, longitude: raw.longitude }
    : null,
  last_seen: raw.last_seen ?? null,
  custom_name: meta?.asset_name ?? null,
  driver: meta?.driver_name ?? null,
  vehicle_name: meta?.vehicle_name ?? null,
  internal_asset_id: meta?.internal_asset_id ?? null,
  fleet_id: meta?.fleet_id?._id ? String(meta.fleet_id._id) : null,
  fleet_name: meta?.fleet_id?.name ?? null,
});

const state = {
  raw: new Map(), // device_id -> aggregator fields
  meta: new Map(), // device_id -> FleetAsset (populated fleet)
  ready: false,
  readyWaiters: [],
  // While a snapshot loads, pushed updates are held here and applied after
  // it, so the snapshot can't overwrite something newer.
  loading: false,
  pending: [],
  dirty: new Set(),
  listeners: new Set(), // fn(changedRows, { snapshot }) per browser socket
  ws: null,
  connecting: false,
  backoff: BACKOFF_MIN_MS,
  idleTimer: null,
  flushTimer: null,
  metaTimer: null,
  reconnectTimer: null,
  stats: { updates: 0, stale: 0, reconnects: 0 },
};

const row = (id) => shape(state.raw.get(id), state.meta.get(id));

const loadMeta = async () => {
  const docs = await FleetAsset.find({}).populate('fleet_id', 'name').lean();
  state.meta = new Map(docs.map((d) => [d.asset_id, d]));
};

// Full state from the aggregator's tracker list. Everything changed as far as
// browsers are concerned, so they all get a fresh snapshot.
const loadSnapshot = async () => {
  const [d] = await Promise.all([callAggregator('trackers', {}), loadMeta()]);
  const raw = new Map();
  for (const t of d.trackers ?? []) {
    if (!t.device_id) continue;
    raw.set(t.device_id, { ...t, online: t.status === 'online' });
  }
  state.raw = raw;
  state.ready = true;
  state.readyWaiters.splice(0).forEach((resolve) => resolve());
  for (const fn of state.listeners) fn(null, { snapshot: true });
};

// One pushed update. An older fix never overwrites a newer one — Traccar
// replays its backlog after a restart, and the map must not jump backwards.
const apply = (msg) => {
  const d = msg.data ?? {};
  const id = d.device_id;
  if (!id) return;
  const cur = state.raw.get(id) ?? { device_id: id };
  if (msg.type === 'position') {
    const fix = d.fix_time ? new Date(d.fix_time).getTime() : Date.now();
    // last_fix comes only from pushed positions; until there is one, the
    // snapshot's last_seen less a tolerance stands in for it.
    const newest = cur.last_fix ?? (cur.last_seen ? new Date(cur.last_seen).getTime() - SNAPSHOT_FIX_TOLERANCE_MS : 0);
    if (fix < newest) {
      state.stats.stale += 1;
      return;
    }
    Object.assign(cur, {
      device_name: d.device_name || cur.device_name,
      latitude: d.latitude,
      longitude: d.longitude,
      speed_kmh: d.speed_kmh,
      course: d.course,
      motion: d.motion,
      ignition: d.ignition,
      battery_level: d.battery_level ?? cur.battery_level,
      last_seen: new Date(fix).toISOString(),
      last_fix: fix,
      // A device reporting a position is talking to us.
      online: true,
    });
  } else if (msg.type === 'status') {
    cur.device_name = d.device_name || cur.device_name;
    cur.online = d.status === 'online';
  } else {
    return;
  }
  state.raw.set(id, cur);
  state.dirty.add(id);
  state.stats.updates += 1;
};

const flush = () => {
  if (!state.dirty.size || !state.listeners.size) {
    state.dirty.clear();
    return;
  }
  const rows = [...state.dirty].filter((id) => state.raw.has(id)).map(row);
  state.dirty.clear();
  for (const fn of state.listeners) fn(rows, { snapshot: false });
};

const streamUrl = () => `${config.aggregator.baseUrl.replace(/^http/, 'ws')}/api/v1/stream/trackers`;

const scheduleReconnect = () => {
  if (!state.listeners.size || state.reconnectTimer) return;
  const wait = state.backoff;
  state.backoff = Math.min(state.backoff * 2, BACKOFF_MAX_MS);
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    // eslint-disable-next-line no-use-before-define
    connect();
  }, wait);
};

const connect = () => {
  if (state.ws || state.connecting || !state.listeners.size) return;
  state.connecting = true;
  const ws = new WebSocket(streamUrl(), { headers: { 'X-Api-Key': config.aggregator.apiKey } });
  state.ws = ws;

  ws.on('open', async () => {
    state.connecting = false;
    state.backoff = BACKOFF_MIN_MS;
    logger.info('tracker live: connected to aggregator stream');
    // Snapshot after subscribing, so nothing published in between is missed:
    // updates arriving during the load are held, then applied on top.
    state.loading = true;
    state.pending = [];
    try {
      await loadSnapshot();
      state.pending.splice(0).forEach(apply);
    } catch (err) {
      logger.warn({ err }, 'tracker live: snapshot failed; reconnecting');
      ws.terminate();
    } finally {
      state.loading = false;
    }
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === 'hello') return;
    if (state.loading) state.pending.push(msg);
    else apply(msg);
  });
  ws.on('close', () => {
    if (state.ws === ws) state.ws = null;
    state.connecting = false;
    if (state.listeners.size) {
      state.stats.reconnects += 1;
      logger.warn('tracker live: aggregator stream closed; reconnecting');
      scheduleReconnect();
    }
  });
  ws.on('error', (err) => {
    logger.warn({ err: err.message }, 'tracker live: aggregator stream error');
  });
};

const start = () => {
  clearTimeout(state.idleTimer);
  state.idleTimer = null;
  if (!state.flushTimer) state.flushTimer = setInterval(flush, FLUSH_MS);
  if (!state.metaTimer) {
    state.metaTimer = setInterval(() => {
      loadMeta().catch((err) => logger.warn({ err }, 'tracker live: metadata refresh failed'));
    }, META_REFRESH_MS);
  }
  connect();
};

const stop = () => {
  clearInterval(state.flushTimer);
  clearInterval(state.metaTimer);
  clearTimeout(state.reconnectTimer);
  state.flushTimer = null;
  state.metaTimer = null;
  state.reconnectTimer = null;
  state.ready = false;
  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.close();
  }
  logger.info('tracker live: no viewers; aggregator stream closed');
};

// Registers a browser. fn(rows, { snapshot }) is called with changed rows
// every flush, and with (null, { snapshot: true }) when state was reloaded.
// Returns an unsubscribe function.
const subscribe = (fn) => {
  state.listeners.add(fn);
  start();
  return () => {
    state.listeners.delete(fn);
    if (!state.listeners.size && !state.idleTimer) {
      state.idleTimer = setTimeout(() => {
        state.idleTimer = null;
        if (!state.listeners.size) stop();
      }, IDLE_CLOSE_MS);
    }
  };
};

// Every tracker's current row. Waits for the first snapshot (up to 10s).
const snapshot = async () => {
  if (!state.ready) {
    await Promise.race([
      new Promise((resolve) => state.readyWaiters.push(resolve)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('tracker snapshot not ready')), 10000)),
    ]);
  }
  return [...state.raw.keys()].map(row);
};

const stats = () => ({
  connected: !!state.ws && !state.connecting,
  viewers: state.listeners.size,
  trackers: state.raw.size,
  ...state.stats,
});

module.exports = {
  subscribe, snapshot, stats, apply, shape, FLUSH_MS,
};
