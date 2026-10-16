'use strict';

const axios = require('axios');
const config = require('../../config');
const { paginated, success } = require('../../utils/response');
const { NotFoundError, BadRequestError, ValidationError } = require('../../utils/errors');
const { callAggregatorPost } = require('../../utils/aggregatorClient');
const { Station, ChargeBox } = require('../../models/station');
const { getChargeBoxAvailability } = require('../../services/chargeBoxAvailability');
const { attachStartDetails } = require('../../services/chargeStartLink');
const { liveSession } = require('../../services/liveSessions');
const { ChargeStart } = require('../../models/chargeStart');
const { Fleet, FleetAsset } = require('../../models/fleet');
const { startCommandSchema } = require('./schema');
const logger = require('../../utils/logger');

// Bluesky charge boxes are never pre-registered — the aggregator learns
// about a charge box the moment it connects and sends its first event.
// This just asks the aggregator what it has actually seen.
const fetchAggregatorChargeBoxes = async ({ page = 1, limit = 200 } = {}) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinets`, {
    params: { oem: 'bluesky', page, limit },
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 10000,
  });
  return data;
};

// GET /charge-boxes?page=1&limit=200&attached=true
//
// Returns the union of two sources, because neither is a complete answer to
// "which charge boxes do we have".
//
//   registered  — rows in this service's ChargeBox collection: a charger
//                 someone has attached to a station.
//   seen        — what the aggregator reports, which it derives by grouping
//                 its events collection by cabinet_id.
//
// The aggregator list alone is not a register of chargers, and treating it as
// one is what made chargers disappear. Events carry a partial 7-day TTL on
// ocpp.heartbeat, ocpp.connected, ocpp.disconnected and cabinet.status, so a
// charger that connects and then sits idle without completing a session
// produces nothing but expiring events: a week later it has none left and
// drops out of the aggregator's list entirely. LAKJA02001 did exactly that —
// configured, appeared once, then vanished. Meanwhile LAKJA4001 and
// LAAAA01002 have not reported since July and still appear, because they once
// recorded sessions and those events never expire. Visibility tracked event
// retention rather than whether the charger exists.
//
// So a registered charge box is always listed, whether or not the aggregator
// currently holds any events for it, and each row says which sources it came
// from. attached=true narrows to registered rows only.
//
// Registered rows are listed per registration, not per charger id: the unique
// index is { station_id, chargebox_id }, so the same charger can be attached
// to two stations (LAEKY02001 is, today). Keying by id alone silently dropped
// one of them from this list.
const listChargeBoxes = async (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 200;
  const attachedOnly = req.query.attached === 'true';

  // The aggregator being down must not blank out chargers we know about.
  let seen = [];
  try {
    const aggResponse = await fetchAggregatorChargeBoxes({ page, limit });
    seen = Array.isArray(aggResponse?.data) ? aggResponse.data : [];
  } catch (_) {
    seen = [];
  }
  const seenById = new Map(seen.map((c) => [c.cabinet_id, c]));

  const registered = await ChargeBox.find({})
    .populate('station_id', 'station_id name type')
    .lean();

  const rows = registered.map((b) => {
    const live = seenById.get(b.chargebox_id);
    return {
      ...(live ?? {}),
      id: b._id,
      cabinet_id: b.chargebox_id,
      chargebox_id: b.chargebox_id,
      name: b.name,
      provider: b.provider,
      type: b.type,
      price: b.price,
      status: b.status,
      station: b.station_id
        ? { id: b.station_id._id, station_id: b.station_id.station_id, name: b.station_id.name }
        : null,
      registered: true,
      // false means the aggregator holds no events for it right now — either
      // it has never connected, or everything it sent has since expired.
      seen_by_aggregator: Boolean(live),
    };
  });

  if (!attachedOnly) {
    // Chargers the aggregator has seen that nobody has attached to a station.
    const registeredIds = new Set(registered.map((b) => b.chargebox_id));
    seen
      .filter((c) => !registeredIds.has(c.cabinet_id))
      .forEach((c) => rows.push({
        ...c,
        chargebox_id: c.cabinet_id,
        station: null,
        registered: false,
        seen_by_aggregator: true,
      }));
  }

  return paginated(res, rows, { page: 1, limit: rows.length || limit, total: rows.length });
};

// Build ISO since/until params for current + previous period windows.
const buildPeriodParams = (period = '30d') => {
  const now = new Date();
  if (period === 'today') {
    const since = new Date(now);
    since.setHours(0, 0, 0, 0);
    const prevSince = new Date(since - 864e5);
    return {
      current: { since: since.toISOString(), until: now.toISOString() },
      prev: { since: prevSince.toISOString(), until: since.toISOString() },
    };
  }
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] ?? 30;
  const since = new Date(now - days * 864e5);
  const prevSince = new Date(now - 2 * days * 864e5);
  return {
    current: { since: since.toISOString(), until: now.toISOString() },
    prev: { since: prevSince.toISOString(), until: since.toISOString() },
  };
};

const fetchChargeBoxStats = async (chargeboxIDs, since, until) => {
  if (!chargeboxIDs.length) return [];
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/chargebox-stats`, {
    params: { chargebox_ids: chargeboxIDs.join(','), since, until },
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 15000,
  });
  return data?.data?.chargeboxes ?? [];
};

