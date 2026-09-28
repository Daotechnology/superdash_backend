'use strict';

const { success } = require('../../utils/response');
const { callAggregator } = require('../../utils/aggregatorClient');
const {
  ASSET_TYPES,
  ASSET_STATUSES,
  loadAllAssets,
  applyFilters,
  countBy,
  withPercentages,
} = require('../../services/assets');
const { RANGES, getActivitySeries, getComparisonBaseline } = require('../../services/assetSnapshot');

// Parses a repeatable/comma-separated query param into a validated list.
// Unknown values are dropped, and a param consisting only of unknown values
// yields an empty-but-present list so the filter still matches nothing —
// silently widening a bad filter to "everything" is how a dashboard ends up
// showing an operator data they filtered out on purpose.
const parseList = (raw, allowed) => {
  if (raw === undefined) return null;
  const values = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((v) => String(v).trim())
    .filter(Boolean);
  if (values.length === 0) return null;
  return values.filter((v) => allowed.includes(v));
};

const parseFilters = (query) => ({
  assetTypes: parseList(query.asset_type, ASSET_TYPES),
  statuses: parseList(query.status, ASSET_STATUSES),
  search: typeof query.search === 'string' ? query.search : null,
  range: RANGES[query.range] ? query.range : 'today',
});

// Only the fields a map marker needs. The full asset payload carries fleet
// and station detail that would multiply the response size across 500+
// assets for data the map never draws.
const markerExtras = (a) => {
  // Vehicles: fleet/driver detail, sourced live from the Fleet Asset module
  // and the vehicle's own GPS tracker — see services/assets.js.
  if (a.asset_type === 'three_wheeler' || a.asset_type === 'four_wheeler') {
    return {
      fleet_id: a.fleet_id,
      fleet_name: a.fleet_name,
      driver_name: a.driver_name,
      vehicle_name: a.vehicle_name,
      battery: a.battery,
    };
  }
  // Sites have no fleet/driver — just their own address detail.
  return { address: a.address, state: a.state };
};

const toMarker = (a) => ({
  asset_id: a.asset_id,
  asset_type: a.asset_type,
  name: a.name,
  status: a.status,
  latitude: a.latitude,
  longitude: a.longitude,
  last_seen: a.last_seen,
  ...markerExtras(a),
});

// GET /dashboard/assets — map markers.
//
// Filters: asset_type, status, search. Time range deliberately does NOT
// apply: a map pin is only meaningful at a current position, so markers
// always reflect live state (see GET /dashboard/overview for the historical
// series that range does drive).
//
// Assets without coordinates are excluded from `assets` but counted in
// `without_position`, so a fleet that looks short on the map has a visible
// explanation rather than silently missing vehicles.
const getDashboardAssets = async (req, res) => {
  const filters = parseFilters(req.query);
  const all = await loadAllAssets();
  const filtered = applyFilters(all, filters);

  const mappable = filtered.filter((a) => a.has_position);

  return success(res, {
    assets: mappable.map(toMarker),
    total: filtered.length,
    mapped: mappable.length,
    without_position: filtered.length - mappable.length,
    filters: {
      asset_type: filters.assetTypes,
      status: filters.statuses,
      search: filters.search,
    },
  });
};

// Builds the six stat cards. Deltas compare against a snapshot from ~24h
// ago; when none exists yet (the series only starts once the snapshot job
// has been running) the delta is null and `comparison_available` is false,
// rather than a fabricated figure measured against zero.
const buildSummary = (assets, byType, byStatus, baseline, alertCount) => {
  const delta = (current, key) =>
    baseline ? current - (baseline[key] ?? 0) : null;

  // three_wheelers/four_wheelers are real vehicle counts (tricycle/
  // four_wheeler Fleet Asset assignments — see services/assets.js), not
  // hardware. swap_stations/charging_stations are still sites, hence the
  // `source` tag distinguishing them from device counts.
  //
  // NOTE: the daily snapshot job stores these same field names — old rows
  // (pre-cutover) hold hardware counts, new rows hold vehicle counts. This
  // means `change_vs_yesterday`/the activity chart will show one
  // meaningless jump on the cutover date, then self-correct the day after
  // since every comparison is only against the prior day. Accepted
  // trade-off, not a bug.
  return {
    total_assets: { count: assets.length, change_vs_yesterday: delta(assets.length, 'total') },
    three_wheelers: { count: byType.three_wheeler, change_vs_yesterday: delta(byType.three_wheeler, 'three_wheeler') },
    four_wheelers: { count: byType.four_wheeler, change_vs_yesterday: delta(byType.four_wheeler, 'four_wheeler') },
    swap_stations: { count: byType.swap_station, source: 'sites', change_vs_yesterday: delta(byType.swap_station, 'swap_station') },
    charging_stations: { count: byType.charging_station, source: 'sites', change_vs_yesterday: delta(byType.charging_station, 'charging_station') },
    active_alerts: { count: alertCount, change_vs_yesterday: null },
    comparison_available: Boolean(baseline),
  };
};

// Recent alerts for the overview panel. Sourced from the aggregator's alarm
// feed; a failure here degrades to an empty list rather than failing the
// whole dashboard, since alerts are one panel among six.
const loadRecentAlerts = async (limit) => {
  try {
    const d = await callAggregator('alarms', { limit });
    const alarms = d.alarms ?? d.items ?? [];
    return alarms.slice(0, limit).map((a) => ({
      id: a.id ?? a._id ?? null,
      type: a.type ?? a.alarm_type ?? null,
      message: a.message ?? a.description ?? null,
      asset_id: a.device_id ?? a.cabinet_id ?? a.charge_point_id ?? null,
      occurred_at: a.occurred_at ?? a.created_at ?? null,
    }));
  } catch {
    return [];
  }
};

// GET /dashboard/overview — stat cards, both donuts, recent alerts, and the
// activity series.
//
// asset_type/status/search narrow the cards and donuts so they agree with
// whatever the map is showing. `range` drives only the activity series.
//
// The activity series is fleet-wide and unfiltered: it's read back from
// recorded snapshots, which store totals per asset type and can't be
// re-sliced by an arbitrary filter after the fact. `activity.filtered` is
// false to make that explicit rather than letting a caller assume the chart
// respects a filter it doesn't.
const getDashboardOverview = async (req, res) => {
  const filters = parseFilters(req.query);

  const [all, baseline, activity, alerts] = await Promise.all([
    loadAllAssets(),
    getComparisonBaseline(),
    getActivitySeries(filters.range),
    loadRecentAlerts(Number(req.query.alert_limit) || 5),
  ]);

  const filtered = applyFilters(all, filters);
  const byType = countBy(filtered, 'asset_type', ASSET_TYPES);
  const byStatus = countBy(filtered, 'status', ASSET_STATUSES);
  const total = filtered.length;

  return success(res, {
    summary: buildSummary(filtered, byType, byStatus, baseline, alerts.length),
    asset_status: {
      total,
      breakdown: withPercentages(byStatus, total),
    },
    assets_by_type: {
      total,
      breakdown: withPercentages(byType, total),
    },
    recent_alerts: alerts,
    activity: { ...activity, filtered: false },
    filters: {
      asset_type: filters.assetTypes,
      status: filters.statuses,
      search: filters.search,
      range: filters.range,
    },
  });
};

module.exports = { getDashboardOverview, getDashboardAssets };
