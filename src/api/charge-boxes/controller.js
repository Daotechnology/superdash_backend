'use strict';

const axios = require('axios');
const config = require('../../config');
const { paginated, success } = require('../../utils/response');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const { callAggregatorPost } = require('../../utils/aggregatorClient');
const { Station, ChargeBox } = require('../../models/station');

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
// Default: every charge box the aggregator has ever seen connect, whether or
// not it's been added to a station. attached=true narrows that down to only
// the ones actually attached to a (charge) station — even if that's just one.
//
// Note: attached=true filters the fetched page in-app rather than joining on
// the aggregator side, so `total`/`pages` reflect the filtered result, not a
// true server-side count across every page. Fine at current fleet size
// (comfortably under the default 200-row fetch); would need a real join if
// the number of raw aggregator connections ever grows past that.
const listChargeBoxes = async (req, res) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 200;
  const attachedOnly = req.query.attached === 'true';

  const aggResponse = await fetchAggregatorChargeBoxes({ page, limit });
  let chargeBoxes = Array.isArray(aggResponse?.data) ? aggResponse.data : [];
  let meta = aggResponse?.meta ?? {};

  if (attachedOnly) {
    const attached = await ChargeBox.find({}).select('chargebox_id station_id').lean();
    const stationByBoxId = new Map(attached.map((b) => [b.chargebox_id, b.station_id.toString()]));

    chargeBoxes = chargeBoxes
      .filter((c) => stationByBoxId.has(c.cabinet_id))
      .map((c) => ({ ...c, station_id: stationByBoxId.get(c.cabinet_id) }));

    meta = { page: 1, limit: chargeBoxes.length || limit, total: chargeBoxes.length };
  }

  return paginated(res, chargeBoxes, { page: meta.page ?? page, limit: meta.limit ?? limit, total: meta.total ?? chargeBoxes.length });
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
const getChargeBox = async (req, res) => {
  const chargeBox = await resolveChargeBox(req.params.cbid);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  const { period = '30d' } = req.query;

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
const chargeBoxCommand = async (req, res) => {
  const chargeBox = await resolveChargeBox(req.params.cbid);
  if (!chargeBox) throw new NotFoundError('Charge box not found');

  const { cmd } = req.params;
  if (!ALLOWED_COMMANDS.has(cmd)) throw new BadRequestError(`Unknown command: ${cmd}`);

  if (!['infypower', 'bluesky'].includes(chargeBox.provider)) {
    throw new BadRequestError(`Commands not supported for provider: ${chargeBox.provider}`);
  }

  const body = { charge_point_id: chargeBox.chargebox_id };
  if (cmd === 'start') {
    if (req.body?.connector_id == null) throw new BadRequestError('connector_id is required');
    body.connector_id = req.body.connector_id;
    body.id_tag = OPS_ID_TAG;
  }

  const data = await callAggregatorPost(`${chargeBox.provider}/commands/${cmd}`, body);

  return success(res, data);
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

  return paginated(res, result.data ?? [], {
    page: result.meta?.page ?? Number(page),
    limit: result.meta?.limit ?? Number(limit),
    total: result.meta?.total ?? 0,
  });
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
    return success(res, result.data);
  } catch (err) {
    if (err.response?.status === 404) throw new NotFoundError('Charge session not found');
    throw err;
  }
};


// resolveChargeBoxForWrite is resolveChargeBox with the ambiguity closed off.
//
// chargebox_id is only unique per station (see the compound index in
// models/station.js), so the same physical charger can legitimately appear
// under two stations — LAEKY02001 is registered at both MAST-CH-001 and
// FEPAHO-CH-001 today. findOne() then returns whichever Mongo hands back
// first, which is tolerable for a read but not for an edit, a move or a
// delete: the caller would be changing one of two records with no way to know
// which. Writes therefore refuse the ambiguous lookup and ask for the _id.
const resolveChargeBoxForWrite = async (cbid) => {
  const mongoose = require('mongoose');
  if (mongoose.Types.ObjectId.isValid(cbid) && cbid.length === 24) {
    return ChargeBox.findOne({ _id: cbid });
  }

  const matches = await ChargeBox.find({ chargebox_id: cbid }).populate('station_id', 'station_id name');
  if (matches.length > 1) {
    const where = matches
      .map((m) => `${m._id} (${m.station_id?.station_id ?? 'unknown station'})`)
      .join(', ');
    throw new BadRequestError(
      `${cbid} is registered at ${matches.length} stations, so this request is ambiguous. `
      + `Retry using the record id: ${where}`,
    );
  }
  return matches[0] ?? null;
};

// PATCH /charge-boxes/:cbid
// Metadata only — name, provider, type, price, status. Moving between
// stations is PATCH /:cbid/station; chargebox_id is not editable at all
// (see the note in schema.js).
const updateChargeBox = async (req, res) => {
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid);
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
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid);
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

// DELETE /charge-boxes/:cbid
//
// Removes the station attachment, which in this model is the whole record —
// a ChargeBox row exists only to say "this charger belongs to that station".
//
// The sessions are NOT deleted and cannot be: they live in the aggregator,
// which learns about a charge box when it connects and keeps its history
// regardless of what superdash knows. After this the box's sessions stop
// being attributed to any station, and the box itself keeps appearing in
// GET /charge-boxes (which lists what the aggregator has seen, not what is
// registered here). Re-registering it against a station restores the link.
const removeChargeBox = async (req, res) => {
  const chargeBox = await resolveChargeBoxForWrite(req.params.cbid);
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
