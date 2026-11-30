'use strict';

const axios = require('axios');
const mongoose = require('mongoose');
const { Station, Cabinet, ChargeBox } = require('../../models/station');
const { User } = require('../../models/user');
const { stationScopeFilter } = require('../../middlewares/stationScope');
const { stationIdsWithTypes } = require('../../models/chargerType');
const { recordAudit } = require('../../services/audit');
const { seesAllStations } = require('../../models/permissions');
const { NotFoundError, BadRequestError, ConflictError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { geocode } = require('../../utils/geocoder');
const config = require('../../config');
const logger = require('../../utils/logger');
const { ensureMaintenanceTask } = require('../../services/maintenanceLink');
const { getChargeBoxAvailability } = require('../../services/chargeBoxAvailability');
const { cachedAggregatorGet } = require('../../utils/aggregatorCache');
const { listSwapCabinets } = require('../../utils/aggregatorRegistry');
const { liveSessionsForStation } = require('../../services/liveSessions');

// ── Station ID generator ─────────────────────────────────────────────────────
// Produces human-readable IDs like IKEJ-SW-001, LAGI-CH-003

const buildPrefix = (name) => {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, '')
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 1) return words[0].slice(0, 4);
  // two or more words: take first 2 chars of each, up to 6 chars total
  return words.map((w) => w.slice(0, 2)).join('').slice(0, 6);
};

const generateStationId = async (name, type) => {
  const prefix = buildPrefix(name);
  const typeSuffix = type === 'swap' ? 'SW' : 'CH';
  const base = `${prefix}-${typeSuffix}`;

  // count existing stations with this same prefix-type to get next sequence
  const count = await Station.countDocuments({
    station_id: { $regex: `^${base}-` },
  });

  const seq = String(count + 1).padStart(3, '0');
  return `${base}-${seq}`;
};

// ── Shared aggregator helpers ─────────────────────────────────────────────────

// Build ISO since/until params for current + previous period windows.
const buildPeriodParams = (period = '7d') => {
  // Rounded to 30s so repeat loads ask the aggregator the identical question
  // and hit utils/aggregatorCache — a window ending "now" to the millisecond
  // would never match twice.
  const now = new Date(Math.floor(Date.now() / 30000) * 30000);

  if (period === '24h') {
    const since = new Date(now - 864e5);
    const prevSince = new Date(now - 2 * 864e5);
    return {
      current: { since: since.toISOString(), until: now.toISOString() },
      prev: { since: prevSince.toISOString(), until: since.toISOString() },
      days: 1,
    };
  }

  const days = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 }[period] ?? 7;
  const since = new Date(now - days * 864e5);
  const prevSince = new Date(now - 2 * days * 864e5);
  return {
    current: { since: since.toISOString(), until: now.toISOString() },
    prev: { since: prevSince.toISOString(), until: since.toISOString() },
    days,
  };
};

// online = all cabinets active; degraded = some offline; offline = all offline.
// Device statuses that mean connected right now.
const CONNECTED = ['online', 'in_use', 'faulted'];

// A station from its devices' live statuses (cabinets: online | in_use |
// offline; charge boxes also faulted). Online = every device connected and
// none faulted; degraded = some connected, or a connected one faulted;
// offline = none connected, or no devices at all.
const deriveStationStatus = (devStats) => {
  const connected = devStats.filter((d) => CONNECTED.includes(d.status));
  if (!connected.length) return 'offline';
  if (connected.length < devStats.length || connected.some((d) => d.status === 'faulted')) return 'degraded';
  return 'online';
};

// A device the aggregator returned nothing for: never reported.
const NO_DATA = {
  status: 'offline', uptime_pct: 0, open_alarms: 0, session_count: 0, failed_count: 0, energy_wh: 0,
};

// How far back the aggregator can measure uptime (its periodic reports expire
// after 7 days).
const UPTIME_RETENTION_MS = 7 * 864e5;

// Fetch cabinet stats for a set of IDs from the aggregator (single call).
const fetchCabinetStats = async (cabIDs, since, until) => {
  if (!cabIDs.length) return {};
  const data = await cachedAggregatorGet(
    'cabinet-stats',
    { cabinet_ids: cabIDs.join(','), since, until },
    { timeout: 20000 },
  );
  return Object.fromEntries((data?.data?.cabinets ?? []).map((s) => [s.cabinet_id, s]));
};

