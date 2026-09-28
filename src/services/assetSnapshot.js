'use strict';

const { AssetSnapshot } = require('../models/assetSnapshot');
const { ASSET_TYPES, ASSET_STATUSES, loadAllAssets, countBy } = require('./assets');
const logger = require('../utils/logger');

// How often fleet-wide counts are sampled. 15 minutes gives four points per
// hour — enough shape for the "today" view without writing 1,440 rows a day
// per deployment. The 7d/30d views bucket these down to daily anyway.
const SNAPSHOT_INTERVAL_MS = 15 * 60 * 1000;

// Supported dashboard ranges. 'live' has no series — the chart is only
// meaningful over elapsed time, and a single instant isn't a curve.
const RANGES = {
  live: { hours: 0, bucket: null },
  today: { hours: 24, bucket: 'hour' },
  '7d': { hours: 24 * 7, bucket: 'day' },
  '30d': { hours: 24 * 30, bucket: 'day' },
};

// captureSnapshot samples current fleet-wide counts and stores one row.
// Failures are logged and swallowed: a missed sample leaves a gap in the
// chart, which is strictly better than an unhandled rejection taking down
// the process on a transient aggregator hiccup.
const captureSnapshot = async () => {
  try {
    const assets = await loadAllAssets();
    const byType = countBy(assets, 'asset_type', ASSET_TYPES);
    const byStatus = countBy(assets, 'status', ASSET_STATUSES);

    await AssetSnapshot.create({
      captured_at: new Date(),
      ...byType,
      ...byStatus,
      total: assets.length,
    });

    return true;
  } catch (err) {
    logger.warn({ err }, 'asset snapshot capture failed');
    return false;
  }
};

// startSnapshotJob begins periodic sampling and returns a stop function.
// Captures once immediately so a freshly deployed instance has a first data
// point rather than an empty chart for the first quarter hour.
const startSnapshotJob = () => {
  captureSnapshot();
  const timer = setInterval(captureSnapshot, SNAPSHOT_INTERVAL_MS);
  // Don't hold the event loop open on shutdown.
  if (typeof timer.unref === 'function') timer.unref();

  logger.info({ interval_ms: SNAPSHOT_INTERVAL_MS }, 'asset snapshot job started');
  return () => clearInterval(timer);
};

// bucketKey floors a timestamp to the start of its hour or day, in UTC.
const bucketKey = (date, bucket) => {
  const d = new Date(date);
  d.setUTCMinutes(0, 0, 0);
  if (bucket === 'day') d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
};

// getActivitySeries returns asset counts over time for a dashboard range.
//
// Each bucket reports the LAST sample within it, not an average: these are
// point-in-time inventory counts, and "how many assets existed at the end of
// that hour" is the meaningful reading. Averaging fleet size across a bucket
// would produce fractional vehicles.
//
// Returns only buckets that actually contain samples. A range extending
// before this feature shipped yields a shorter series rather than a run of
// zeroes, which would read as a fleet-wide outage that never happened.
const getActivitySeries = async (range) => {
  const spec = RANGES[range] ?? RANGES.today;
  if (!spec.bucket) return { range, bucket: null, points: [] };

  const since = new Date(Date.now() - spec.hours * 3600 * 1000);
  const snapshots = await AssetSnapshot.find({ captured_at: { $gte: since } })
    .sort({ captured_at: 1 })
    .lean();

  // Later samples overwrite earlier ones in the same bucket, leaving the
  // last reading per bucket once the walk completes.
  const buckets = new Map();
  for (const s of snapshots) {
    buckets.set(bucketKey(s.captured_at, spec.bucket), s);
  }

  const points = [...buckets.entries()].map(([timestamp, s]) => ({
    timestamp,
    three_wheeler: s.three_wheeler ?? 0,
    four_wheeler: s.four_wheeler ?? 0,
    swap_station: s.swap_station ?? 0,
    charging_station: s.charging_station ?? 0,
    total: s.total ?? 0,
  }));

  return { range, bucket: spec.bucket, points };
};

// getComparisonBaseline returns the snapshot closest to 24 hours ago, for
// the "+N vs yesterday" figures on the stat cards.
//
// Null when no snapshot that old exists yet — callers must render "no
// comparison available" rather than showing a delta against zero, which
// would claim the entire fleet appeared overnight.
const getComparisonBaseline = async () => {
  const target = new Date(Date.now() - 24 * 3600 * 1000);
  // Within a 2-hour window either side; beyond that it isn't "yesterday".
  const windowMs = 2 * 3600 * 1000;

  return AssetSnapshot.findOne({
    captured_at: { $gte: new Date(target - windowMs), $lte: new Date(+target + windowMs) },
  })
    .sort({ captured_at: -1 })
    .lean();
};

module.exports = {
  RANGES,
  SNAPSHOT_INTERVAL_MS,
  captureSnapshot,
  startSnapshotJob,
  getActivitySeries,
  getComparisonBaseline,
};
