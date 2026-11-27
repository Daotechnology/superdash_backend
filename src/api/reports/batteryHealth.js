'use strict';

const { KingborhBattery } = require('../../models/battery');
const { fetchAllBatteries } = require('../../services/batteryFleet');
const { callAggregator } = require('../../utils/aggregatorClient');
const {
  windowFor, round, csvLine,
} = require('./common');

// Battery Health and Inventory Report: every battery we know of, live SOC,
// state of health and the replacement watchlist, by OEM.
//
// Where it comes from:
//   - batteries the aggregator tracks (their own BMS, GPS and cabinet
//     reports; see services/batteryFleet.js), and
//   - Kingborh batteries in the old Kingborh table (last written May 2026)
//     that have not been seen since — counted in the inventory as "not seen
//     since", never as online, with no SOH.
//
// SOH is only what a battery's BMS reports. Kingborh batteries report none,
// and 0 means the BMS does not know: both count as "not reported" and are
// left out of averages, the distribution's percentage bands and the
// replacement count, which each say how many batteries they cover.

const REPLACE_BELOW = 70; // SOH % at which a pack is due for replacement
const OEM_LABELS = { jinpeng: 'Jinpeng', kingborh: 'Kingbo' };
const BANDS = [
  { key: 'optimal', label: '90–100% Optimal', min: 90, max: Infinity },
  { key: 'healthy', label: '80–89% Healthy', min: 80, max: 90 },
  { key: 'fair', label: '70–79% Fair', min: 70, max: 80 },
  { key: 'degraded', label: '50–69% Degraded', min: 50, max: 70 },
  { key: 'critical', label: '<50% Critical', min: -Infinity, max: 50 },
];

const sohOf = (b) => (b.soh != null && b.soh > 0 ? b.soh : null);
const mean = (xs) => (xs.length ? round(xs.reduce((a, x) => a + x, 0) / xs.length) : null);

// Figures over a set of batteries.
const figures = (bs) => {
  const sohs = bs.map(sohOf).filter((x) => x != null);
  const online = bs.filter((b) => b.online).length;
  return {
    total: bs.length,
    online,
    offline: bs.length - online,
    online_pct: bs.length ? round((online / bs.length) * 100) : null,
    soh_reported: sohs.length,
    soh_not_reported: bs.length - sohs.length,
    avg_soh: mean(sohs),
    replace: sohs.filter((x) => x < REPLACE_BELOW).length,
    avg_soc: mean(bs.map((b) => b.soc).filter((x) => x != null)),
  };
};