// Same, for charge boxes: chargebox_id → stats.
const fetchChargeBoxStats = async (boxIDs, since, until) => {
  if (!boxIDs.length) return {};
  const data = await cachedAggregatorGet(
    'chargebox-stats',
    { chargebox_ids: boxIDs.join(','), since, until },
    { timeout: 20000 },
  );
  return Object.fromEntries((data?.data?.chargeboxes ?? []).map((s) => [s.chargebox_id, s]));
};

// ── Stations ─────────────────────────────────────────────────────────────────

// UI label → MongoDB status field
const STATUS_MAP = { active: 'active', degraded: 'maintenance', offline: 'inactive' };

const mean = (xs) => (xs.length ? +(xs.reduce((a, x) => a + x, 0) / xs.length).toFixed(1) : null);

// Live figures for a set of stations over a period, from the aggregator:
// every swap cabinet's and charge box's status, uptime, open alarms and
// sessions. Shared by the list and the summary so they always agree.
//
// A stats call that fails leaves its devices unknown — station figures come
// back null and live_status 'unknown' — rather than inventing "offline, 0%".
const liveFigures = async (stations, period) => {
  const ids = stations.map((s) => s._id);
  const [allCabinets, allChargeBoxes] = await Promise.all([
    Cabinet.find({ station_id: { $in: ids } }).lean(),
    ChargeBox.find({ station_id: { $in: ids } }).select('station_id chargebox_id').lean(),
  ]);
  const group = (docs) => docs.reduce((acc, d) => {
    (acc[d.station_id.toString()] ??= []).push(d);
    return acc;
  }, {});
  const cabsByStation = group(allCabinets);
  const boxesByStation = group(allChargeBoxes);

  const { current, prev, days } = buildPeriodParams(period);
  // Uptime is built from periodic reports the aggregator keeps for 7 days,
  // so a previous window older than that has nothing to compare against.
  const prevMeasurable = Date.parse(prev.since) >= Date.now() - UPTIME_RETENTION_MS;
  const safe = (p) => p.catch((err) => {
    logger.warn({ err: err.message }, 'stations: live stats unavailable');
    return null;
  });
  // A cabinet can be listed under two stations; ask about each once.
  const cabIDs = [...new Set(allCabinets.map((c) => c.cabinet_id))];
  const boxIDs = [...new Set(allChargeBoxes.map((c) => c.chargebox_id))];
  const [cabNow, cabPrev, boxNow, boxPrev] = await Promise.all([
    cabIDs.length ? safe(fetchCabinetStats(cabIDs, current.since, current.until)) : {},
    cabIDs.length && prevMeasurable ? safe(fetchCabinetStats(cabIDs, prev.since, prev.until)) : null,
    boxIDs.length ? safe(fetchChargeBoxStats(boxIDs, current.since, current.until)) : {},
    boxIDs.length && prevMeasurable ? safe(fetchChargeBoxStats(boxIDs, prev.since, prev.until)) : null,
  ]);

  // Device rows: stats for now and the previous period, null when unknown.
  const cabinetRow = (id) => ({
    kind: 'cabinet',
    id,
    now: cabNow ? (cabNow[id] ?? NO_DATA) : null,
    prev: cabPrev ? (cabPrev[id] ?? NO_DATA) : null,
  });
  const boxRow = (id) => ({
    kind: 'chargebox',
    id,
    now: boxNow ? (boxNow[id] ?? NO_DATA) : null,
    prev: boxPrev ? (boxPrev[id] ?? NO_DATA) : null,
  });
  const devicesOf = (sid) => [
    ...(cabsByStation[sid] ?? []).map((c) => cabinetRow(c.cabinet_id)),
    ...(boxesByStation[sid] ?? []).map((b) => boxRow(b.chargebox_id)),
  ];

  const rows = stations.map((s) => {
    const sid = s._id.toString();
    const devices = devicesOf(sid);
    const known = devices.every((d) => d.now);
    const now = devices.map((d) => d.now);
    const cabs = devices.filter((d) => d.kind === 'cabinet');
    const boxes = devices.filter((d) => d.kind === 'chargebox');
    const sum = (xs, f) => xs.reduce((acc, x) => acc + f(x), 0);

    const uptimePct = known ? mean(now.map((st) => st.uptime_pct ?? 0)) : null;
    const prevUptime = known && devices.every((d) => d.prev)
      ? mean(devices.map((d) => d.prev.uptime_pct ?? 0)) : null;
    const swaps = known ? sum(cabs, (d) => (d.now.session_count ?? 0) + (d.now.failed_count ?? 0)) : null;
    const chargeSessions = known ? sum(boxes, (d) => d.now.session_count ?? 0) : null;

    return {
      ...s,
      // Stations saved before the flag existed have no field: off.
      priority_charging: s.priority_charging === true,
      cabinet_count: cabs.length,
      chargebox_count: boxes.length,
      // online | degraded | offline from its devices right now; unknown when
      // their stats could not be read. `status` is the admin setting.
      live_status: known ? deriveStationStatus(now) : 'unknown',
      devices_online: known ? now.filter((st) => CONNECTED.includes(st.status)).length : null,
      // Share of time its devices were connected, averaged, measured since
      // uptime_since: the period, clipped to the 7 days measurable.
      uptime_pct: uptimePct,
      uptime_since: now.filter(Boolean).map((st) => st.uptime_since).filter(Boolean).sort()[0] ?? null,
      uptime_delta: uptimePct !== null && prevUptime !== null ? +(uptimePct - prevUptime).toFixed(1) : null,
      // Alarms still open (active or acknowledged) on its devices.
      open_alarms: known ? sum(now, (st) => st.open_alarms ?? 0) : null,
      // In the period: swaps (completed + failed) at its cabinets, charging
      // sessions and energy at its charge boxes; total_sessions is both.
      total_swaps: swaps,
      total_charge_sessions: chargeSessions,
      total_sessions: known ? swaps + chargeSessions : null,
      energy_kwh: known ? +(sum(boxes, (d) => d.now.energy_wh ?? 0) / 1000).toFixed(2) : null,
    };
  });

  return {
    rows,
    days,
    cabinets: cabIDs.map(cabinetRow),
    chargeBoxes: boxIDs.map(boxRow),
  };
};

