'use strict';

const axios = require('axios');
const config = require('../../config');
const { success } = require('../../utils/response');

// OEMs that run swap cabinets (excludes teltonika which is GPS only)
const SWAP_OEMS = new Set(['kingborh', 'jinpeng']);
// aggregator OEM name → superdash provider name
const OEM_TO_PROVIDER = { kingborh: 'kingbo', jinpeng: 'jinpeng' };
// superdash provider name → aggregator OEM name
const PROVIDER_TO_OEM = { kingbo: 'kingborh', jinpeng: 'jinpeng' };

const fetchAggregatorCabinets = async (oem = '') => {
  const params = { limit: 200, page: 1 };
  if (oem) params.oem = oem;
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinets`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 10000,
  });
  return Array.isArray(data?.data) ? data.data : [];
};

const fetchBatteryBMS = async (cabinetId, slotNo) => {
  if (!cabinetId || !slotNo) return null;
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/battery-bms`, {
      params: { cabinet_id: cabinetId, slot_no: slotNo },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 8000,
    });
    return data?.data ?? null;
  } catch {
    return null;
  }
};

// Enrich flagged battery slots with SoH computed from BMS capacity.
// Self-normalizes: max cap in the batch = 100% baseline (no rated_cap needed).
const enrichWithSoH = async (batteries) => {
  if (!batteries?.length) return [];
  const bmsResults = await Promise.all(batteries.map((b) => fetchBatteryBMS(b.cabinet_id, b.slot_no)));
  const caps = bmsResults.map((r) => (r?.cap > 0 ? r.cap : 0));
  const maxCap = Math.max(0, ...caps);
  return batteries.map((b, i) => ({
    ...b,
    soh: maxCap > 0 && caps[i] > 0 ? Math.min(100, Math.round((caps[i] / maxCap) * 100)) : null,
  }));
};

const buildPeriodParams = (period = '7d') => {
  const now = new Date();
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

const fetchSwapAnalytics = async (cabIDs, since, until) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/swap-analytics`, {
    params: { cabinet_ids: cabIDs.join(','), since, until },
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 15000,
  });
  return data?.data ?? {};
};

const EMPTY_SUMMARY = {
  total_swaps: 0,
  swap_delta: 0,
  avg_swap_time_sec: null,
  swap_time_delta: null,
  faulty_batteries: 0,
  faulty_delta: 0,
  avg_fleet_health_pct: null,
  health_delta: null,
  health_distribution: { excellent: 0, good: 0, fair: 0, critical: 0 },
  total_batteries: 0,
  flagged_batteries: [],
  daily: [],
};

// GET /swap-boxes/summary?period=7d&provider=kingbo
const getSwapBoxSummary = async (req, res) => {
  const { period = '7d', provider } = req.query;
  const { current, prev, days } = buildPeriodParams(period);

  const oemFilter = provider ? (PROVIDER_TO_OEM[provider] ?? null) : null;
  const allCabs = await fetchAggregatorCabinets(oemFilter ?? '');
  const allCabIDs = allCabs.filter((c) => SWAP_OEMS.has(c.oem)).map((c) => c.cabinet_id).filter(Boolean);

  if (!allCabIDs.length) {
    return success(res, { ...EMPTY_SUMMARY, period_days: days });
  }

  const [curData, prevData] = await Promise.allSettled([
    fetchSwapAnalytics(allCabIDs, current.since, current.until),
    fetchSwapAnalytics(allCabIDs, prev.since, prev.until),
  ]);

  const cur = curData.status === 'fulfilled' ? curData.value : {};
  const prv = prevData.status === 'fulfilled' ? prevData.value : {};

  const delta = (a, b) => (a != null && b != null ? +(a - b).toFixed(1) : null);

  const flagged = await enrichWithSoH(cur.flagged_batteries ?? []);

  return success(res, {
    total_swaps: cur.period_swaps ?? 0,
    swap_delta: (cur.period_swaps ?? 0) - (prv.period_swaps ?? 0),
    avg_swap_time_sec: cur.avg_swap_time_sec ?? null,
    swap_time_delta: delta(cur.avg_swap_time_sec, prv.avg_swap_time_sec),
    faulty_batteries: cur.faulty_batteries ?? 0,
    faulty_delta: (cur.faulty_batteries ?? 0) - (prv.faulty_batteries ?? 0),
    avg_fleet_health_pct: cur.avg_fleet_health_pct ?? null,
    health_delta: delta(cur.avg_fleet_health_pct, prv.avg_fleet_health_pct),
    health_distribution: cur.health_distribution ?? { excellent: 0, good: 0, fair: 0, critical: 0 },
    total_batteries: cur.total_batteries ?? 0,
    flagged_batteries: flagged,
    daily: cur.daily ?? [],
    period_days: days,
  });
};

// GET /swap-boxes/providers  — list available providers with cabinet counts
const listProviders = async (req, res) => {
  const cabs = await fetchAggregatorCabinets();
  const counts = {};
  for (const c of cabs) {
    if (!SWAP_OEMS.has(c.oem)) continue;
    const provider = OEM_TO_PROVIDER[c.oem] ?? c.oem;
    counts[provider] = (counts[provider] ?? 0) + 1;
  }
  const result = Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([provider, cabinet_count]) => ({ provider, cabinet_count }));
  return success(res, result);
};

module.exports = { getSwapBoxSummary, listProviders };