const EMPTY_SUMMARY = {
  total_chargeboxes: 0,
  total_stations: 0,
  avg_utilization_pct: null,
  utilization_delta: null,
  total_sessions: 0,
  sessions_delta: 0,
  fault_rate_pct: null,
  fault_rate_delta: null,
  offline_boxes: 0,
  offline_delta: 0,
};

// GET /charge-boxes/summary?period=today|7d|30d|90d
// Only counts charge boxes that have actually been attached to a station —
// not every charge box the aggregator has ever seen connect.
const getChargeBoxSummary = async (req, res) => {
  const { period = '30d' } = req.query;
  const { current, prev } = buildPeriodParams(period);

  const chargeStations = await Station.find({ type: 'charge' }).select('_id').lean();
  const stationIds = chargeStations.map((s) => s._id);

  const chargeBoxes = await ChargeBox.find({ station_id: { $in: stationIds } }).lean();
  const chargeBoxIDs = chargeBoxes.map((b) => b.chargebox_id).filter(Boolean);
  const stationsWithBoxes = new Set(chargeBoxes.map((b) => b.station_id.toString())).size;

  if (!chargeBoxIDs.length) {
    return success(res, EMPTY_SUMMARY);
  }

  const [curStats, prevStats] = await Promise.all([
    fetchChargeBoxStats(chargeBoxIDs, current.since, current.until),
    fetchChargeBoxStats(chargeBoxIDs, prev.since, prev.until),
  ]);

  const summarize = (stats) => {
    const totalSessions = stats.reduce((a, s) => a + (s.session_count ?? 0), 0);
    const totalFailed = stats.reduce((a, s) => a + (s.failed_count ?? 0), 0);
    const avgUtilization = stats.length
      ? stats.reduce((a, s) => a + (s.utilization_pct ?? 0), 0) / stats.length
      : null;
    const faultRate = totalSessions > 0 ? (totalFailed / totalSessions) * 100 : null;
    const offline = stats.filter((s) => s.status === 'offline').length;
    return { totalSessions, avgUtilization, faultRate, offline };
  };

  const cur = summarize(curStats);
  const prv = summarize(prevStats);
  const delta = (a, b) => (a != null && b != null ? +(a - b).toFixed(1) : null);

  return success(res, {
    total_chargeboxes: chargeBoxIDs.length,
    total_stations: stationsWithBoxes,
    avg_utilization_pct: cur.avgUtilization != null ? +cur.avgUtilization.toFixed(1) : null,
    utilization_delta: delta(cur.avgUtilization, prv.avgUtilization),
    total_sessions: cur.totalSessions,
    sessions_delta: cur.totalSessions - prv.totalSessions,
    fault_rate_pct: cur.faultRate != null ? +cur.faultRate.toFixed(1) : null,
    fault_rate_delta: delta(cur.faultRate, prv.faultRate),
    offline_boxes: cur.offline,
    offline_delta: cur.offline - prv.offline,
  });
};

