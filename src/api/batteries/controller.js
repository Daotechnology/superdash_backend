'use strict';

const { Geofence, GeofenceAsset } = require('../../models/geofence');
const { callAggregator } = require('../../utils/aggregatorClient');
const {
  fetchAllBatteries, summarize, cabinetIndex, fleetIndex, fleetBatteryIds, locate,
} = require('../../services/batteryFleet');
const legacy = require('./legacy');
const { getAssetGeofences } = require('../geofences/controller');
const { success, paginated, noContent } = require('../../utils/response');
const { NotFoundError, BadRequestError } = require('../../utils/errors');

// Battery module: the battery fleet from the aggregator, which tracks every
// battery from its own BMS, its GPS module and the cabinets it sits in.
//
// Turning a battery off is not offered: none of the battery protocols
// (Jinpeng, Kingborh, Tower) has a command for it.

const OEM_ALIASES = { kingbo: 'kingborh' };
const STATUSES = ['faulty', 'alarm', 'charging', 'discharging', 'idle', 'unknown'];
const SORTS = {
  last_seen: (r) => (r.last_seen_at ? Date.parse(r.last_seen_at) : 0),
  battery_id: (r) => r.battery_id,
  soc: (r) => r.soc ?? -1,
  soh: (r) => r.soh ?? -1,
};

const bool = (v) => {
  if (v === undefined || v === '') return undefined;
  if (['true', '1', 'yes', 'online'].includes(String(v).toLowerCase())) return true;
  if (['false', '0', 'no', 'offline'].includes(String(v).toLowerCase())) return false;
  throw new BadRequestError(`Expected true or false, got "${v}"`);
};

// Applies the list/summary filters. oem, online (true|false or
// online|offline), status, in_cabinet, fleet_id and search (part of a battery
// ID, any case).
const filterBatteries = async (rows, q) => {
  const oem = q.oem ? (OEM_ALIASES[String(q.oem).toLowerCase()] ?? String(q.oem).toLowerCase()) : null;
  const status = q.status ? String(q.status).toLowerCase() : null;
  if (status && !STATUSES.includes(status)) {
    throw new BadRequestError(`status must be one of: ${STATUSES.join(', ')}`);
  }
  const online = bool(q.online ?? q.online_status);
  const inCabinet = bool(q.in_cabinet);
  const search = q.search ? String(q.search).trim().toLowerCase() : null;
  const inFleet = q.fleet_id ? await fleetBatteryIds(q.fleet_id) : null;

  return rows.filter((r) => (!oem || r.oem === oem)
    && (!status || r.status === status)
    && (online === undefined || r.online === online)
    && (inCabinet === undefined || r.in_cabinet === inCabinet)
    && (!search || r.battery_id.toLowerCase().includes(search))
    && (!inFleet || inFleet.has(r.battery_id)));
};

const cabinetOf = (r, cabs) => {
  if (!r.in_cabinet) return null;
  const c = cabs.get(String(r.cabinet_id).toUpperCase());
  return {
    cabinet_id: r.cabinet_id,
    box_no: r.slot_no,
    cabinet_name: c?.cabinet_name ?? null,
    station_id: c?.station?.id ?? null,
    station_name: c?.station?.name ?? null,
  };
};

const listRow = (r, cabs, fleets) => ({
  battery_id: r.battery_id,
  oem: r.oem ?? null,
  soc: r.soc,
  soh: r.soh,
  online: r.online,
  status: r.status,
  cabinet: cabinetOf(r, cabs),
  fleet: fleets.get(r.battery_id) ?? null,
  last_seen: r.last_seen_at,
});

// GET /batteries/summary?oem=&online=&status=&fleet_id=&search=
const getBatterySummary = async (req, res) => {
  const rows = await filterBatteries(await fetchAllBatteries(), req.query);
  return success(res, summarize(rows));
};

// GET /batteries?search=&oem=&online=&status=&fleet_id=&in_cabinet=&sort=&order=&page=&limit=
// With cabinet_id it is the old per-cabinet slot list (legacy.js).
const listBatteries = async (req, res) => {
  if (req.query.cabinet_id) return legacy.listCabinetBatteries(req, res);

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const sortKey = SORTS[req.query.sort] ? req.query.sort : 'last_seen';
  const desc = (req.query.order ?? (sortKey === 'battery_id' ? 'asc' : 'desc')) === 'desc';

  const rows = await filterBatteries(await fetchAllBatteries(), req.query);
  const key = SORTS[sortKey];
  rows.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === y) return a.battery_id < b.battery_id ? -1 : 1;
    return (x < y ? -1 : 1) * (desc ? -1 : 1);
  });

  const pageRows = rows.slice((page - 1) * limit, page * limit);
  const [cabs, fleets] = await Promise.all([
    cabinetIndex(pageRows.map((r) => r.cabinet_id)),
    fleetIndex(pageRows.map((r) => r.battery_id)),
  ]);
  return paginated(res, pageRows.map((r) => listRow(r, cabs, fleets)), { page, limit, total: rows.length });
};

