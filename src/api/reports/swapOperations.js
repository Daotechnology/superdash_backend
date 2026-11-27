'use strict';

const { Station, Cabinet } = require('../../models/station');
const { stationScopeFilter } = require('../../middlewares/stationScope');
const { callAggregator } = require('../../utils/aggregatorClient');
const {
  windowFor, round, sum, metric, csvLine, ONLINE,
} = require('./common');

// Battery Swap Operations Report: swap volumes, outcomes, turnaround, cabinet
// uptime, faults and battery stock readiness across the swap stations the
// caller can see, for a period, each compared with the period before. All
// figures come from what the cabinets reported to the aggregator.

// Swap totals over a set of cabinet stats.
const totals = (stats) => {
  const completed = sum(stats, (s) => s.session_count);
  const failed = sum(stats, (s) => s.failed_count);
  const swaps = completed + failed;
  return {
    swaps,
    completed,
    failed,
    // Completed of every swap attempted.
    success_rate: swaps > 0 ? round((completed / swaps) * 100) : null,
    fault_rate: swaps > 0 ? round((failed / swaps) * 100) : null,
    // Cabinet alarms raised in the period.
    faults: sum(stats, (s) => s.faults),
    // Share of time connected, averaged over cabinets.
    uptime: stats.length ? round(sum(stats, (s) => s.uptime_pct) / stats.length) : null,
  };
};

// Batteries in a cabinet's slots right now. Ready = the cabinet reports the
// battery full and available to swap.
const stockOf = (slots) => {
  const withBattery = slots.filter((s) => s.status && s.status !== 'empty');
  const ready = slots.filter((s) => s.status === 'full');
  return {
    slots: slots.length,
    batteries: withBattery.length,
    ready: ready.length,
    charging: slots.filter((s) => s.status === 'charging').length,
    faulty: slots.filter((s) => s.status === 'fault').length,
    empty: slots.filter((s) => s.status === 'empty').length,
    // Ready batteries whose SOC the cabinet reports below 90%.
    ready_below_90_soc: ready.filter((s) => s.soc > 0 && s.soc < 90).length,
  };
};
const addStock = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + b[k]]));
const EMPTY_STOCK = { ...stockOf([]), cabinets_counted: 0 };
const readiness = (st) => (st.batteries > 0 ? round((st.ready / st.batteries) * 100) : null);

