'use strict';

const { paginated, success } = require('../../utils/response');
const { callAggregator } = require('../../utils/aggregatorClient');
const { Station, Cabinet, ChargeBox } = require('../../models/station');

// Screenshot period tabs -> what the aggregator's periodSince actually
// accepts (24h|7d|30d|90d, not "today"). Falls back to 7d for an
// unrecognised value, same default the aggregator itself uses when no
// (or an unknown) period is passed.
const PERIOD_TO_AGG = { today: '24h', '7d': '7d', '30d': '30d', '90d': '90d' };

const CAP = 100;

const toRow = (s, box, station, { type, occurredAtField, energyWh, takeSlotNo, returnSlotNo }) => ({
  id: `${type}:${s.id}`,
  type,
  station_name: station?.name ?? null,
  box_label: box?.name ?? s.chargebox_id ?? s.cabinet_id ?? null,
  order_no: s.order_no || null,
  status: s.status,
  occurred_at: s[occurredAtField],
  duration_seconds: s.duration_seconds ?? 0,
  fail_reason: s.fail_reason || null,
  energy_wh: energyWh,
  take_slot_no: takeSlotNo,
  return_slot_no: returnSlotNo,
});

const mapCharge = (s, boxByChargeBoxId, stationById) => {
  const box = boxByChargeBoxId.get(s.chargebox_id);
  const station = box ? stationById.get(String(box.station_id)) : null;
  return toRow(s, box, station, {
    type: 'charge',
    occurredAtField: 'stopped_at',
    energyWh: s.energy_wh ?? null,
    takeSlotNo: null,
    returnSlotNo: null,
  });
};

const mapSwap = (s, cabByCabinetId, stationById) => {
  const cab = cabByCabinetId.get(s.cabinet_id);
  const station = cab ? stationById.get(String(cab.station_id)) : null;
  return toRow(s, cab, station, {
    type: 'swap',
    occurredAtField: 'occurred_at',
    energyWh: null,
    takeSlotNo: s.take_slot_no ?? null,
    returnSlotNo: s.return_slot_no ?? null,
  });
};

const matchesSearch = (row, q) =>
  [row.order_no, row.box_label, row.station_name]
    .some((v) => typeof v === 'string' && v.toLowerCase().includes(q));

// GET /sessions?period=today|7d|30d&status=completed|failed&search=&page=1&limit=20
//
// Combines every charging session (aggregator's /charge-sessions) and every
// swap session (aggregator's /swaps) into one list, newest first. period is
// pushed down to the aggregator for a real server-side time bound on both
// sources. search is deliberately NOT sent to the aggregator: it can only
// match order_no/cabinet_id/raw-payload there, with no idea what a station
// or box is named locally, so it would silently miss a hit on a resolved
// display name. Instead each source is fetched unfiltered-by-search at a
// capped size, station/box names are resolved locally, and search runs
// against the resolved rows in Node.
//
// This returns one capped batch (top 100 combined, newest first), not true
// deep pagination across the merged list — matches the screenshot's
// filter-tabs-and-table UI, which has no page controls.
const listSessions = async (req, res) => {
  const { period = '7d', status, search } = req.query;
  const aggPeriod = PERIOD_TO_AGG[period] ?? '7d';

  const cabinetIds = await Cabinet.find({}).distinct('cabinet_id');

  const chargeParams = { period: aggPeriod, limit: CAP, page: 1 };
  const swapParams = { cabinet_ids: cabinetIds.join(','), period: aggPeriod, limit: CAP, page: 1 };
  if (status) {
    chargeParams.status = status;
    swapParams.status = status;
  }

  const [chargeSessions, swapSessions] = await Promise.all([
    callAggregator('charge-sessions', chargeParams),
    cabinetIds.length ? callAggregator('swaps', swapParams) : Promise.resolve([]),
  ]);

  const chargeBoxIds = [...new Set(chargeSessions.map((s) => s.chargebox_id).filter(Boolean))];
  const swapCabinetIds = [...new Set(swapSessions.map((s) => s.cabinet_id).filter(Boolean))];

  const [chargeBoxes, cabinets] = await Promise.all([
    ChargeBox.find({ chargebox_id: { $in: chargeBoxIds } }).select('chargebox_id name station_id').lean(),
    Cabinet.find({ cabinet_id: { $in: swapCabinetIds } }).select('cabinet_id name station_id').lean(),
  ]);

  const boxByChargeBoxId = new Map(chargeBoxes.map((b) => [b.chargebox_id, b]));
  const cabByCabinetId = new Map(cabinets.map((c) => [c.cabinet_id, c]));

  const stationIds = [...new Set([...chargeBoxes, ...cabinets].map((b) => String(b.station_id)))];
  const stations = await Station.find({ _id: { $in: stationIds } }).select('name').lean();
  const stationById = new Map(stations.map((s) => [String(s._id), s]));

  let combined = [
    ...chargeSessions.map((s) => mapCharge(s, boxByChargeBoxId, stationById)),
    ...swapSessions.map((s) => mapSwap(s, cabByCabinetId, stationById)),
  ];

  const q = typeof search === 'string' ? search.trim().toLowerCase() : '';
  if (q) combined = combined.filter((row) => matchesSearch(row, q));

  combined.sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
  combined = combined.slice(0, CAP);

  return paginated(res, combined, { page: 1, limit: CAP, total: combined.length });
};