const PERIODS = { '24h': 1, '7d': 7, '30d': 30 };
const DAY_MS = 24 * 3600 * 1000;

// Distance travelled since `since`, from the GPS module's odometer: the
// latest reading minus the first one at or after `since`.
const distanceSince = (points, since, odometer) => {
  const first = points.find((p) => p.mileage_km != null && Date.parse(p.at) >= since);
  if (!first || odometer == null) return null;
  return Math.max(0, Math.round((odometer - first.mileage_km) * 10) / 10);
};

const round = (v, dp = 2) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);

// GET /batteries/:batteryId?period=24h|7d|30d (health history window, default 7d)
const getBatteryDetail = async (req, res) => {
  const { batteryId } = req.params;
  const period = PERIODS[req.query.period] ? req.query.period : '7d';
  const id = encodeURIComponent(batteryId);

  const b = await callAggregator(`batteries/${id}`);
  const from = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const [history, cabs, fleets, swaps, geofences, kbBms, swapCycles] = await Promise.all([
    callAggregator(`batteries/${id}/history`, { from }).catch(() => ({ points: [] })),
    cabinetIndex([b.cabinet_id, b.last_cabinet_id]),
    fleetIndex([b.battery_id]),
    legacy.fetchBatterySwaps(b.battery_id, 10),
    GeofenceAsset.find({ asset_id: b.battery_id }).populate('geofence_id', 'name type').lean(),
    // Kingborh batteries report nothing themselves; their cabinet can be
    // asked for a live BMS reading while they are seated.
    b.oem === 'kingborh' && b.in_cabinet ? legacy.fetchBatteryBMS(b.cabinet_id, b.slot_no) : null,
    b.cycles == null ? legacy.fetchBatteryCycles(b.battery_id) : null,
  ]);
  const bms = kbBms && (!kbBms.battery_id || kbBms.battery_id === b.battery_id) ? kbBms : null;

  const points = history.points ?? [];
  const now = Date.now();
  const odometer = b.mileage_km ?? null;

  const cells = b.cell_voltages_mv?.length
    ? b.cell_voltages_mv
    : (bms?.cell_voltages ?? []).map((v) => Math.round(v * 1000));
  const cellSpread = cells.length > 1 ? Math.max(...cells) - Math.min(...cells) : null;
  const voltage = b.voltage_v ?? bms?.voltage_v ?? null;
  const cycles = b.cycles ?? swapCycles ?? null;

  let diagnosis = null;
  if (b.status === 'faulty' || b.status === 'alarm') {
    const d = legacy.diagnoseFault(
      'faulty',
      { voltage_v: voltage, t1: b.temp_battery_c ?? bms?.t1 ?? null, t2: b.temp_bms_c ?? bms?.t2 ?? null },
      cells.map((mv) => mv / 1000),
      b.soc,
    );
    const code = b.status === 'faulty' ? b.fault_code : b.alarm_code;
    diagnosis = {
      reason: [code ? `BMS ${b.status === 'faulty' ? 'fault' : 'alarm'} code ${code}` : null, d?.reason]
        .filter(Boolean).join('; '),
      advice: d?.advice ?? null,
    };
  }

  const since = now - PERIODS[period] * DAY_MS;
  const cabMeta = cabs.get(String(b.cabinet_id ?? '').toUpperCase());
  const lastCab = cabs.get(String(b.last_cabinet_id ?? '').toUpperCase());

  return success(res, {
    battery_id: b.battery_id,
    oem: b.oem ?? null,
    soc: b.soc,
    soh: b.soh,
    online: b.online,
    status: b.status,
    last_seen: b.last_seen_at,
    first_seen: b.first_seen_at,
    cabinet: cabinetOf(b, cabs),
    last_cabinet: b.last_cabinet_id ? {
      cabinet_id: b.last_cabinet_id,
      box_no: b.last_slot_no ?? null,
      cabinet_name: lastCab?.cabinet_name ?? null,
      station_name: lastCab?.station?.name ?? null,
      at: b.last_cabinet_at ?? null,
    } : null,
    fleet: fleets.get(b.battery_id) ?? null,

    // Best known position: gps (the battery's own satellite fix), cabinet
    // (the station it is seated at) or approximate (cell-tower estimate,
    // can be kilometres off).
    location: locate(b, cabMeta),
    last_gps_fix: b.location ?? null,
    last_approximate_fix: b.approx_location ?? null,

    electrical: {
      voltage_v: round(voltage),
      current_a: round(b.current_a),
      power_w: voltage != null && b.current_a != null ? Math.round(voltage * b.current_a) : null,
      temp_battery_c: b.temp_battery_c ?? bms?.t1 ?? null,
      temp_bms_c: b.temp_bms_c ?? bms?.t2 ?? null,
      temp_ambient_c: b.temp_env_c ?? null,
      cell_count: b.cell_count ?? (cells.length || null),
      cell_voltages_mv: cells,
      cell_spread_mv: cellSpread,
      motion_state: b.motion_state ?? null,
      control_state: b.control_state ?? null,
      reported_at: b.bms_at ?? null,
    },

    lifecycle: {
      soh: b.soh,
      cycles,
      cycles_source: b.cycles != null ? 'bms' : (swapCycles != null ? 'swap_count' : null),
      rated_cycles: legacy.RATED_EOL_CYCLES,
      cycles_remaining: cycles != null ? Math.max(0, legacy.RATED_EOL_CYCLES - cycles) : null,
      capacity_ah: b.capacity_ah ?? (bms?.cap > 0 ? bms.cap : null),
      manufactured: b.manufactured ?? null,
      bms_version: b.bms_version ?? null,
      fault: { active: !!b.fault, code: b.fault_code ?? null },
      alarm: { active: !!b.alarm, code: b.alarm_code ?? null },
      diagnosis,
    },

    distance: {
      odometer_km: round(odometer, 1),
      last_24h_km: distanceSince(points, now - DAY_MS, odometer),
      last_7d_km: distanceSince(points, now - 7 * DAY_MS, odometer),
      last_30d_km: distanceSince(points, now - 30 * DAY_MS, odometer),
    },

    // Hourly points (the aggregator keeps 30 days).
    health_history: {
      period,
      points: points.filter((p) => Date.parse(p.at) >= since),
    },

    swaps: { total: swaps.total, recent: swaps.swaps },
    geofences: geofences.filter((g) => g.geofence_id).map((g) => ({
      geofence_id: String(g.geofence_id._id),
      name: g.geofence_id.name,
      type: g.geofence_id.type,
      last_status: g.last_status,
      last_checked_at: g.last_checked_at,
    })),
  });
};