// Resolve a charge box by either its MongoDB _id or its chargebox_id string —
// no station required, since a physical charge box only ever belongs to one.
const resolveChargeBox = (cbid) => {
  const mongoose = require('mongoose');
  const filter = mongoose.Types.ObjectId.isValid(cbid) && cbid.length === 24
    ? { _id: cbid }
    : { chargebox_id: cbid };
  return ChargeBox.findOne(filter).lean();
};

// GET /charge-boxes/:cbid?period=30d
// Includes the live nozzles (`connectors`) and the box's `availability`
// rollup — see services/chargeBoxAvailability.js. `status` stays the
// administrative active/inactive/maintenance setting.
const getChargeBox = async (req, res) => {
  const found = await resolveChargeBox(req.params.cbid);
  if (!found) throw new NotFoundError('Charge box not found');

  const { period = '30d' } = req.query;
  const availability = (await getChargeBoxAvailability([found.chargebox_id])).get(found.chargebox_id);
  const chargeBox = { ...found, ...availability };

  try {
    const { data: detail } = await axios.get(`${config.aggregator.baseUrl}/api/v1/chargebox-detail`, {
      params: { chargebox_id: chargeBox.chargebox_id, period },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 10000,
    });
    const d = detail.data ?? {};
    return success(res, {
      ...chargeBox,
      live_status: d.chargebox?.status ?? 'unknown',
      uptime_pct: d.chargebox?.uptime_pct ?? null,
      sessions: d.chargebox?.session_count ?? 0,
      failed_count: d.chargebox?.failed_count ?? 0,
      fault_rate_pct: d.chargebox?.session_count > 0
        ? +((d.chargebox.failed_count / d.chargebox.session_count) * 100).toFixed(1)
        : null,
      live_power_kw: d.live_power_kw ?? 0,
      session_energy_kwh: d.session_energy_wh != null ? +(d.session_energy_wh / 1000).toFixed(1) : 0,
      daily: d.daily ?? { sessions: [], utilization: [] },
    });
  } catch (_) {
    // aggregator unavailable — return bare charge box metadata
    return success(res, chargeBox);
  }
};

const ALLOWED_COMMANDS = new Set(['start', 'stop', 'restart']);

// Dashboard-initiated starts have no real driver RFID/card behind them, so
// every RemoteStartTransaction from superdash is authorized under this fixed
// ops tag rather than a per-request value.
const OPS_ID_TAG = 'SUPERDASH-OPS';