// Current window plus the equal-length window immediately before it, so every
// card can show a "vs prev" delta. Mirrors buildPeriodParams in
// charge-boxes/controller.js — the stats endpoints below take since/until
// (not the `period` shorthand), which is the only way to ask for a *past*
// window rather than "everything since X".
const buildWindows = (period) => {
  const now = new Date();
  if (period === 'today') {
    const since = new Date(now);
    since.setHours(0, 0, 0, 0);
    return {
      current: { since, until: now },
      prev: { since: new Date(since - 864e5), until: since },
    };
  }
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] ?? 7;
  const since = new Date(now - days * 864e5);
  return {
    current: { since, until: now },
    prev: { since: new Date(now - 2 * days * 864e5), until: since },
  };
};

const iso = (w) => ({ since: w.since.toISOString(), until: w.until.toISOString() });

// ChargeBoxStat.session_count already includes failed and incomplete, so it is
// the whole total for a box — no adding needed.
const foldCharge = (rows) => rows.reduce((a, r) => ({
  sessions: a.sessions + (r.session_count ?? 0),
  failed: a.failed + (r.failed_count ?? 0),
  incomplete: a.incomplete + (r.incomplete_count ?? 0),
  duration_s: a.duration_s + (r.duration_seconds ?? 0),
  energy_wh: a.energy_wh + (r.energy_wh ?? 0),
}), { sessions: 0, failed: 0, incomplete: 0, duration_s: 0, energy_wh: 0 });

// CabinetStat.session_count counts swap.completed ONLY — failures live in
// failed_count and are NOT included in it (unlike ChargeBoxStat above, which
// bundles them). Summing the two field names blindly across both sources
// would silently drop every failed swap from the total.
const foldSwap = (rows) => rows.reduce((a, r) => ({
  completed: a.completed + (r.session_count ?? 0),
  failed: a.failed + (r.failed_count ?? 0),
}), { completed: 0, failed: 0 });

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const delta = (cur, prev) => (cur != null && prev != null ? Math.round((cur - prev) * 10) / 10 : null);

// Percentage change between two counts. Null when there's no baseline to
// compare against — a jump from 0 to anything is not "+100%", it's just the
// first data, and rendering it as a percentage would invent a trend.
const changePct = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

const totalsFor = (chargeRows, swapRows) => {
  const charge = foldCharge(chargeRows);
  const swap = foldSwap(swapRows);

  const swapSessions = swap.completed + swap.failed;
  const sessions = charge.sessions + swapSessions;
  const failed = charge.failed + swap.failed;
  // Only sessions with a paired start have a measurable length; incomplete
  // ones contribute 0 seconds and would drag the average down if counted.
  const timedCharge = charge.sessions - charge.incomplete;

  return {
    sessions,
    charge_sessions: charge.sessions,
    swap_sessions: swapSessions,
    failed,
    incomplete: charge.incomplete,
    failure_rate_pct: pct(failed, sessions),
    energy_wh: charge.energy_wh,
    avg_duration_seconds: timedCharge > 0 ? Math.round(charge.duration_s / timedCharge) : null,
    timed_charge_sessions: timedCharge,
  };
};