const listStations = async (req, res) => {
  const {
    type, status: statusFilter, period = '7d', charger_type: chargerType,
    priority_charging: priorityCharging,
  } = req.query;
  const filter = stationScopeFilter(req);
  if (type) filter.type = type;
  // ?priority_charging=true|false. A station saved before the flag existed
  // has no field and counts as off, hence $ne for false.
  if (priorityCharging === 'true') filter.priority_charging = true;
  if (priorityCharging === 'false') filter.priority_charging = { $ne: true };
  // ?charger_type=CCS2,Type 2 (ids or names) — stations offering any of them.
  // $and so it narrows the caller's station scope rather than replacing it.
  if (chargerType) filter.$and = [{ _id: { $in: await stationIdsWithTypes(chargerType) } }];
  if (statusFilter && statusFilter !== 'all' && STATUS_MAP[statusFilter]) {
    filter.status = STATUS_MAP[statusFilter];
  }

  const stations = await Station.find(filter).sort({ createdAt: -1 }).lean();
  const { rows } = await liveFigures(stations, period);
  return success(res, rows);
};

const stationsSummary = async (req, res) => {
  const { period = '7d' } = req.query;
  const { current } = buildPeriodParams(period);

  // Scoped callers get totals over their own stations only — the tiles must
  // not reveal the size of the network they can't see.
  const scope = stationScopeFilter(req);
  const [stations, maintenanceCount, inactiveCount, newStations] = await Promise.all([
    Station.find(scope).lean(),
    Station.countDocuments({ ...scope, status: 'maintenance' }),
    Station.countDocuments({ ...scope, status: 'inactive' }),
    Station.countDocuments({ ...scope, createdAt: { $gte: new Date(current.since), $lte: new Date(current.until) } }),
  ]);
  const { rows, days, cabinets, chargeBoxes } = await liveFigures(stations, period);

  const devices = [...cabinets, ...chargeBoxes];
  const known = devices.every((d) => d.now);
  const online = (ds) => (known ? ds.filter((d) => CONNECTED.includes(d.now.status)).length : null);
  const sum = (ds, f) => (known ? ds.reduce((acc, d) => acc + f(d.now), 0) : null);

  const swapOk = sum(cabinets, (st) => st.session_count ?? 0);
  const swapFailed = sum(cabinets, (st) => st.failed_count ?? 0);
  const totalSwaps = known ? swapOk + swapFailed : null;
  const avgUptime = known ? mean(devices.map((d) => d.now.uptime_pct ?? 0)) : null;
  const prevAvgUptime = known && devices.length && devices.every((d) => d.prev)
    ? mean(devices.map((d) => d.prev.uptime_pct ?? 0)) : null;

  return success(res, {
    total_stations: stations.length,
    total_delta: newStations,
    total_cabinets: cabinets.length,
    cabinets_online: online(cabinets),
    total_chargeboxes: chargeBoxes.length,
    chargeboxes_online: online(chargeBoxes),
    // Alarms still open on every device.
    total_active_faults: sum(devices, (st) => st.open_alarms ?? 0),
    swap_success_rate: totalSwaps ? +((swapOk / totalSwaps) * 100).toFixed(1) : null,
    total_swaps: totalSwaps,
    total_charge_sessions: sum(chargeBoxes, (st) => st.session_count ?? 0),
    energy_kwh: known ? +(sum(chargeBoxes, (st) => st.energy_wh ?? 0) / 1000).toFixed(2) : null,
    // Share of time connected, averaged over every device (see liveFigures).
    avg_uptime_pct: avgUptime,
    uptime_delta: avgUptime !== null && prevAvgUptime !== null ? +(avgUptime - prevAvgUptime).toFixed(1) : null,
    // Live: stations by what their devices are doing now.
    online_count: rows.filter((r) => r.live_status === 'online').length,
    degraded_count: rows.filter((r) => r.live_status === 'degraded').length,
    offline_count: rows.filter((r) => r.live_status === 'offline').length,
    unknown_count: rows.filter((r) => r.live_status === 'unknown').length,
    // Admin settings (the Status field when editing a station).
    maintenance_count: maintenanceCount,
    inactive_count: inactiveCount,
    period_days: days,
  });
};

