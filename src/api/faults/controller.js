'use strict';

const axios = require('axios');
const config = require('../../config');
const { success } = require('../../utils/response');
const { Cabinet } = require('../../models/station');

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

// Build a deviceId → { station_name, cabinet_name } lookup from the Cabinet collection
const buildStationMap = async (deviceIds) => {
  if (!deviceIds.length) return {};
  const cabinets = await Cabinet.find(
    { cabinet_id: { $in: deviceIds.map((id) => id.toUpperCase()) } },
    { cabinet_id: 1, name: 1, station_id: 1 },
  ).populate('station_id', 'name');

  const map = {};
  for (const cab of cabinets) {
    map[cab.cabinet_id] = {
      station_name: cab.station_id?.name ?? null,
      cabinet_name: cab.name ?? null,
    };
  }
  return map;
};

// GET /faults/summary?period=7d&oem=kingborh
// oem param: pass a specific OEM (e.g. kingborh, jinpeng) or omit for all OEMs
const getFaultSummary = async (req, res) => {
  const { period = '7d', since: rawSince, until: rawUntil, oem = '' } = req.query;
  const { since, until, days } = rawSince
    ? { since: rawSince, until: rawUntil || new Date().toISOString(), days: null }
    : buildPeriodParams(period);

  const d = await callAggregator('fault-summary', { since, until, oem });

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

module.exports = { getFaultSummary, listFaults, getFaultDetail };