// GET /sessions/summary?period=today|7d|30d
//
// The four stat cards above the session log, each with a delta against the
// equal-length preceding window.
//
// Computed entirely from the aggregator's server-side period aggregates
// (/chargebox-stats and /cabinet-stats), NOT from the session list — that list
// is capped at 100 rows, so totalling it would silently under-report any period
// busier than that.
//
// Two cards are charge-only, because the underlying data simply does not exist
// for swaps:
//   energy_delivered — a swap moves a battery, nothing meters watt-hours.
//   avg_duration     — Jinpeng's swap alarm carries no session-start timestamp
//                      (see parseJinpengSwapPayload), so every swap reports
//                      duration 0. Averaging those in would drag the figure
//                      toward zero and misrepresent both session types.
// Both are labelled `scope: "charge_only"` rather than being silently blended.
//
// Scope: only charge boxes and cabinets registered in superdash — the stats
// endpoints require an explicit ID list.
const getSessionsSummary = async (req, res) => {
  const { period = '7d' } = req.query;
  const windows = buildWindows(period);

  const [chargeBoxIds, cabinetIds] = await Promise.all([
    ChargeBox.find({}).distinct('chargebox_id'),
    Cabinet.find({}).distinct('cabinet_id'),
  ]);

  const chargeStats = (w) => (chargeBoxIds.length
    ? callAggregator('chargebox-stats', { chargebox_ids: chargeBoxIds.join(','), ...iso(w) })
      .then((d) => d.chargeboxes ?? [])
    : Promise.resolve([]));

  const swapStats = (w) => (cabinetIds.length
    ? callAggregator('cabinet-stats', { cabinet_ids: cabinetIds.join(','), ...iso(w) })
      .then((d) => d.cabinets ?? [])
    : Promise.resolve([]));

  const [curCharge, curSwap, prevCharge, prevSwap] = await Promise.all([
    chargeStats(windows.current),
    swapStats(windows.current),
    chargeStats(windows.prev),
    swapStats(windows.prev),
  ]);

  const cur = totalsFor(curCharge, curSwap);
  const prev = totalsFor(prevCharge, prevSwap);

  return success(res, {
    period,
    window: iso(windows.current),
    previous_window: iso(windows.prev),
    sessions: {
      count: cur.sessions,
      previous: prev.sessions,
      change_pct: changePct(cur.sessions, prev.sessions),
      charge: cur.charge_sessions,
      swap: cur.swap_sessions,
    },
    energy_delivered: {
      wh: cur.energy_wh,
      kwh: Math.round(cur.energy_wh / 100) / 10,
      previous_wh: prev.energy_wh,
      change_pct: changePct(cur.energy_wh, prev.energy_wh),
      scope: 'charge_only',
    },
    failure_rate: {
      pct: cur.failure_rate_pct,
      previous_pct: prev.failure_rate_pct,
      change_pct_points: delta(cur.failure_rate_pct, prev.failure_rate_pct),
      failed: cur.failed,
      total: cur.sessions,
      // Charge stops with no matching start — outcome unknown, so they count
      // toward the total but are not counted as failures.
      incomplete: cur.incomplete,
    },
    avg_duration: {
      seconds: cur.avg_duration_seconds,
      minutes: cur.avg_duration_seconds != null ? Math.round(cur.avg_duration_seconds / 60) : null,
      previous_seconds: prev.avg_duration_seconds,
      change_seconds: delta(cur.avg_duration_seconds, prev.avg_duration_seconds),
      scope: 'charge_only',
      basis_sessions: cur.timed_charge_sessions,
    },
  });
};

module.exports = { listSessions, getSessionsSummary };