// GET /batteries/:batteryId/history?from=&to=  (dates or ISO timestamps; default last 7 days)
const getBatteryHistory = async (req, res) => {
  const { from, to } = req.query;
  const data = await callAggregator(`batteries/${encodeURIComponent(req.params.batteryId)}/history`, { from, to });
  return success(res, data);
};

// GET /batteries/:batteryId/geofences — zones with live inside/outside status.
const getBatteryGeofences = (req, res) => {
  req.params.assetId = req.params.batteryId;
  return getAssetGeofences(req, res);
};

// POST /batteries/:batteryId/geofences { geofence_id }
const addBatteryGeofence = async (req, res) => {
  const { batteryId } = req.params;
  const zone = await Geofence.findById(req.body.geofence_id).lean();
  if (!zone) throw new NotFoundError('Geofence not found');
  // 404s through when the aggregator has never seen this battery.
  await callAggregator(`batteries/${encodeURIComponent(batteryId)}`);
  await GeofenceAsset.updateOne(
    { geofence_id: zone._id, asset_id: batteryId },
    { $setOnInsert: { geofence_id: zone._id, asset_id: batteryId } },
    { upsert: true },
  );
  return success(res, { battery_id: batteryId, geofence_id: String(zone._id), name: zone.name }, 'Geofence assigned');
};

// DELETE /batteries/:batteryId/geofences/:geofenceId
const removeBatteryGeofence = async (req, res) => {
  const { deletedCount } = await GeofenceAsset.deleteOne({
    geofence_id: req.params.geofenceId,
    asset_id: req.params.batteryId,
  });
  if (!deletedCount) throw new NotFoundError('Battery is not in this geofence');
  return noContent(res);
};

module.exports = {
  getBatterySummary,
  listBatteries,
  getBatteryDetail,
  getBatteryHistory,
  getBatteryGeofences,
  addBatteryGeofence,
  removeBatteryGeofence,
};
