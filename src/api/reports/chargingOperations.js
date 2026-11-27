'use strict';

const { Station, ChargeBox } = require('../../models/station');
const { stationScopeFilter } = require('../../middlewares/stationScope');
const { callAggregator } = require('../../utils/aggregatorClient');
const {
  windowFor, round, sum, metric, csvLine, ONLINE,
} = require('./common');

// Charging Operations Report: charge sessions, energy, utilisation, faults
// and uptime across the charge stations the caller can see, for a period,
// each compared with the period before it. All figures come from the
// aggregator's records of what the chargers reported; none are estimated.

// Totals over a set of charge box stats.
const totals = (stats) => {
  const sessions = sum(stats, (s) => s.session_count);
  const incomplete = sum(stats, (s) => s.incomplete_count);
  const failed = sum(stats, (s) => s.failed_count);
  const abnormal = sum(stats, (s) => s.abnormal_count);
  const finished = sessions - incomplete;
  const energyKwh = sum(stats, (s) => s.energy_wh) / 1000;
  return {
    sessions,
    energy_kwh: round(energyKwh, 2),
    // Ended normally having delivered energy, of every session that ended.
    success_rate: finished > 0 ? round(((finished - failed - abnormal) / finished) * 100) : null,
    // Failed (no energy) or cut short, of every session that ended.
    fault_rate: finished > 0 ? round(((failed + abnormal) / finished) * 100) : null,
    avg_kwh_per_session: sessions > 0 ? round(energyKwh / sessions, 2) : null,
    // Time spent charging ÷ time in the period, averaged over chargers.
    utilization: stats.length ? round(sum(stats, (s) => s.utilization_pct) / stats.length) : null,
    // Charger alarms raised in the period.
    faults: sum(stats, (s) => s.faults),
    uptime: stats.length ? round(sum(stats, (s) => s.uptime_pct) / stats.length) : null,
  };
};

