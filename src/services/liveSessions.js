'use strict';

const { callAggregator } = require('../utils/aggregatorClient');
const { Station, ChargeBox } = require('../models/station');
const { Fleet, FleetAsset } = require('../models/fleet');
const { attachStartDetails } = require('./chargeStartLink');
const logger = require('../utils/logger');

// Live charging sessions — what is charging right now, for the "charging"
// screen: a timer that ticks from started_at and an energy figure that moves
// as the charger sends meter readings (about once a minute).
//
// The timer is the client's job. The server sends started_at and its own
// server_time; the client works out its clock offset once and counts from
// there, so the display ticks every second without a message every second.
// Pushes over /ws/sessions (see services/liveSocket.js) only carry the things
// that actually change: energy, power, SoC, and sessions starting or ending.

// Tracker names change rarely and the aggregator returns the whole fleet at
// once, so one fetch serves every session for a minute.
const TRACKER_CACHE_MS = 60 * 1000;
let trackerCache = { at: 0, byId: new Map() };

const trackerNames = async () => {
  if (Date.now() - trackerCache.at < TRACKER_CACHE_MS) return trackerCache.byId;
  try {
    const d = await callAggregator('trackers', {});
    const byId = new Map((d.trackers ?? []).map((t) => [t.device_id, t.device_name ?? null]));
    trackerCache = { at: Date.now(), byId };
  } catch (err) {
    logger.warn({ err }, 'live sessions: tracker names unavailable');
  }
  return trackerCache.byId;
};

// The vehicle behind a session, from the details recorded at start (see
// models/chargeStart.js): its tracker name, driver and fleet. Null for a
// session started at the charger, which carries no vehicle at all.
const attachVehicles = async (sessions) => {
  const assetIds = [...new Set(sessions.map((s) => s.start_details?.asset_id).filter(Boolean))];
  const fleetIds = [...new Set(sessions.map((s) => s.start_details?.fleet_id).filter(Boolean))];
  if (!assetIds.length && !fleetIds.length) return sessions.map((s) => ({ ...s, vehicle: null }));

  const [names, assets, fleets] = await Promise.all([
    assetIds.length ? trackerNames() : new Map(),
    FleetAsset.find({ asset_id: { $in: assetIds } }).lean(),
    Fleet.find({ _id: { $in: fleetIds } }).select('name').lean(),
  ]);
  const assetById = new Map(assets.map((a) => [a.asset_id, a]));
  const fleetById = new Map(fleets.map((f) => [String(f._id), f]));

  return sessions.map((s) => {
    const d = s.start_details;
    if (!d?.asset_id && !d?.fleet_id) return { ...s, vehicle: null };
    const meta = d.asset_id ? assetById.get(d.asset_id) : null;
    return {
      ...s,
      vehicle: {
        asset_id: d.asset_id ?? null,
        // Custom name first, as everywhere else in the Fleet Asset module.
        name: meta?.asset_name || (d.asset_id ? names.get(d.asset_id) : null) || null,
        driver_name: meta?.driver_name ?? null,
        fleet_id: d.fleet_id ?? null,
        fleet_name: d.fleet_id ? fleetById.get(d.fleet_id)?.name ?? null : null,
      },
    };
  });
};

const shape = (s, box, station, serverTime) => {
  const startedAt = s.started_at ? new Date(s.started_at) : null;
  const until = s.stopped_at ? new Date(s.stopped_at) : serverTime;
  return {
    id: s.id,
    status: s.status, // charging | ended | stale
    chargebox_id: s.chargebox_id,
    chargebox_name: box?.name ?? null,
    charger_type: box?.type ?? null,
    station_id: station?._id ? String(station._id) : null,
    station_name: station?.name ?? null,
    connector_id: s.connector_id,
    started_at: s.started_at,
    // As of server_time. The client keeps counting from started_at.
    elapsed_seconds: startedAt ? Math.max(0, Math.floor((until - startedAt) / 1000)) : 0,
    energy_wh: s.energy_wh ?? 0,
    energy_kwh: +((s.energy_wh ?? 0) / 1000).toFixed(2),
    power_kw: s.power_kw ?? null,
    soc: s.soc ?? null,
    battery_level: s.start_details?.battery_level ?? s.start_soc ?? null,
    battery_level_source: s.start_details?.battery_level_source ?? (s.start_soc != null ? 'charger' : null),
    last_reading_at: s.last_reading_at ?? null,
    source: s.source ?? null,
    source_label: s.source_label ?? null,
    vehicle: s.vehicle ?? null,
    start_details: s.start_details ?? null,
    stopped_session_id: s.stopped_session_id ?? null,
    stopped_at: s.stopped_at ?? null,
    stop_reason: s.stop_reason ?? null,
  };
};

const enrich = async (rawSessions, serverTime) => {
  const withDetails = await attachVehicles(await attachStartDetails(rawSessions));
  const boxIds = [...new Set(withDetails.map((s) => s.chargebox_id))];
  const boxes = await ChargeBox.find({ chargebox_id: { $in: boxIds } }).select('chargebox_id name type station_id').lean();
  const boxById = new Map(boxes.map((b) => [b.chargebox_id, b]));
  const stations = await Station.find({ _id: { $in: boxes.map((b) => b.station_id) } }).select('name').lean();
  const stationById = new Map(stations.map((st) => [String(st._id), st]));
  return withDetails.map((s) => {
    const box = boxById.get(s.chargebox_id);
    return shape(s, box, box ? stationById.get(String(box.station_id)) : null, serverTime);
  });
};

// Sessions charging now on one station's charge boxes.
const liveSessionsForStation = async (station) => {
  const ids = await ChargeBox.find({ station_id: station._id }).distinct('chargebox_id');
  if (!ids.length) return { sessions: [], server_time: new Date().toISOString() };

  const d = await callAggregator('charge-sessions/live', { chargebox_ids: ids.join(',') });
  const serverTime = d.server_time ? new Date(d.server_time) : new Date();
  return { sessions: await enrich(d.sessions ?? [], serverTime), server_time: serverTime.toISOString() };
};

// One session by id (its start event's id), in whatever state it is now.
const liveSession = async (id) => {
  const d = await callAggregator(`charge-sessions/live/${encodeURIComponent(id)}`, {});
  const serverTime = d.server_time ? new Date(d.server_time) : new Date();
  const [session] = await enrich([d.session], serverTime);
  return { session, server_time: serverTime.toISOString() };
};

module.exports = { liveSessionsForStation, liveSession };