const buildBatteryHealthReport = async (req) => {
  const { period = 'today', from, to } = req.query;
  const w = windowFor(period, from, to);

  const [live, legacy, baseline] = await Promise.all([
    fetchAllBatteries(),
    KingborhBattery.find().select('batteryId lastUpdate soc cabinetId slotNo').lean(),
    callAggregator('battery-soh-baseline', { since: w.since.toISOString() })
      .catch(() => null),
  ]);

  const liveIds = new Set(live.map((b) => b.battery_id));
  const batteries = [
    ...live.map((b) => ({
      battery_id: b.battery_id,
      oem: b.oem ?? 'unknown',
      soh: b.soh,
      soc: b.soc,
      cycles: b.cycles ?? null,
      online: b.online,
      last_seen: b.last_seen_at,
      cabinet_id: b.in_cabinet ? b.cabinet_id : null,
      slot_no: b.in_cabinet ? b.slot_no : null,
      source: 'live',
    })),
    // Known only from the old table: not seen since tracking began.
    ...legacy.filter((k) => k.batteryId && !liveIds.has(k.batteryId)).map((k) => ({
      battery_id: k.batteryId,
      oem: 'kingborh',
      soh: null,
      soc: null,
      cycles: null,
      online: false,
      last_seen: k.lastUpdate,
      cabinet_id: null,
      slot_no: null,
      source: 'legacy',
    })),
  ];

  const oems = [...new Set(batteries.map((b) => b.oem))].sort();
  const byOem = (o) => batteries.filter((b) => b.oem === o);
  const all = figures(batteries);

  // SOH change over the period, over batteries with SOH at both ends.
  let sohChange = null;
  if (baseline?.soh) {
    const pairs = batteries
      .filter((b) => sohOf(b) != null && baseline.soh[b.battery_id] > 0)
      .map((b) => [baseline.soh[b.battery_id], sohOf(b)]);
    const startsBeforeHistory = !baseline.history_since || new Date(baseline.history_since) > w.since;
    sohChange = {
      from: mean(pairs.map(([a]) => a)),
      to: mean(pairs.map(([, b]) => b)),
      change: pairs.length ? round(mean(pairs.map(([, b]) => b)) - mean(pairs.map(([a]) => a))) : null,
      batteries: pairs.length,
      // History begins after the period starts: the change covers less.
      history_since: baseline.history_since ?? null,
      partial: startsBeforeHistory,
    };
  }

  const reported = batteries.filter((b) => sohOf(b) != null);
  const distribution = [
    ...BANDS.map((band) => ({
      band: band.key,
      label: band.label,
      count: reported.filter((b) => sohOf(b) >= band.min && sohOf(b) < band.max).length,
    })),
    { band: 'not_reported', label: 'Not reported', count: batteries.length - reported.length },
  ];

  const oemRows = oems.map((o) => {
    const bs = byOem(o);
    return {
      oem: o,
      label: OEM_LABELS[o] ?? o,
      ...figures(bs),
      not_seen_since_tracking: bs.filter((b) => b.source === 'legacy').length,
    };
  });

  const watchlist = reported
    .filter((b) => sohOf(b) < REPLACE_BELOW)
    .sort((a, b) => sohOf(a) - sohOf(b) || a.battery_id.localeCompare(b.battery_id))
    .map((b) => ({
      battery_id: b.battery_id,
      oem: b.oem,
      oem_label: OEM_LABELS[b.oem] ?? b.oem,
      soh: sohOf(b),
      soc: b.soc,
      cycles: b.cycles,
      online: b.online,
      last_seen: b.last_seen,
      cabinet_id: b.cabinet_id,
      slot_no: b.slot_no,
    }));

  const seenInPeriod = batteries.filter((b) => b.last_seen && new Date(b.last_seen) >= w.since
    && new Date(b.last_seen) <= w.until).length;

  const fmt = (n) => Number(n).toLocaleString('en-US');
  const oemText = oemRows.map((r) => `${r.label} (${fmt(r.total)} packs)`).join(' and ');
  const notReported = oemRows.filter((r) => r.soh_not_reported > 0);
  const summary = [
    `Fleet-wide battery diagnostics cover ${fmt(all.total)} registered packs across ${oemText}`
      + `${all.avg_soh != null ? `, with a fleet average State of Health (SoH) of ${all.avg_soh}% over the ${fmt(all.soh_reported)} packs that report it` : ''}`
      + ` and ${all.online_pct}% online now.`,
    all.replace
      ? `${fmt(all.replace)} battery pack${all.replace === 1 ? ' has' : 's have'} fallen below the ${REPLACE_BELOW}% SoH threshold and ${all.replace === 1 ? 'is' : 'are'} due for replacement.`
      : `No reporting pack is below the ${REPLACE_BELOW}% SoH threshold.`,
    notReported.length
      ? `${notReported.map((r) => `${fmt(r.soh_not_reported)} ${r.label}`).join(' and ')} pack${notReported.reduce((a, r) => a + r.soh_not_reported, 0) === 1 ? ' does' : 's do'} not report SoH and ${notReported.reduce((a, r) => a + r.soh_not_reported, 0) === 1 ? 'is' : 'are'} not in these figures.`
      : null,
  ].filter(Boolean);

  return {
    report: 'battery_health',
    period,
    timezone: 'Africa/Lagos',
    from: w.since,
    to: w.until,
    // Inventory, SoH and connectivity are as of now; the period sets
    // seen_in_period and soh_change.
    as_of: new Date(),
    replace_below_soh: REPLACE_BELOW,
    headline: {
      total_batteries: {
        value: all.total,
        by_oem: Object.fromEntries(oemRows.map((r) => [r.oem, r.total])),
        not_seen_since_tracking: oemRows.reduce((a, r) => a + r.not_seen_since_tracking, 0),
      },
      fleet_avg_soh: {
        value: all.avg_soh,
        batteries_reporting: all.soh_reported,
        not_reported: all.soh_not_reported,
        below_replace_threshold: all.replace,
      },
      online_connectivity: {
        value: all.online,
        online_pct: all.online_pct,
        offline: all.offline,
      },
      fleet_avg_soc: all.avg_soc,
      seen_in_period: seenInPeriod,
      soh_change: sohChange,
    },
    distribution,
    oem_comparison: {
      rows: oemRows,
      total: { label: 'Total Fleet', ...all, not_seen_since_tracking: oemRows.reduce((a, r) => a + r.not_seen_since_tracking, 0) },
    },
    watchlist,
    summary,
  };
};

const toCsv = (r) => {
  const h = r.headline;
  return [
    csvLine(['Battery Health and Inventory Report', `as of ${r.as_of.toISOString()}`]),
    '',
    csvLine(['Total batteries', h.total_batteries.value]),
    csvLine(['Fleet average SoH (%)', h.fleet_avg_soh.value, `over ${h.fleet_avg_soh.batteries_reporting} reporting`]),
    csvLine([`Below ${r.replace_below_soh}% SoH`, h.fleet_avg_soh.below_replace_threshold]),
    csvLine(['Online now', h.online_connectivity.value, `${h.online_connectivity.online_pct}%`]),
    '',
    csvLine(['SoH band', 'Batteries']),
    ...r.distribution.map((d) => csvLine([d.label, d.count])),
    '',
    csvLine(['OEM', 'Total packs', 'Online %', 'Avg SoH', `Replace (<${r.replace_below_soh}%)`, 'SoH not reported', 'Not seen since tracking began']),
    ...[...r.oem_comparison.rows, r.oem_comparison.total].map((o) => csvLine([
      o.label, o.total, o.online_pct, o.avg_soh, o.replace, o.soh_not_reported, o.not_seen_since_tracking,
    ])),
    '',
    csvLine(['Battery ID', 'OEM', 'SoH (%)', 'SoC (%)', 'Cycles', 'Online', 'Last seen']),
    ...r.watchlist.map((b) => csvLine([
      b.battery_id, b.oem_label, b.soh, b.soc, b.cycles, b.online ? 'yes' : 'no',
      b.last_seen ? new Date(b.last_seen).toISOString() : '',
    ])),
  ].join('\n');
};

module.exports = { buildBatteryHealthReport, toCsv };