// POST /charge-boxes/:cbid/commands/:cmd — cmd: start | stop | restart.
// Only OCPP charge points (infypower, bluesky) support these; Kingborh
// (battery swap) has its own separate command surface — see stations'
// cabinetCommand.
//   - start: body { connector_id } required. id_tag is always OPS_ID_TAG.
//   - stop: no body needed — the aggregator looks up the chargebox's
//     currently open transaction itself.
//   - restart: no body needed — always a Hard reset; the aggregator refuses
//     if a charging session is currently active (same safety posture as the
//     tracker immobilize command refusing while the asset is moving).
//
// start also takes optional fleet_id, asset_id (tracker) and battery_level,
// recorded as a ChargeStart and attached to the session it produces — see
// models/chargeStart.js and services/chargeStartLink.js.
const chargeBoxCommand = async (req, res) => {
  const chargeBox = await resolveChargeBox(req.params.cbid);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  const { cmd } = req.params;
  if (!ALLOWED_COMMANDS.has(cmd)) throw new BadRequestError(`Unknown command: ${cmd}`);

  if (!['infypower', 'bluesky'].includes(chargeBox.provider)) {
    throw new BadRequestError(`Commands not supported for provider: ${chargeBox.provider}`);
  }

  if (cmd !== 'start') {
    const data = await callAggregatorPost(`${chargeBox.provider}/commands/${cmd}`, { charge_point_id: chargeBox.chargebox_id });
    return success(res, data);
  }

  const { error, value: start } = startCommandSchema.validate(req.body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) {
    throw new ValidationError('Validation failed', error.details.map((d) => ({
      field: d.path.join('.'),
      message: d.message.replace(/['"]/g, ''),
    })));
  }

  // Resolved before the command goes out: a bad fleet or a tracker in some
  // other fleet must refuse the start, not be discovered after the charger
  // is already running.
  let fleetId = start.fleet_id ?? null;
  if (fleetId && !(await Fleet.exists({ _id: fleetId }))) throw new NotFoundError('Fleet not found');
  if (start.asset_id) {
    const asset = await FleetAsset.findOne({ asset_id: start.asset_id }).select('fleet_id').lean();
    const assetFleet = asset?.fleet_id ? String(asset.fleet_id) : null;
    if (fleetId && assetFleet && assetFleet !== fleetId) {
      throw new BadRequestError(`Tracker ${start.asset_id} belongs to fleet ${assetFleet}, not ${fleetId}`);
    }
    fleetId = fleetId ?? assetFleet;
  }

  const data = await callAggregatorPost(`${chargeBox.provider}/commands/start`, {
    charge_point_id: chargeBox.chargebox_id,
    connector_id: start.connector_id,
    id_tag: OPS_ID_TAG,
  });

  // The charger has already been told to start, so failing to save the
  // details must not turn a working start into an error. Logged instead.
  let startRequestId = null;
  try {
    const record = await ChargeStart.create({
      chargebox_id: chargeBox.chargebox_id,
      charge_box_ref: chargeBox._id,
      station_id: chargeBox.station_id ?? null,
      connector_id: start.connector_id,
      charger_type: chargeBox.type,
      fleet_id: fleetId,
      asset_id: start.asset_id ?? null,
      battery_level: start.battery_level ?? null,
      command_status: data?.data?.status ?? null,
      started_by: { id: req.user?.id ?? null, name: req.user?.name ?? null, email: req.user?.email ?? null },
    });
    startRequestId = String(record._id);
  } catch (err) {
    logger.error({ err, chargebox_id: chargeBox.chargebox_id }, 'failed to record charge start details');
  }

  return success(res, { ...data, start_request_id: startRequestId, fleet_id: fleetId });
};

// Resolve a station by either its MongoDB _id or its human-readable
// station_id string (e.g. "TELIST-CH-001") — same convention as resolveChargeBox.
const resolveStation = (sid) => {
  const mongoose = require('mongoose');
  const filter = mongoose.Types.ObjectId.isValid(sid) && sid.length === 24
    ? { _id: sid }
    : { station_id: sid.toUpperCase() };
  return Station.findOne(filter).lean();
};

// GET /charge-boxes/sessions?station_id=&status=completed|failed&page=1&limit=20
// station_id is optional — omit it to list every charging session across the
// whole fleet; pass it (either the Mongo _id or the human-readable station_id)
// to scope the list to just that station's attached charge boxes (works the
// same whether it has one box or many).
const listChargeSessions = async (req, res) => {
  const { station_id: stationId, status, page = 1, limit = 20 } = req.query;

  let chargeBoxIds;
  if (stationId) {
    const station = await resolveStation(stationId);
    if (!station) throw new NotFoundError('Station not found');
    chargeBoxIds = await ChargeBox.find({ station_id: station._id }).distinct('chargebox_id');
    if (!chargeBoxIds.length) {
      return paginated(res, [], { page: Number(page), limit: Number(limit), total: 0 });
    }
  }

  const params = { page, limit };
  if (status) params.status = status;
  if (chargeBoxIds) params.chargebox_ids = chargeBoxIds.join(',');

  const { data: result } = await axios.get(`${config.aggregator.baseUrl}/api/v1/charge-sessions`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 15000,
  });

  return paginated(res, await attachStartDetails(result.data ?? []), {
    page: result.meta?.page ?? Number(page),
    limit: result.meta?.limit ?? Number(limit),
    total: result.meta?.total ?? 0,
  });
};

// GET /charge-boxes/sessions/live/:id
// One live session by its id (from /stations/:id/sessions/live), in its
// current state: charging, ended (with stopped_session_id — the id of the
// completed session in /charge-boxes/sessions/:id) or stale. For a screen that
// stays live, subscribe over /ws/sessions instead — see services/liveSocket.js.
const getLiveSession = async (req, res) => {
  try {
    return success(res, await liveSession(req.params.id));
  } catch (err) {
    if (err.statusCode === 404) throw new NotFoundError('Charge session not found');
    throw err;
  }
};

// GET /charge-boxes/sessions/:id
// :id is the session's id from listChargeSessions (the correlation ID of its
// charging.session_stopped event).
const getChargeSessionDetail = async (req, res) => {
  try {
    const { data: result } = await axios.get(`${config.aggregator.baseUrl}/api/v1/charge-session/${req.params.id}`, {
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 10000,
    });
    const [session] = await attachStartDetails([result.data]);
    return success(res, session);
  } catch (err) {
    if (err.response?.status === 404) throw new NotFoundError('Charge session not found');
    throw err;
  }
};

/**
 * Resolves which charge box registration a write targets.
 *
 * A registration is "this charger, at that station". chargebox_id is unique
 * only per station (see the compound index in models/station.js), so the same
 * physical charger can legitimately appear under two — LAEKY02001 and
 * LAAAA01002 are each registered twice today. A bare findOne() would return
 * whichever Mongo handed back first, which is tolerable for a read and not for
 * an edit, a move or a delete: the caller would be changing one of two records
 * with no way to know which.
 *
 * `cbid` is either the record _id, which already identifies one row, or the
 * charger's OCPP id, which does not. `stationId` qualifies the second form and
 * is how a caller says which attachment they mean — "remove LAEKY02001 from
 * MAST-CH-001" rather than "remove LAEKY02001 and hope". Without it an
 * ambiguous lookup is still refused, now naming the stations rather than only
 * the record ids, because the station is what the caller actually knows.
 */
const resolveChargeBoxForWrite = async (cbid, stationId) => {
  const mongoose = require('mongoose');

  if (mongoose.Types.ObjectId.isValid(cbid) && cbid.length === 24) {
    const byId = await ChargeBox.findOne({ _id: cbid });
    if (!byId || !stationId) return byId;

    // Both given: they must agree. Silently ignoring a station that does not
    // match the record would delete something the caller did not name, which
    // is the exact failure this parameter exists to prevent.
    const station = await resolveStation(stationId);
    if (!station || String(byId.station_id) !== String(station._id)) {
      throw new BadRequestError(
        `Record ${cbid} is not registered at ${stationId}. `
        + 'Pass the record id alone, or a chargebox id with the station it is attached to.',
      );
    }
    return byId;
  }

  if (stationId) {
    const station = await resolveStation(stationId);
    if (!station) throw new NotFoundError(`No station with id "${stationId}"`);

    const match = await ChargeBox.findOne({ station_id: station._id, chargebox_id: cbid });
    if (!match) {
      throw new NotFoundError(`${cbid} is not registered at ${station.station_id}`);
    }
    return match;
  }

  const matches = await ChargeBox.find({ chargebox_id: cbid }).populate('station_id', 'station_id name');
  if (matches.length > 1) {
    const where = matches
      .map((m) => `${m.station_id?.station_id ?? 'unknown station'} (record ${m._id})`)
      .join(', ');
    throw new BadRequestError(
      `${cbid} is registered at ${matches.length} stations, so this request is ambiguous. `
      + `Add ?station_id= to say which one: ${where}`,
    );
  }
  return matches[0] ?? null;
};

// PATCH /charge-boxes/:cbid
// Metadata only — name, provider, type, price, status. Moving between
// stations is PATCH /:cbid/station; chargebox_id is not editable at all
// (see the note in schema.js).
const updateChargeBox = async (req, res) => {
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid, req.query.station_id);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  Object.assign(chargeBox, req.body);
  await chargeBox.save();

  const saved = await ChargeBox.findById(chargeBox._id)
    .populate('station_id', 'station_id name')
    .lean();
  return success(res, saved, 'Charge box updated');
};

