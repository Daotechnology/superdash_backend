'use strict';

const { callAggregator, callAggregatorRaw } = require('../utils/aggregatorClient');
const { Station, ChargeBox } = require('../models/station');
const { FleetAsset } = require('../models/fleet');
const { ChargeStart } = require('../models/chargeStart');
const { attachStartDetails, LINK_WINDOW_MS } = require('./chargeStartLink');
const { fetchAllTrackers } = require('./trackerFeed');
const logger = require('../utils/logger');

// EV Charge Report for one fleet — every charge its vehicles took.
//
// A charger only knows the card or tag that started a session, never which
// vehicle was on the cable, so a session belongs to a fleet only through the
// details recorded when it was started from SuperDash (models/chargeStart.js):
// the fleet as it was at that moment, the tracker, and the battery level.
// Sessions started at the charger with an RFID card are not in this report —
// there is nothing tying them to a vehicle.
//
// A start the charger accepted but never began charging (no vehicle plugged
// in in time, wrong gun) is reported as a failed row too: to whoever pressed
// start, that is a failed charge, and leaving it out hides exactly the case
// that needs explaining.

const PERIOD_MS = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5, '90d': 90 * 864e5 };
const PERIODS = Object.keys(PERIOD_MS);
const STATUSES = ['completed', 'active', 'failed', 'incomplete', 'abnormal'];
const FAILED_OR_INCOMPLETE = new Set(['failed', 'incomplete', 'abnormal']);

// Aggregator pages are capped at 100 rows.
const PAGE = 100;
const MAX_PAGES = 20;

const gunLabel = (connectorId) => (connectorId >= 1 && connectorId <= 26
  ? String.fromCharCode(64 + connectorId)
  : null);

const fetchSessions = async (chargeBoxIds, period) => {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await callAggregatorRaw('charge-sessions', {
      chargebox_ids: chargeBoxIds.join(','), period, limit: PAGE, page,
    });
    const rows = res.data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
};

// The session list's view of an unstopped session is bounded by the next
// event on the whole charge box, which is wrong on a two-gun charger (see the
// aggregator's live_sessions.go). For anything still open, the per-transaction
// live view is the truth.
const fetchLive = async (chargeBoxIds) => {
  try {
    const d = await callAggregator('charge-sessions/live', { chargebox_ids: chargeBoxIds.join(',') });
    return d.sessions ?? [];
  } catch (err) {
    logger.warn({ err }, 'fleet charge report: live sessions unavailable');
    return [];
  }
};

const vehicleNames = async (assetIds) => {
  if (!assetIds.length) return new Map();
  const [metas, trackers] = await Promise.all([
    FleetAsset.find({ asset_id: { $in: assetIds } }).select('asset_id asset_name driver_name').lean(),
    fetchAllTrackers().catch(() => []),
  ]);
  const trackerName = new Map(trackers.map((t) => [t.asset_id, t.asset_name]));
  const metaById = new Map(metas.map((m) => [m.asset_id, m]));
  return new Map(assetIds.map((id) => {
    const meta = metaById.get(id);
    return [id, {
      // Custom name first, as everywhere else in the Fleet Asset module.
      name: meta?.asset_name || trackerName.get(id) || id,
      driver_name: meta?.driver_name ?? null,
    }];
  }));
};