const buildChargingOperationsReport = async (req) => {
  const { period = 'today', from, to } = req.query;
  const w = windowFor(period, from, to);

  const stations = await Station.find({ ...stationScopeFilter(req), type: 'charge' })
    .select('name station_id location').sort({ name: 1 }).lean();
  const boxes = await ChargeBox.find({ station_id: { $in: stations.map((s) => s._id) } })
    .select('station_id chargebox_id').lean();
  const ids = [...new Set(boxes.map((b) => b.chargebox_id))];

  const statsFor = async (since, until) => {
    if (!ids.length) return {};
    const d = await callAggregator('chargebox-stats', {
      chargebox_ids: ids.join(','), since: since.toISOString(), until: until.toISOString(),
    });
    return Object.fromEntries((d.chargeboxes ?? []).map((s) => [s.chargebox_id, s]));
  };
  const [now, prev, trend] = await Promise.all([
    statsFor(w.since, w.until),
    statsFor(w.prevSince, w.prevUntil),
    ids.length
      ? callAggregator('charge-trend', {
        chargebox_ids: ids.join(','),
        since: w.since.toISOString(),
        until: w.until.toISOString(),
        bucket: w.hourly ? 'hour' : 'day',
      })
      : { buckets: [] },
  ]);

  const statsOf = (map, sid) => boxes
    .filter((b) => String(b.station_id) === sid)
    .map((b) => map[b.chargebox_id])
    .filter(Boolean);

  const rows = stations.map((s) => {
    const sid = String(s._id);
    const cur = statsOf(now, sid);
    const t = totals(cur);
    return {
      station_id: sid,
      station_code: s.station_id,
      name: s.name,
      // Chargers connected right now, of the station's chargers.
      active_chargers: { online: cur.filter((st) => ONLINE.includes(st.status)).length, total: cur.length },
      sessions: t.sessions,
      energy_kwh: t.energy_kwh,
      avg_kwh_per_session: t.avg_kwh_per_session,
      faults: t.faults,
      fault_rate: t.fault_rate,
      success_rate: t.success_rate,
      utilization: t.utilization,
      uptime: t.uptime,
    };
  }).sort((a, b) => b.energy_kwh - a.energy_kwh || a.name.localeCompare(b.name));

  const all = Object.values(now);
  const allPrev = Object.values(prev);
  const cur = totals(all);
  const before = totals(allPrev);
  const activeNow = rows.filter((r) => r.sessions > 0).length;
  const activeBefore = stations.filter((s) => statsOf(prev, String(s._id)).some((st) => st.session_count > 0)).length;
  const uptimeSince = all.map((s) => s.uptime_since).filter(Boolean).sort()[0] ?? null;

  const headline = {
    // Stations that charged at least one vehicle in the period.
    active_charging_stations: {
      ...metric(activeNow, activeBefore, 'pct'),
      total: stations.length,
      online_now: rows.filter((r) => r.active_chargers.online > 0).length,
    },
    total_energy_kwh: metric(cur.energy_kwh, before.energy_kwh, 'pct'),
    total_sessions: metric(cur.sessions, before.sessions, 'pct'),
    charger_utilization_pct: metric(cur.utilization, before.utilization, 'pp'),
    fault_count: metric(cur.faults, before.faults, 'pct'),
    session_success_rate_pct: metric(cur.success_rate, before.success_rate, 'pp'),
    // Share of time chargers were connected (downtime = 100 − this), from
    // uptime_since: the period, clipped to the 7 days measurable.
    charger_uptime_pct: { value: cur.uptime, uptime_since: uptimeSince },
    avg_kwh_per_session: cur.avg_kwh_per_session,
  };

  const top = rows.filter((r) => r.energy_kwh > 0).slice(0, 2);
  const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const summary = cur.sessions
    ? [
      `Charging network operations dispensed ${fmt(cur.energy_kwh)} kWh across ${fmt(cur.sessions)} charging sessions`
        + `${cur.success_rate != null ? `, achieving a ${cur.success_rate}% session success rate` : ''}`
        + `${cur.utilization != null ? ` and ${cur.utilization}% average charger utilisation` : ''}.`,
      `Energy averaged ${fmt(cur.avg_kwh_per_session)} kWh per session`
        + `${top.length ? `, led by ${top.map((r) => `${r.name} (${fmt(r.energy_kwh)} kWh)`).join(' and ')}` : ''}.`,
    ]
    : ['No charging sessions ended in this period.'];

  return {
    report: 'charging_operations',
    period,
    timezone: 'Africa/Lagos',
    from: w.since,
    to: w.until,
    compared_with: { label: w.compared, from: w.prevSince, to: w.prevUntil },
    headline,
    trend: {
      bucket: w.hourly ? 'hour' : 'day',
      // By when sessions ended; sessions still charging are not in yet.
      points: (trend.buckets ?? []).map((b) => ({
        start: b.start,
        sessions: b.sessions,
        energy_kwh: round(b.energy_wh / 1000, 2),
        failed: b.failed + b.abnormal,
      })),
    },
    stations: rows,
    summary,
  };
};

// The station table and headline figures as CSV, for Export CSV.
const toCsv = (r) => {
  const line = csvLine;
  const h = r.headline;
  return [
    line(['Charging Operations Report', `${r.from.toISOString()} to ${r.to.toISOString()}`]),
    '',
    line(['Metric', 'Value', `Previous (${r.compared_with.label})`, 'Change']),
    line(['Active charging stations', `${h.active_charging_stations.value}/${h.active_charging_stations.total}`, h.active_charging_stations.previous, h.active_charging_stations.change]),
    line(['Total energy dispensed (kWh)', h.total_energy_kwh.value, h.total_energy_kwh.previous, h.total_energy_kwh.change]),
    line(['Total charging sessions', h.total_sessions.value, h.total_sessions.previous, h.total_sessions.change]),
    line(['Charger utilisation (%)', h.charger_utilization_pct.value, h.charger_utilization_pct.previous, h.charger_utilization_pct.change]),
    line(['Fault count', h.fault_count.value, h.fault_count.previous, h.fault_count.change]),
    line(['Session success rate (%)', h.session_success_rate_pct.value, h.session_success_rate_pct.previous, h.session_success_rate_pct.change]),
    '',
    line(['Station', 'Active chargers', 'Sessions', 'Energy dispensed (kWh)', 'Avg kWh/session', 'Faults', 'Fault rate (%)', 'Success rate (%)', 'Utilisation (%)', 'Uptime (%)']),
    ...r.stations.map((s) => line([
      s.name, `${s.active_chargers.online}/${s.active_chargers.total}`, s.sessions, s.energy_kwh,
      s.avg_kwh_per_session, s.faults, s.fault_rate, s.success_rate, s.utilization, s.uptime,
    ])),
  ].join('\n');
};

module.exports = { buildChargingOperationsReport, toCsv };