// PATCH /charge-boxes/:cbid/station  { station_id }
//
// Sessions move with it, and nothing has to be rewritten to make that happen.
// Charge sessions are not stored in superdash at all: they live in the
// aggregator keyed by chargebox_id, and a station's sessions are resolved at
// query time by looking up which charge boxes belong to it (see
// listChargeSessions). Re-pointing station_id here therefore re-attributes
// every session the box has ever recorded, past and future, in one write.
//
// That is worth stating plainly because it is not reversible by halves: there
// is no way to move the box but leave its history behind.
const moveChargeBox = async (req, res) => {
  // from_station_id, not station_id: the body's station_id is where the box is
  // going. One name for both ends of a move would be a mistake waiting to
  // happen.
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid, req.body.from_station_id);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  const target = await resolveStation(req.body.station_id);
  if (!target) throw new NotFoundError('Target station not found');
  if (target.type !== 'charge') {
    throw new BadRequestError(
      `${target.station_id} is a ${target.type} station — charge boxes can only be attached to charge stations`,
    );
  }

  const from = await Station.findById(chargeBox.station_id).select('station_id name').lean();
  if (String(chargeBox.station_id) === String(target._id)) {
    throw new BadRequestError(`Charge box is already at ${target.station_id}`);
  }

  // The compound unique index would reject this with a bare E11000; catching
  // it here says which station the clash is with, which is the only thing the
  // caller can act on.
  const clash = await ChargeBox.findOne({
    station_id: target._id,
    chargebox_id: chargeBox.chargebox_id,
  }).lean();
  if (clash) {
    throw new BadRequestError(
      `${chargeBox.chargebox_id} is already registered at ${target.station_id}`,
    );
  }

  chargeBox.station_id = target._id;
  await chargeBox.save();

  return success(res, {
    id: chargeBox._id,
    chargebox_id: chargeBox.chargebox_id,
    moved_from: from ? { id: from._id, station_id: from.station_id, name: from.name } : null,
    moved_to: { id: target._id, station_id: target.station_id, name: target.name },
    note: 'All charge sessions for this charge box now report under the new station.',
  }, 'Charge box moved');
};