// Every row of the report for one fleet over a period, newest first, before
// the vehicle/driver/station/status filters.
const buildRows = async (fleetId, period) => {
  const now = Date.now();
  const since = new Date(now - PERIOD_MS[period]);

  const starts = await ChargeStart.find({ fleet_id: fleetId, requested_at: { $gte: since } })
    .sort({ requested_at: -1 }).lean();
  if (!starts.length) return [];

  const chargeBoxIds = [...new Set(starts.map((s) => s.chargebox_id))];
  const [boxes, sessions, live] = await Promise.all([
    ChargeBox.find({ chargebox_id: { $in: chargeBoxIds } }).select('chargebox_id name station_id').lean(),
    fetchSessions(chargeBoxIds, period),
    fetchLive(chargeBoxIds),
  ]);
  const stations = await Station.find({ _id: { $in: boxes.map((b) => b.station_id) } }).select('name').lean();
  const boxById = new Map(boxes.map((b) => [b.chargebox_id, b]));
  const stationById = new Map(stations.map((s) => [String(s._id), s]));

  const liveByKey = new Map(live.map((l) => [`${l.chargebox_id}|${l.transaction_id}|${new Date(l.started_at).getTime()}`, l]));
  const linked = await attachStartDetails(sessions);
  const sessionByStart = new Map();
  for (const s of linked) {
    const startId = s.start_details?.start_request_id;
    if (startId) sessionByStart.set(startId, s);
  }

  const names = await vehicleNames([...new Set(starts.map((s) => s.asset_id).filter(Boolean))]);

  return starts.flatMap((start) => {
    const box = boxById.get(start.chargebox_id);
    const station = box ? stationById.get(String(box.station_id)) : null;
    const vehicle = start.asset_id ? names.get(start.asset_id) : null;
    const base = {
      start_request_id: String(start._id),
      vehicle: start.asset_id ? { asset_id: start.asset_id, name: vehicle?.name ?? start.asset_id } : null,
      driver_name: vehicle?.driver_name ?? null,
      station: station ? { id: String(station._id), name: station.name } : null,
      chargebox: { id: start.chargebox_id, name: box?.name ?? start.chargebox_id },
      connector_id: start.connector_id,
      gun: gunLabel(start.connector_id),
      charger_type: start.charger_type,
    };

    const s = sessionByStart.get(String(start._id));
    if (!s) {
      // No session yet. Inside the link window the charger may still open
      // one; after it, the start went nowhere.
      const age = now - new Date(start.requested_at).getTime();
      if (start.command_status === 'Accepted' && age <= LINK_WINDOW_MS) return [];
      return [{
        ...base,
        session_id: null,
        status: 'failed',
        ongoing: false,
        started_at: start.requested_at,
        stopped_at: null,
        start_soc: start.battery_level ?? null,
        end_soc: null,
        soc_source: start.battery_level != null ? 'manual' : null,
        energy_wh: 0,
        energy_kwh: 0,
        duration_seconds: 0,
        fail_reason: start.command_status === 'Accepted'
          ? 'Charger accepted the start but never began charging'
          : `Charger did not accept the start (${start.command_status ?? 'no response'})`,
      }];
    }

    const lv = liveByKey.get(`${s.chargebox_id}|${s.transaction_id}|${new Date(s.started_at).getTime()}`);
    const ongoing = !s.stopped_at && (lv?.status === 'charging' || (!lv && s.status === 'active'));
    const energyWh = ongoing && lv ? lv.energy_wh : (s.energy_wh ?? 0);
    const startedAt = new Date(s.started_at);
    const durationSeconds = ongoing
      ? Math.max(0, Math.floor((now - startedAt) / 1000))
      : (s.duration_seconds ?? 0);

    return [{
      ...base,
      session_id: s.id,
      status: ongoing ? 'active' : s.status,
      ongoing,
      started_at: s.started_at,
      stopped_at: s.stopped_at ?? null,
      start_soc: s.start_details?.battery_level ?? null,
      // Ongoing: the latest reading so far, which the UI shows as "34% → …"
      // until the charge ends.
      end_soc: ongoing ? (lv?.soc ?? null) : (s.end_soc ?? null),
      soc_source: s.start_details?.battery_level_source ?? null,
      energy_wh: energyWh,
      energy_kwh: +(energyWh / 1000).toFixed(1),
      duration_seconds: durationSeconds,
      fail_reason: s.fail_reason || null,
    }];
  }).sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
};

const applyFilters = (rows, { asset_id: assetId, driver, station_id: stationId, status }) => {
  const statuses = status
    ? new Set(String(status).split(',').flatMap((v) => (v === 'failed_or_incomplete' ? [...FAILED_OR_INCOMPLETE] : [v])))
    : null;
  const driverQ = driver ? String(driver).trim().toLowerCase() : null;
  return rows.filter((r) => (!assetId || r.vehicle?.asset_id === assetId)
    && (!driverQ || (r.driver_name ?? '').toLowerCase() === driverQ)
    && (!stationId || r.station?.id === stationId)
    && (!statuses || statuses.has(r.status)));
};

const summarise = (rows) => {
  const energyWh = rows.reduce((n, r) => n + (r.energy_wh ?? 0), 0);
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return {
    sessions: rows.length,
    energy_wh: energyWh,
    energy_kwh: +(energyWh / 1000).toFixed(1),
    avg_energy_kwh: rows.length ? +(energyWh / 1000 / rows.length).toFixed(1) : 0,
    failed_or_incomplete: rows.filter((r) => FAILED_OR_INCOMPLETE.has(r.status)).length,
    by_status: byStatus,
  };
};

// Dropdown values for the filter row, from the whole period — so picking one
// driver doesn't empty the vehicle list.
const filterOptions = async (fleetId, rows) => {
  const assets = await FleetAsset.find({ fleet_id: fleetId }).select('asset_id').lean();
  const names = await vehicleNames(assets.map((a) => a.asset_id));
  const vehicles = [...names].map(([assetId, v]) => ({ asset_id: assetId, name: v.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const drivers = [...new Set([...names.values()].map((v) => v.driver_name).filter(Boolean))].sort();
  const stations = [...new Map(rows.filter((r) => r.station).map((r) => [r.station.id, r.station])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    periods: PERIODS, vehicles, drivers, stations, statuses: STATUSES,
  };
};

const CSV_COLUMNS = [
  ['Started', (r) => r.started_at && new Date(r.started_at).toISOString()],
  ['Vehicle', (r) => r.vehicle?.name],
  ['Driver', (r) => r.driver_name],
  ['Station', (r) => r.station?.name],
  ['Charger', (r) => r.chargebox?.name],
  ['Gun', (r) => r.gun],
  ['Start SOC %', (r) => r.start_soc],
  ['End SOC %', (r) => r.end_soc],
  ['Energy kWh', (r) => r.energy_kwh],
  ['Duration (min)', (r) => Math.round((r.duration_seconds ?? 0) / 60)],
  ['Status', (r) => r.status],
  ['Fail reason', (r) => r.fail_reason],
];

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  // Leading =,+,-,@ would run as a formula when opened in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const toCsv = (rows) => [
  CSV_COLUMNS.map(([h]) => h).join(','),
  ...rows.map((r) => CSV_COLUMNS.map(([, f]) => csvCell(f(r))).join(',')),
].join('\n');

module.exports = {
  buildRows, applyFilters, summarise, filterOptions, toCsv, PERIODS, STATUSES,
};