const buildSwapOperationsReport = async (req) => {
  const { period = 'today', from, to } = req.query;
  const w = windowFor(period, from, to);

  const stations = await Station.find({ ...stationScopeFilter(req), type: 'swap' })
    .select('name station_id').sort({ name: 1 }).lean();
  const cabinets = (await Cabinet.find({ station_id: { $in: stations.map((s) => s._id) } })
    .select('station_id cabinet_id name').lean()).filter((c) => c.cabinet_id);
  // A cabinet listed under two stations counts at each, but once in totals.
  const ids = [...new Set(cabinets.map((c) => c.cabinet_id))];

  const statsFor = async (since, until) => {
    if (!ids.length) return {};
    const d = await callAggregator('cabinet-stats', {
      cabinet_ids: ids.join(','), since: since.toISOString(), until: until.toISOString(),
    });
    return Object.fromEntries((d.cabinets ?? []).map((s) => [s.cabinet_id, s]));
  };
  const slotsOf = async (id) => {
    try {
      return (await callAggregator('cabinet-slots', { cabinet_id: id })).slots ?? [];
    } catch {
      return null; // unknown, not empty
    }
  };
  const [now, prev, trend, slotLists] = await Promise.all([
    statsFor(w.since, w.until),
    statsFor(w.prevSince, w.prevUntil),
    ids.length
      ? callAggregator('swap-trend', {
        cabinet_ids: ids.join(','),
        since: w.since.toISOString(),
        until: w.until.toISOString(),
        bucket: w.hourly ? 'hour' : 'day',
      })
      : { buckets: [] },
    Promise.all(ids.map(slotsOf)),
  ]);
  const slotsById = Object.fromEntries(ids.map((id, i) => [id, slotLists[i]]));
  const stockKnown = slotLists.every(Boolean);
  // Stock is what is in the cabinets now, so only cabinets online now count:
  // an offline cabinet's slots are its last report, not its contents.
  const stockFor = (cabIDs) => cabIDs
    .filter((id) => ONLINE.includes(now[id]?.status))
    .reduce((acc, id) => addStock(acc, { ...stockOf(slotsById[id] ?? []), cabinets_counted: 1 }), EMPTY_STOCK);

  // Uptime is measured over at most the last 7 days; a comparison window
  // older than that has no uptime to compare.
  const prevUptimeMeasurable = w.prevSince >= new Date(Date.now() - 7 * 864e5);

  const rows = stations.map((s) => {
    const mine = cabinets.filter((c) => String(c.station_id) === String(s._id));
    const cur = mine.map((c) => now[c.cabinet_id]).filter(Boolean);
    const t = totals(cur);
    const stock = stockFor(mine.map((c) => c.cabinet_id));
    return {
      station_id: String(s._id),
      station_code: s.station_id,
      name: s.name,
      // Cabinets connected right now, of the station's cabinets.
      active_cabinets: { online: cur.filter((st) => ONLINE.includes(st.status)).length, total: mine.length },
      swaps: t.swaps,
      completed: t.completed,
      failed: t.failed,
      success_rate: t.success_rate,
      // Failed swaps of every swap attempted.
      fault_rate: t.fault_rate,
      faults: t.faults,
      uptime: t.uptime,
      stock: stockKnown ? { ...stock, readiness_pct: readiness(stock) } : null,
    };
  }).sort((a, b) => b.swaps - a.swaps || a.name.localeCompare(b.name));

  const cur = totals(ids.map((id) => now[id]).filter(Boolean));
  const before = totals(ids.map((id) => prev[id]).filter(Boolean));
  const activeNow = rows.filter((r) => r.swaps > 0).length;
  const activeBefore = stations.filter((s) => cabinets
    .filter((c) => String(c.station_id) === String(s._id))
    .some((c) => (prev[c.cabinet_id]?.session_count ?? 0) + (prev[c.cabinet_id]?.failed_count ?? 0) > 0)).length;
  const uptimeSince = Object.values(now).map((s) => s.uptime_since).filter(Boolean).sort()[0] ?? null;

  const buckets = trend.buckets ?? [];
  const timed = sum(buckets, (b) => b.timed_swaps);
  const avgSwapSeconds = timed
    ? round(sum(buckets, (b) => (b.avg_swap_seconds ?? 0) * (b.timed_swaps ?? 0)) / timed)
    : null;
  const stock = stockFor(ids);

  const headline = {
    // Stations that swapped at least one battery in the period.
    active_swap_stations: {
      ...metric(activeNow, activeBefore, 'pct'),
      total: stations.length,
      online_now: rows.filter((r) => r.active_cabinets.online > 0).length,
    },
    // Share of time cabinets were connected, from uptime_since: the period,
    // clipped to the 7 days measurable.
    swap_cabinet_uptime_pct: {
      ...metric(cur.uptime, prevUptimeMeasurable ? before.uptime : null, 'pp'),
      uptime_since: uptimeSince,
    },
    total_swap_count: metric(cur.swaps, before.swaps, 'pct'),
    fault_count: metric(cur.faults, before.faults, 'pct'),
    session_success_rate_pct: metric(cur.success_rate, before.success_rate, 'pp'),
    // Mean order-to-finish time of completed swaps whose cabinet reports
    // one (Kingborh cabinets do; Jinpeng's do not).
    avg_swap_seconds: { value: avgSwapSeconds, swaps_measured: timed },
    // Batteries in the cabinets right now, over the cabinets_counted that
    // are online.
    stock_readiness: stockKnown ? { ...stock, readiness_pct: readiness(stock) } : null,
  };

  const outcomes = [
    { outcome: 'completed', sessions: cur.completed, share: cur.swaps ? round((cur.completed / cur.swaps) * 100) : null },
    { outcome: 'failed', sessions: cur.failed, share: cur.swaps ? round((cur.failed / cur.swaps) * 100) : null },
  ];

  const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const full = rows.filter((r) => r.active_cabinets.total > 0 && r.active_cabinets.online === r.active_cabinets.total);
  const summary = cur.swaps
    ? [
      `Battery swap operations handled ${fmt(cur.swaps)} swap${cur.swaps === 1 ? '' : 's'} across ${activeNow} active swap `
        + `station${activeNow === 1 ? '' : 's'}, with ${fmt(cur.faults)} cabinet fault${cur.faults === 1 ? '' : 's'} raised`
        + `${cur.success_rate != null ? ` and a ${cur.success_rate}% swap success rate` : ''}.`,
      [
        cur.uptime != null ? `Swap cabinets were connected ${cur.uptime}% of the time` : null,
        avgSwapSeconds != null ? `swaps took ${fmt(avgSwapSeconds)} seconds on average` : null,
        full.length ? `${full.map((r) => r.name).join(' and ')} had every cabinet online` : null,
      ].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) || null,
    ].filter(Boolean).map((x) => (x.endsWith('.') ? x : `${x}.`))
    : ['No battery swaps were recorded in this period.'];

  return {
    report: 'swap_operations',
    period,
    timezone: 'Africa/Lagos',
    from: w.since,
    to: w.until,
    compared_with: { label: w.compared, from: w.prevSince, to: w.prevUntil },
    headline,
    trend: {
      bucket: w.hourly ? 'hour' : 'day',
      // Swaps by when the cabinet reported them; uptime_pct is null for
      // buckets older than the 7 days measurable.
      points: buckets.map((b) => ({
        start: b.start,
        sessions: b.completed + b.failed,
        completed: b.completed,
        failed: b.failed,
        uptime_pct: b.uptime_pct,
        avg_swap_seconds: b.avg_swap_seconds,
      })),
    },
    stations: rows,
    outcomes,
    summary,
  };
};

