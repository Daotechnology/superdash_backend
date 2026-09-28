'use strict';

const axios = require('axios');
const config = require('../../config');
const { success } = require('../../utils/response');
const { Cabinet, ChargeBox } = require('../../models/station');

const CATEGORY_LABELS = {
  connectivity: 'Connectivity',
  swap: 'Performance',
  auth: 'Auth',
  delivery: 'System',
  tracker: 'Tracker',
  battery: 'Battery',
  hardware: 'Hardware',
  power: 'Power (NEPA)',
};

// Every OEM adapter that can raise a fault. "Others" (below) covers faults
// with no oem at all — internal/system faults like a dead-lettered webhook
// delivery, not tied to any specific device adapter.
const OEM_LABELS = {
  kingborh: 'Kingbo',
  jinpeng: 'Jinpeng',
  bluesky: 'Bluesky',
  infypower: 'InfyPower',
  teltonika: 'Trackers',
};
const KNOWN_OEMS = Object.keys(OEM_LABELS);

const buildPeriodParams = (period = '7d') => {
  const now = new Date();
  if (period === '24h') {
    return {
      since: new Date(now - 864e5).toISOString(),
      until: now.toISOString(),
      days: 1,
    };
  }
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] ?? 7;
  const since = new Date(now - days * 864e5);
  return { since: since.toISOString(), until: now.toISOString(), days };
};

const callAggregator = async (path, params) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 12000,
  });
  return data?.data ?? {};
};

// Build a deviceId → { station_name, cabinet_name } lookup from both the
// Cabinet and ChargeBox collections — a fault's device_id can be either
// (Kingborh/Jinpeng swap cabinets or Infypower/Bluesky charge boxes), and
// until now only Cabinet was checked, so a charge-box fault never resolved
// to a station name at all. chargebox_id is deliberately NOT uppercased
// (case-sensitive — must match the aggregator's charge_point_id byte-for-
// byte), unlike cabinet_id, so each query uses its own casing.
const buildStationMap = async (deviceIds) => {
  if (!deviceIds.length) return {};

  const [cabinets, chargeBoxes] = await Promise.all([
    Cabinet.find(
      { cabinet_id: { $in: deviceIds.map((id) => id.toUpperCase()) } },
      { cabinet_id: 1, name: 1, station_id: 1 },
    ).populate('station_id', 'name'),
    ChargeBox.find(
      { chargebox_id: { $in: deviceIds } },
      { chargebox_id: 1, name: 1, station_id: 1 },
    ).populate('station_id', 'name'),
  ]);

  const map = {};
  for (const cab of cabinets) {
    map[cab.cabinet_id] = {
      station_name: cab.station_id?.name ?? null,
      cabinet_name: cab.name ?? null,
    };
  }
  for (const cb of chargeBoxes) {
    // Keyed uppercase to match how callers look this map up
    // (stationMap[device_id.toUpperCase()]) — a convention that exists
    // because Cabinet always stores cabinet_id uppercase. The ChargeBox
    // *query* above stays case-sensitive (chargebox_id isn't normalized in
    // storage), only this map's key is normalized to keep both branches
    // reachable through the same lookup convention.
    map[cb.chargebox_id.toUpperCase()] = {
      station_name: cb.station_id?.name ?? null,
      cabinet_name: cb.name ?? null,
    };
  }
  return map;
};

// Fault counts per OEM adapter for the "Fault Categories" card, for the given
// window. The aggregator has no group-by-oem aggregation, so this fans out
// lightweight count-only calls (limit=1 — only the `total` from
// fault-list's CountDocuments is used, same cost as a single count query)
// to the existing per-OEM oem= filter, one per known adapter plus one
// unfiltered call for the grand total. "Others" is derived by subtraction
// (grand total − sum of named OEMs) rather than a direct query, since the
// aggregator's oem filter has no way to ask for "faults with no oem set" —
// an empty oem param there means "don't filter by oem" (all faults), not
// "give me the unset ones".
//
// Always computed across every OEM regardless of any ?oem= filter elsewhere
// on the summary request — this breakdown answers "how many per adapter",
// not "show me just this adapter's total".
const getOemBreakdown = async (since, until) => {
  const [grandTotalResp, ...oemResps] = await Promise.all([
    callAggregator('fault-list', { since, until, limit: 1 }),
    ...KNOWN_OEMS.map((oem) => callAggregator('fault-list', { oem, since, until, limit: 1 })),
  ]);

  const named = KNOWN_OEMS.map((oem, i) => ({
    oem,
    label: OEM_LABELS[oem],
    count: oemResps[i].total ?? 0,
  }));

  const namedTotal = named.reduce((sum, c) => sum + c.count, 0);
  const othersCount = Math.max((grandTotalResp.total ?? 0) - namedTotal, 0);

  return [...named, { oem: null, label: 'Others', count: othersCount }];
};