const getStation = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const [cabinets, chargeBoxes] = await Promise.all([
    Cabinet.find({ station_id: station._id }).sort({ createdAt: -1 }).lean(),
    ChargeBox.find({ station_id: station._id }).sort({ createdAt: -1 }).lean(),
  ]);

  return success(res, {
    ...station, priority_charging: station.priority_charging === true, cabinets, charge_boxes: chargeBoxes,
  });
};

// Fills in a location's coordinates from its address.
//
// Geocoding is the ONLY way a station can get coordinates: schema.js doesn't
// accept latitude/longitude and validate() strips unknown keys, so a client
// cannot supply them directly. An address that never resolves leaves the
// station off the map permanently — it's counted in /dashboard/overview but
// absent from /dashboard/assets, which reports it under `without_position`.
//
// `existing` is merged in first so a PATCH carrying only part of a location
// (just the state, say) doesn't wipe the address or coordinates it omitted,
// and so a station whose address was stored before it could be geocoded gets
// resolved on the next edit rather than staying pinless forever.
//
// Failure stays non-fatal: the station still saves, just without a position.
const withCoordinates = async (incoming, existing = {}) => {
  const merged = { ...existing, ...(incoming ?? {}) };
  if (!merged.address) return merged;

  const hasCoords = typeof merged.latitude === 'number' && typeof merged.longitude === 'number';
  if (hasCoords && merged.address === existing.address) return merged;

  const coords = await geocode(merged.address);
  return coords ? { ...merged, ...coords } : merged;
};

const createStation = async (req, res) => {
  const body = { ...req.body };

  body.station_id = await generateStationId(body.name, body.type);
  body.location = await withCoordinates(body.location);

  const station = await Station.create(body);

  // A scoped user would otherwise create a station and immediately lose
  // sight of it, so the creator is assigned to what they create.
  if (req.stationScope !== null) {
    await User.updateOne({ _id: req.user.id }, { $addToSet: { station_ids: station._id } });
  }

  return created(res, station, 'Station created');
};

const updateStation = async (req, res) => {
  const body = { ...req.body };

  const before = await Station.findById(req.params.id).lean();
  if (!before) throw new NotFoundError('Station not found');

  // Runs on every edit, not just ones that carry an address — that's what
  // lets an already-stored address finally resolve to coordinates.
  body.location = await withCoordinates(body.location, before.location);

  const station = await Station.findByIdAndUpdate(req.params.id, body, { new: true });

  // Newly flagged for maintenance — auto-create a task so it's tracked
  // (see services/maintenanceLink; the task's completion reverts this).
  if (body.status === 'maintenance' && before.status !== 'maintenance') {
    await ensureMaintenanceTask({ assetLabel: station.name, stationId: station._id });
  }

  return success(res, station, 'Station updated');
};