// DELETE /charge-boxes/:cbid?station_id=...
//
// Detaches a charger from a station. It does NOT delete a charger: SuperDash
// never owned one. A ChargeBox row exists only to say "this charger belongs to
// that station, is called X and costs Y", so removing the row removes the
// registration and the local metadata, and nothing else.
//
// The sessions are not deleted and cannot be: they live in the aggregator,
// which learns about a charge box when it connects and keeps its history
// regardless of what SuperDash knows. Afterwards the box's sessions stop
// resolving to a station name, and the charger still appears in
// GET /charge-boxes flagged registered:false / seen_by_aggregator:true.
// Re-registering it against a station restores the link, history included,
// because the join is on chargebox_id and not on this row's id.
//
// station_id says which attachment to remove. It is required in practice for
// any charger registered at more than one station, and harmless otherwise.
const removeChargeBox = async (req, res) => {
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid, req.query.station_id);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  const from = await Station.findById(chargeBox.station_id).select('station_id name').lean();
  await ChargeBox.deleteOne({ _id: chargeBox._id });

  return success(res, {
    id: chargeBox._id,
    chargebox_id: chargeBox.chargebox_id,
    removed_from: from ? { id: from._id, station_id: from.station_id, name: from.name } : null,
    note: 'Session history is retained by the aggregator but is no longer attributed to a station.',
  }, 'Charge box removed from station');
};

module.exports = {
  getLiveSession,
  listChargeBoxes,
  getChargeBox,
  getChargeBoxSummary,
  chargeBoxCommand,
  listChargeSessions,
  getChargeSessionDetail,
  updateChargeBox,
  moveChargeBox,
  removeChargeBox,
};