// GET /faults/summary?period=7d&oem=kingborh
// oem param: pass a specific OEM (e.g. kingborh, jinpeng) or omit for all OEMs
const getFaultSummary = async (req, res) => {
  const { period = '7d', since: rawSince, until: rawUntil, oem = '' } = req.query;
  const { since, until, days } = rawSince
    ? { since: rawSince, until: rawUntil || new Date().toISOString(), days: null }
    : buildPeriodParams(period);

  const [d, oemBreakdown] = await Promise.all([
    callAggregator('fault-summary', { since, until, oem }),
    getOemBreakdown(since, until),
  ]);

  const totalDelta = d.total_faults - (d.prev_total_faults ?? 0);
  const resolvedDelta = d.resolved - (d.prev_resolved ?? 0);
  const openDelta =
    d.total_faults - d.resolved - ((d.prev_total_faults ?? 0) - (d.prev_resolved ?? 0));
  const mttrDelta =
    d.prev_avg_mttr_hours > 0
      ? +(d.avg_mttr_hours - d.prev_avg_mttr_hours).toFixed(1)
      : null;

  const categories = (d.categories ?? []).map((c) => ({
    category: c.category,
    label: CATEGORY_LABELS[c.category] ?? c.category,
    count: c.count,
  }));

  return success(res, {
    open_faults: d.open_faults ?? 0,
    open_delta: openDelta,
    total_faults: d.total_faults ?? 0,
    total_delta: totalDelta,
    resolved: d.resolved ?? 0,
    resolved_delta: resolvedDelta,
    avg_mttr_hours: d.avg_mttr_hours ?? null,
    mttr_delta: mttrDelta,
    categories,
    oem_breakdown: oemBreakdown,
    daily: d.daily ?? [],
    prev_daily: d.prev_daily ?? [],
    period_days: days,
  });
};

// GET /faults?status=active&category=connectivity&severity=high&search=JSLH
//           &oem=kingborh&period=7d&page=1&limit=20
// oem: specific OEM or omit for all; status: active|resolved; period: 24h|7d|30d|90d|all
const listFaults = async (req, res) => {
  const {
    status,
    category,
    severity,
    search,
    oem = '',
    period = '7d',
    since: rawSince,
    until: rawUntil,
    page = 1,
    limit = 20,
  } = req.query;

  let since, until;
  if (rawSince) {
    since = rawSince;
    until = rawUntil || new Date().toISOString();
  } else if (period !== 'all') {
    const p = buildPeriodParams(period);
    since = p.since;
    until = p.until;
  }

  const offset = (parseInt(page) - 1) * parseInt(limit);

  const d = await callAggregator('fault-list', {
    oem,
    status,
    category,
    severity,
    search,
    since,
    until,
    limit,
    offset,
  });

  // Bulk-lookup station names for all unique device_ids in this page
  const deviceIds = [
    ...new Set((d.faults ?? []).map((f) => f.device_id).filter(Boolean)),
  ];
  const stationMap = await buildStationMap(deviceIds);

  const faults = (d.faults ?? []).map((f) => {
    const loc = stationMap[f.device_id?.toUpperCase()] ?? {};
    return {
      ...f,
      category_label: CATEGORY_LABELS[f.category] ?? f.category,
      mttr_hours: f.resolved_at
        ? +((new Date(f.resolved_at) - new Date(f.created_at)) / 3_600_000).toFixed(1)
        : null,
      station_name: loc.station_name ?? null,
      cabinet_name: loc.cabinet_name ?? null,
    };
  });

  return success(res, {
    faults,
    total: d.total ?? 0,
    page: parseInt(page),
    limit: parseInt(limit),
  });
};

// GET /faults/:faultId
const getFaultDetail = async (req, res) => {
  const { faultId } = req.params;
  const d = await callAggregator(`fault/${faultId}`, {});

  const stationMap = d.device_id ? await buildStationMap([d.device_id]) : {};
  const loc = stationMap[d.device_id?.toUpperCase()] ?? {};

  return success(res, {
    ...d,
    category_label: CATEGORY_LABELS[d.category] ?? d.category,
    mttr_hours: d.resolved_at
      ? +((new Date(d.resolved_at) - new Date(d.created_at)) / 3_600_000).toFixed(1)
      : null,
    station_name: loc.station_name ?? null,
    cabinet_name: loc.cabinet_name ?? null,
  });
};

module.exports = {
  getFaultSummary, listFaults, getFaultDetail, buildStationMap,
};