const deleteStation = async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new NotFoundError('Station not found');

  await Promise.all([
    Cabinet.deleteMany({ station_id: station._id }),
    ChargeBox.deleteMany({ station_id: station._id }),
    User.updateMany({ station_ids: station._id }, { $pull: { station_ids: station._id } }),
    station.deleteOne(),
  ]);

  return noContent(res);
};

// ── Cabinets ────────────────────────────────────────────────────────────────

const listCabinets = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');
  if (station.type !== 'swap') throw new BadRequestError('Cabinets only belong to swap stations');

  const cabinets = await Cabinet.find({ station_id: station._id }).sort({ createdAt: -1 }).lean();

  // Enrich with live aggregator stats when there are registered cabinets
  let statsMap = {};
  if (cabinets.length > 0) {
    const cabinetIds = cabinets.map((c) => c.cabinet_id);
    const { period = '30d' } = req.query;
    try {
      const result = await cachedAggregatorGet(
        'cabinet-stats',
        { cabinet_ids: cabinetIds.join(','), period },
        { timeout: 8000 },
      );
      for (const stat of result.data?.cabinets ?? []) {
        statsMap[stat.cabinet_id] = stat;
      }
    } catch (_) {
      // aggregator unavailable — return raw cabinet list without stats
    }
  }

  const data = cabinets.map((c) => {
    const stat = statsMap[c.cabinet_id] || {};
    return {
      ...c,
      session_count: stat.session_count ?? 0,
      failed_count: stat.failed_count ?? 0,
      fault_count: stat.fault_count ?? 0,
      uptime_pct: stat.uptime_pct ?? null,
      live_status: stat.status ?? 'unknown',
      last_seen: stat.last_seen ?? null,
    };
  });

  return success(res, data);
};

const addCabinet = async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new NotFoundError('Station not found');
  if (station.type !== 'swap') throw new BadRequestError('Cabinets can only be added to swap stations');

  const existing = await Cabinet.findOne({
    station_id: station._id,
    cabinet_id: req.body.cabinet_id.toUpperCase(),
  });
  if (existing) throw new ConflictError('Cabinet ID already exists in this station');

  const cabinet = await Cabinet.create({ ...req.body, station_id: station._id });
  return created(res, cabinet, 'Cabinet added');
};

// Resolve a cabinet by either its MongoDB _id or its cabinet_id string.
const resolveCabinet = (stationId, cid) => {
  const mongoose = require('mongoose');
  // Guard against malformed station IDs (e.g. stray Postman template braces)
  if (!mongoose.Types.ObjectId.isValid(stationId)) return Promise.resolve(null);
  const filter = { station_id: stationId };
  if (mongoose.Types.ObjectId.isValid(cid) && cid.length === 24) {
    filter._id = cid;
  } else {
    filter.cabinet_id = cid;
  }
  return Cabinet.findOne(filter).lean();
};