const toCsv = (r) => {
  const h = r.headline;
  const m = (label, x) => csvLine([label, x.value, x.previous, x.change]);
  return [
    csvLine(['Battery Swap Operations Report', `${r.from.toISOString()} to ${r.to.toISOString()}`]),
    '',
    csvLine(['Metric', 'Value', `Previous (${r.compared_with.label})`, 'Change']),
    csvLine(['Active swap stations', `${h.active_swap_stations.value}/${h.active_swap_stations.total}`, h.active_swap_stations.previous, h.active_swap_stations.change]),
    m('Swap cabinet uptime (%)', h.swap_cabinet_uptime_pct),
    m('Total swap count', h.total_swap_count),
    m('Fault count', h.fault_count),
    m('Swap success rate (%)', h.session_success_rate_pct),
    csvLine(['Average swap time (s)', h.avg_swap_seconds.value]),
    '',
    csvLine(['Station', 'Active cabinets', 'Swaps', 'Completed', 'Failed', 'Fault rate (%)', 'Faults', 'Uptime (%)', 'Ready batteries', 'Batteries in cabinets']),
    ...r.stations.map((s) => csvLine([
      s.name, `${s.active_cabinets.online}/${s.active_cabinets.total}`, s.swaps, s.completed, s.failed,
      s.fault_rate, s.faults, s.uptime, s.stock?.ready, s.stock?.batteries,
    ])),
    '',
    csvLine(['Outcome', 'Swaps', 'Share (%)']),
    ...r.outcomes.map((o) => csvLine([o.outcome, o.sessions, o.share])),
  ].join('\n');
};

module.exports = { buildSwapOperationsReport, toCsv };
