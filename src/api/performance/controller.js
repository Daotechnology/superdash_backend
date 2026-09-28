'use strict';

const axios = require('axios');
const config = require('../../config');
const { success } = require('../../utils/response');
const { Station, Cabinet, ChargeBox } = require('../../models/station');
const { buildStationMap } = require('../faults/controller');

const buildPeriodParams = (period = '30d') => {
  const now = new Date();
  if (period === 'today') {
    const since = new Date(now);
    since.setHours(0, 0, 0, 0);
    return { since: since.toISOString(), until: now.toISOString() };
  }
  const days = { '7d': 7, '30d': 30, '90d': 90 }[period] ?? 30;
  const since = new Date(now - days * 864e5);
  return { since: since.toISOString(), until: now.toISOString() };
};

// Every charge box attached to a charge-type station — the aggregator has
// no concept of "attached to a station," so this resolves it the same way
// getChargeBoxSummary does before calling out.
const attachedChargeBoxIds = async () => {
  const chargeStations = await Station.find({ type: 'charge' }).select('_id').lean();
  const stationIds = chargeStations.map((s) => s._id);
  const chargeBoxes = await ChargeBox.find({ station_id: { $in: stationIds } })
    .select('chargebox_id')
    .lean();
  return chargeBoxes.map((b) => b.chargebox_id).filter(Boolean);
};

// Every cabinet + charge box across the whole fleet — the fault-frequency
// breakdown covers both device kinds, not just charge boxes, since swap
// cabinets raise faults too.
const allDeviceIds = async () => {
  const [cabinets, chargeBoxes] = await Promise.all([
    Cabinet.find({}).select('cabinet_id').lean(),
    ChargeBox.find({}).select('chargebox_id').lean(),
  ]);
  return [
    ...cabinets.map((c) => c.cabinet_id),
    ...chargeBoxes.map((b) => b.chargebox_id),
  ].filter(Boolean);
};

// GET /performance/report?period=today|7d|30d|90d
// Single combined endpoint behind the Performance Module page — one call
// instead of one per tile/chart. Fleet-wide energy, uptime, session success
// rate come straight from the aggregator's own /performance-report; the
// fault-frequency-by-station breakdown is resolved here, since "station" is
// a superdash-side concept the aggregator has no notion of (it only knows
// device_ids).
const getPerformanceReport = async (req, res) => {
  const { period = '30d' } = req.query;
  const { since, until } = buildPeriodParams(period);

  const [chargeBoxIds, deviceIds] = await Promise.all([
    attachedChargeBoxIds(),
    allDeviceIds(),
  ]);

  if (!chargeBoxIds.length) {
    return success(res, {
      energy: { total_wh: 0, prev_total_wh: 0, daily: [] },
      uptime: { avg_pct: null, prev_avg_pct: null, daily: [] },
      sessions: { daily_success_rate: [] },
      faults: {
        total_faults: 0, avg_mttr_hours: 0, categories: [], daily: [],
        prev_total_faults: 0, prev_avg_mttr_hours: 0, prev_daily: [],
      },
      fault_frequency_by_station: [],
    });
  }

  const { data: report } = await axios.get(`${config.aggregator.baseUrl}/api/v1/performance-report`, {
    params: {
      chargebox_ids: chargeBoxIds.join(','),
      device_ids: deviceIds.join(','),
      since,
      until,
    },
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 20000,
  });
  const d = report?.data ?? {};

  // Re-group the aggregator's per-device fault counts into per-station —
  // several devices (cabinets/charge boxes) can share one station.
  const countsByDevice = d.fault_counts_by_device ?? {};
  const stationMap = await buildStationMap(Object.keys(countsByDevice));
  const byStation = new Map();
  for (const [deviceId, count] of Object.entries(countsByDevice)) {
    const stationName = stationMap[deviceId.toUpperCase()]?.station_name ?? 'Unknown';
    byStation.set(stationName, (byStation.get(stationName) ?? 0) + count);
  }
  const faultFrequencyByStation = [...byStation.entries()]
    .map(([stationName, count]) => ({ station_name: stationName, count }))
    .sort((a, b) => b.count - a.count);

  return success(res, {
    energy: d.energy ?? { total_wh: 0, prev_total_wh: 0, daily: [] },
    uptime: d.uptime ?? { avg_pct: null, prev_avg_pct: null, daily: [] },
    sessions: d.sessions ?? { daily_success_rate: [] },
    faults: d.faults ?? {},
    fault_frequency_by_station: faultFrequencyByStation,
  });
};

module.exports = { getPerformanceReport };
