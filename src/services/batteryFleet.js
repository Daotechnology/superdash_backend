'use strict';

const { cachedAggregatorGet } = require('../utils/aggregatorCache');
const { rethrowAggregatorError } = require('../utils/aggregatorClient');
const { Cabinet } = require('../models/station');
const { FleetAsset } = require('../models/fleet');

// The battery fleet as the aggregator tracks it (GET /api/v1/batteries — see
// the aggregator's internal/battery), joined with what only SuperDash knows:
// which station a cabinet belongs to and which fleet a battery is in.
//
// Every battery is fetched in one call and cached briefly: the list is a few
// thousand small rows, and fleet filtering, paging and the summary all need
// the whole set anyway.
const LIST_TTL_MS = 15 * 1000;

const fetchAllBatteries = async () => {
  try {
    const body = await cachedAggregatorGet('batteries', {}, { timeout: 20000, ttlMs: LIST_TTL_MS });
    return body?.data?.batteries ?? [];
  } catch (err) {
    return rethrowAggregatorError(err);
  }
};

// Summary over a set of rows. Active = online and out of a cabinet, i.e. in
// service on a vehicle. Faulty counts BMS faults and faulted cabinet slots;
// BMS alarms (warnings) are counted separately.
const summarize = (rows) => {
  const s = {
    total: rows.length, average_soc: null, active: 0, online: 0, offline: 0,
    faulty: 0, alarm: 0, charging: 0, in_cabinet: 0,
  };
  let socSum = 0;
  let socN = 0;
  for (const r of rows) {
    if (r.soc != null) { socSum += r.soc; socN += 1; }
    if (r.online) {
      s.online += 1;
      if (!r.in_cabinet) s.active += 1;
    } else {
      s.offline += 1;
    }
    if (r.status === 'faulty') s.faulty += 1;
    if (r.status === 'alarm') s.alarm += 1;
    if (r.status === 'charging') s.charging += 1;
    if (r.in_cabinet) s.in_cabinet += 1;
  }
  if (socN) s.average_soc = Math.round((socSum / socN) * 10) / 10;
  return s;
};

// cabinet_id → { cabinet_name, station: { id, station_id, name, location } }
const cabinetIndex = async (cabinetIds) => {
  const ids = [...new Set(cabinetIds.filter(Boolean).map((c) => String(c).toUpperCase()))];
  if (!ids.length) return new Map();
  const cabinets = await Cabinet.find({ cabinet_id: { $in: ids } })
    .populate('station_id', 'name station_id location')
    .lean();
  return new Map(cabinets.map((c) => [c.cabinet_id, {
    cabinet_name: c.name,
    station: c.station_id ? {
      id: String(c.station_id._id),
      station_id: c.station_id.station_id,
      name: c.station_id.name,
      location: c.station_id.location ?? null,
    } : null,
  }]));
};

// battery_id → { id, name } for batteries assigned to a fleet.
const fleetIndex = async (batteryIds) => {
  if (!batteryIds.length) return new Map();
  const docs = await FleetAsset.find({ asset_id: { $in: batteryIds }, fleet_id: { $ne: null } })
    .populate('fleet_id', 'name')
    .lean();
  return new Map(docs.filter((d) => d.fleet_id).map((d) => [d.asset_id, {
    id: String(d.fleet_id._id),
    name: d.fleet_id.name,
  }]));
};

const fleetBatteryIds = async (fleetId) => new Set(
  (await FleetAsset.find({ fleet_id: fleetId }).select('asset_id').lean()).map((d) => d.asset_id),
);

// Where a battery is, for maps and geofences: its own satellite fix, else the
// station of the cabinet it sits in, else its cell-tower estimate.
// accuracy: gps | cabinet | approximate.
const locate = (row, cab) => {
  const p = row.position;
  if (p && p.accuracy === 'gps') {
    return { latitude: p.lat, longitude: p.lng, accuracy: 'gps', speed_kmh: p.speed_kmh, at: p.at };
  }
  const st = cab?.station?.location;
  if (row.in_cabinet && st?.latitude != null && st?.longitude != null) {
    return { latitude: st.latitude, longitude: st.longitude, accuracy: 'cabinet', speed_kmh: 0, at: row.last_seen_at };
  }
  if (p) {
    return { latitude: p.lat, longitude: p.lng, accuracy: 'approximate', speed_kmh: p.speed_kmh, at: p.at };
  }
  return null;
};

// Positions of every battery for the geofence checks, in the same shape as a
// tracker's (geofences/controller.js). Only positions good enough to decide
// inside/outside are given — a cell-tower estimate can be kilometres off and
// would raise false breaches, so it counts as no position.
const geofencePositions = async () => {
  const rows = await fetchAllBatteries();
  const cabs = await cabinetIndex(rows.map((r) => r.cabinet_id));
  return rows.map((r) => {
    const loc = locate(r, cabs.get(r.cabinet_id));
    return {
      asset_id: r.battery_id,
      asset_name: r.battery_id,
      status: r.online ? 'online' : 'offline',
      location: loc && loc.accuracy !== 'approximate'
        ? { latitude: loc.latitude, longitude: loc.longitude }
        : null,
    };
  });
};

module.exports = {
  fetchAllBatteries, summarize, cabinetIndex, fleetIndex, fleetBatteryIds, locate, geofencePositions,
};