const getCabinet = async (req, res) => {
  const cabinet = await resolveCabinet(req.params.id, req.params.cid);
  if (!cabinet) throw new NotFoundError('Cabinet not found');

  const { period = '30d' } = req.query;

  try {
    const { data: detail } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinet-detail`, {
      params: { cabinet_id: cabinet.cabinet_id, period },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 10000,
    });
    const live = detail.data?.cabinet ?? {};
    return success(res, {
      ...cabinet,
      session_count: live.session_count ?? 0,
      failed_count: live.failed_count ?? 0,
      fault_count: live.fault_count ?? 0,
      uptime_pct: live.uptime_pct ?? null,
      live_status: live.status ?? 'unknown',
      last_seen: live.last_seen ?? null,
      summary: detail.data?.summary ?? {},
      daily: detail.data?.daily ?? {},
    });
  } catch (_) {
    // aggregator unavailable — return bare cabinet metadata
    return success(res, cabinet);
  }
};

const updateCabinet = async (req, res) => {
  const existing = await resolveCabinet(req.params.id, req.params.cid);
  if (!existing) throw new NotFoundError('Cabinet not found');
  const cabinet = await Cabinet.findByIdAndUpdate(existing._id, req.body, { new: true });

  if (req.body.status === 'maintenance' && existing.status !== 'maintenance') {
    await ensureMaintenanceTask({
      assetLabel: cabinet.name,
      stationId: cabinet.station_id,
      cabinetId: cabinet._id,
    });
  }

  return success(res, cabinet, 'Cabinet updated');
};

const deleteCabinet = async (req, res) => {
  const existing = await resolveCabinet(req.params.id, req.params.cid);
  if (!existing) throw new NotFoundError('Cabinet not found');
  await Cabinet.findByIdAndDelete(existing._id);
  return noContent(res);
};

// ── Charge boxes ──────────────────────────────────────────────────────────────

const CHARGEBOX_STATUSES = new Set(['faulted', 'in_use', 'online', 'offline']);

// GET /stations/:id/charge-boxes?period=30d&status=in_use
const listChargeBoxes = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');
  if (station.type !== 'charge') throw new BadRequestError('Charge boxes only belong to charge stations');

  const chargeBoxes = await ChargeBox.find({ station_id: station._id }).sort({ createdAt: -1 }).lean();

  let statsMap = {};
  const availabilityMap = await getChargeBoxAvailability(chargeBoxes.map((c) => c.chargebox_id));
  if (chargeBoxes.length > 0) {
    const chargeBoxIds = chargeBoxes.map((c) => c.chargebox_id);
    const { period = '30d' } = req.query;
    try {
      const result = await cachedAggregatorGet(
        'chargebox-stats',
        { chargebox_ids: chargeBoxIds.join(','), period },
        { timeout: 8000 },
      );
      for (const stat of result.data?.chargeboxes ?? []) {
        statsMap[stat.chargebox_id] = stat;
      }
    } catch (_) {
      // aggregator unavailable — return raw charge box list without stats
    }
  }

  let data = chargeBoxes.map((c) => {
    const stat = statsMap[c.chargebox_id] || {};
    const sessionCount = stat.session_count ?? 0;
    const failedCount = stat.failed_count ?? 0;
    const live = availabilityMap.get(c.chargebox_id);
    return {
      ...c,
      // available (at least one nozzle free) | in_use (all taken) |
      // out_of_service | offline | unknown — see services/chargeBoxAvailability.
      availability: live.availability,
      connectors_total: live.connectors_total,
      connectors_available: live.connectors_available,
      sessions: sessionCount,
      failed_count: failedCount,
      kwh: stat.energy_wh != null ? +(stat.energy_wh / 1000).toFixed(1) : 0,
      uptime_pct: stat.uptime_pct ?? null,
      fault_rate_pct: sessionCount > 0 ? +((failedCount / sessionCount) * 100).toFixed(1) : null,
      live_status: stat.status ?? 'unknown',
      last_seen: stat.last_seen ?? null,
    };
  });

  const { status } = req.query;
  if (status && CHARGEBOX_STATUSES.has(status)) {
    data = data.filter((c) => c.live_status === status);
  }

  return success(res, data);
};

const addChargeBox = async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new NotFoundError('Station not found');
  if (station.type !== 'charge') throw new BadRequestError('Charge boxes can only be added to charge stations');

  const existing = await ChargeBox.findOne({
    station_id: station._id,
    chargebox_id: req.body.chargebox_id,
  });
  if (existing) throw new ConflictError('Charge box ID already exists in this station');

  const chargeBox = await ChargeBox.create({ ...req.body, station_id: station._id });
  return created(res, chargeBox, 'Charge box added');
};

const updateChargeBox = async (req, res) => {
  const before = await ChargeBox.findOne({ _id: req.params.cbid, station_id: req.params.id });
  if (!before) throw new NotFoundError('Charge box not found');

  const chargeBox = await ChargeBox.findOneAndUpdate(
    { _id: req.params.cbid, station_id: req.params.id },
    req.body,
    { new: true },
  );

  if (req.body.status === 'maintenance' && before.status !== 'maintenance') {
    await ensureMaintenanceTask({
      assetLabel: chargeBox.name,
      stationId: chargeBox.station_id,
      chargeBoxId: chargeBox._id,
    });
  }

  return success(res, chargeBox, 'Charge box updated');
};

const deleteChargeBox = async (req, res) => {
  const chargeBox = await ChargeBox.findOneAndDelete({
    _id: req.params.cbid,
    station_id: req.params.id,
  });
  if (!chargeBox) throw new NotFoundError('Charge box not found');
  return noContent(res);
};

// ── Station analytics + session detail (via aggregator) ──────────────────────

const getStationAnalytics = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const { period = '7d' } = req.query;
  const stationMeta = {
    id: station._id,
    name: station.name,
    station_id: station.station_id,
    type: station.type,
    status: station.status,
    location: station.location,
    // Switched on for Priority Charge bookings (PATCH /:id/priority-charging).
    // Stations saved before the flag existed have no field: off.
    priority_charging: station.priority_charging === true,
  };

  if (station.type === 'charge') {
    const chargeBoxIds = await ChargeBox.find({ station_id: station._id }).distinct('chargebox_id');

    if (!chargeBoxIds.length) {
      return success(res, {
        station: stationMeta,
        chargebox_count: 0,
        summary: {},
        daily: { sessions: [], faults: [], success_rate: [], utilization: [] },
      });
    }

    // 25s, not 10: the aggregator query regularly needs longer, and timing
    // out cancels it upstream, so a 10s limit failed it every time. Cached,
    // so only the first viewer in 30s pays for it.
    const analytics = await cachedAggregatorGet(
      'chargebox-station-analytics',
      { chargebox_ids: chargeBoxIds.join(','), period },
      { timeout: 25000 },
    );

    return success(res, {
      station: stationMeta,
      chargebox_count: chargeBoxIds.length,
      summary: analytics.data?.summary ?? {},
      daily: analytics.data?.daily ?? {},
    });
  }

  const cabinetIds = await Cabinet.find({ station_id: station._id }).distinct('cabinet_id');

  if (!cabinetIds.length) {
    return success(res, {
      station: stationMeta,
      cabinet_count: 0,
      summary: {},
      daily: { swaps: [], faults: [], success_rate: [], uptime: [] },
    });
  }

  const analytics = await cachedAggregatorGet(
    'station-analytics',
    { cabinet_ids: cabinetIds.join(','), period },
    { timeout: 25000 },
  );

  return success(res, {
    station: stationMeta,
    cabinet_count: cabinetIds.length,
    summary: analytics.data?.summary ?? {},
    daily: analytics.data?.daily ?? {},
  });
};

const listStationFaults = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const cabinets = await Cabinet.find({ station_id: station._id }).lean();
  const cabinetIds = cabinets.map((c) => c.cabinet_id);

  if (cabinetIds.length === 0) {
    return success(res, { items: [], total: 0, page: 1, limit: 50, pages: 0 });
  }

  const { page = 1, limit = 50, status = 'all' } = req.query;

  const { data: result } = await axios.get(`${config.aggregator.baseUrl}/api/v1/alarms`, {
    params: { cabinet_ids: cabinetIds.join(','), page, limit, status },
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 10000,
  });

  return success(res, result.data);
};

const listStationSessions = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const cabinets = await Cabinet.find({ station_id: station._id }).lean();
  const cabinetIds = cabinets.map((c) => c.cabinet_id);

  if (cabinetIds.length === 0) {
    return success(res, { items: [], total: 0, page: 1, limit: 20, pages: 0 });
  }

  const { page = 1, limit = 20, status } = req.query;
  const params = { cabinet_ids: cabinetIds.join(','), page, limit };
  if (status) params.status = status;

  const { data: result } = await axios.get(`${config.aggregator.baseUrl}/api/v1/swaps`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 10000,
  });

  return success(res, result.data);
};

const getSwapDetail = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const { data: event } = await axios.get(
    `${config.aggregator.baseUrl}/api/v1/swap/${req.params.sessionId}`,
    {
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 8000,
    },
  );

  return success(res, event.data);
};

// ── Station admins ───────────────────────────────────────────────────────────
// Assignment lives on the user (User.station_ids) and is enforced by
// middlewares/stationScope.js. It only restricts users without the '*'
// wildcard; a wildcard Admin can be assigned but still sees every station.

const shapeAdmin = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  role: user.role_id ? { id: user.role_id._id, name: user.role_id.name } : null,
  status: user.status,
  // Sees every station: full access, or "View all stations".
  unrestricted: seesAllStations(user.role_id?.permissions ?? []),
});

const findStationAdmins = (stationId) =>
  User.find({ station_ids: stationId })
    .select('name email role_id status')
    .populate('role_id', 'name permissions')
    .sort({ name: 1 })
    .lean();

// GET /stations/:id/admins
const listStationAdmins = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const admins = await findStationAdmins(station._id);
  return success(res, admins.map(shapeAdmin));
};

// POST /stations/:id/admins  { user_ids: [...] } — adds to the existing
// assignment; users already assigned are left as they are.
const assignStationAdmins = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');

  const { user_ids: userIds } = req.body;
  const users = await User.find({ _id: { $in: userIds } }).select('email').lean();
  if (users.length !== userIds.length) {
    const found = new Set(users.map((u) => String(u._id)));
    const missing = userIds.filter((id) => !found.has(id));
    throw new NotFoundError(`User not found: ${missing.join(', ')}`);
  }

  await User.updateMany({ _id: { $in: userIds } }, { $addToSet: { station_ids: station._id } });

  recordAudit({
    actor: req.user,
    action: 'station.admins_assigned',
    targetType: 'station',
    targetId: station._id,
    targetLabel: station.name,
    metadata: { users: users.map((u) => u.email) },
  });

  const admins = await findStationAdmins(station._id);
  return success(res, admins.map(shapeAdmin), 'Admins assigned');
};

// DELETE /stations/:id/admins/:userId
const unassignStationAdmin = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');
  if (!mongoose.Types.ObjectId.isValid(req.params.userId)) throw new NotFoundError('User not found');

  const user = await User.findOneAndUpdate(
    { _id: req.params.userId, station_ids: station._id },
    { $pull: { station_ids: station._id } },
  ).select('email').lean();
  if (!user) throw new NotFoundError('User is not assigned to this station');

  recordAudit({
    actor: req.user,
    action: 'station.admin_unassigned',
    targetType: 'station',
    targetId: station._id,
    targetLabel: station.name,
    metadata: { user: user.email },
  });

  return noContent(res);
};

// ── Live charging sessions ───────────────────────────────────────────────────

// GET /stations/:id/sessions/live
// What is charging at this station right now. For a screen that stays live,
// subscribe over /ws/sessions instead of polling — see services/liveSocket.js.
const listLiveSessions = async (req, res) => {
  const station = await Station.findById(req.params.id).lean();
  if (!station) throw new NotFoundError('Station not found');
  if (station.type !== 'charge') throw new BadRequestError('Live charging sessions only exist at charge stations');

  return success(res, await liveSessionsForStation(station));
};

// ── Priority charging ────────────────────────────────────────────────────────

// PATCH /stations/:id/priority-charging  { enabled: true | false }
// Switches the station in or out of Priority Charge. Only stations with it on
// are listed to Priority Charge customers, so turning it off stops new
// bookings there; bookings already made are the Priority Charge service's to
// honour or cancel.
const setPriorityCharging = async (req, res) => {
  const station = await Station.findById(req.params.id);
  if (!station) throw new NotFoundError('Station not found');
  const { enabled } = req.body;
  if (enabled && station.type !== 'charge') {
    throw new BadRequestError('Priority charging is only for charge stations');
  }

  const before = station.priority_charging === true;
  station.priority_charging = enabled;
  await station.save();

  if (before !== enabled) {
    recordAudit({
      actor: req.user,
      action: 'station.priority_charging_updated',
      targetType: 'station',
      targetId: station._id,
      targetLabel: station.name,
      metadata: { from: before, to: enabled },
    });
  }

  return success(res, station, `Priority charging ${enabled ? 'enabled' : 'disabled'}`);
};

// ── Aggregator proxy ─────────────────────────────────────────────────────────

// Maps superdash provider names to the OEM identifiers used by the aggregator.
const PROVIDER_TO_OEM = {
  kingbo: 'kingborh',
  jinpeng: 'jinpeng',
};

// Swap cabinets the aggregator knows, for picking one to add to a station.
// Always swap cabinets only: without a provider this used to pass paging
// straight through to the whole registry, whose first pages are GPS
// trackers. Same response shape as before ({ data, meta }).
const listAvailableCabinets = async (req, res) => {
  const { provider } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));

  let oem = null;
  if (provider) {
    oem = PROVIDER_TO_OEM[provider];
    if (!oem) throw new BadRequestError(`Unknown provider: ${provider}`);
  }

  const all = (await listSwapCabinets(oem, { timeout: 8000 }))
    .sort((a, b) => String(a.cabinet_id).localeCompare(String(b.cabinet_id)));
  return success(res, {
    data: all.slice((page - 1) * limit, page * limit),
    meta: { page, limit, total: all.length },
  });
};

module.exports = {
  listStations, stationsSummary, getStation, createStation, updateStation, deleteStation,
  listCabinets, getCabinet, addCabinet, updateCabinet, deleteCabinet,
  listChargeBoxes, addChargeBox, updateChargeBox, deleteChargeBox,
  listAvailableCabinets,
  getStationAnalytics, listStationFaults, listStationSessions, getSwapDetail,
  listStationAdmins, assignStationAdmins, unassignStationAdmin,
  listLiveSessions,
  setPriorityCharging,
};
