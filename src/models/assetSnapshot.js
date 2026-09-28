'use strict';

const mongoose = require('mongoose');

// One row per periodic sampling of fleet-wide asset counts, written by
// services/assetSnapshot.js. The dashboard's activity chart plots these.
//
// Why a snapshot table at all: nothing in this stack records historical
// counts. The aggregator exposes current state and per-device history, but
// no fleet-wide totals over time, so an hourly/daily series had to either be
// fanned out across 500+ devices on every dashboard load or recorded as it
// happens. This is the recording side — cheap to write, trivial to query,
// and it means the chart costs one indexed range scan instead of hundreds of
// upstream calls.
//
// Consequence worth knowing: the series only covers the period since this
// shipped. Requests for a range that predates the first snapshot return the
// points that exist, not a padded or invented curve.
const assetSnapshotSchema = new mongoose.Schema(
  {
    // Sample instant, floored to the minute the job ran.
    captured_at: { type: Date, required: true },

    // Counts by asset type at that instant. Keys mirror the asset_type
    // values the dashboard endpoints return, so the series and the live
    // payload can't drift apart.
    // three_wheeler/four_wheeler are real vehicle counts (Fleet Asset
    // assignments by fleet type — see services/assets.js). Rows captured
    // before that change hold the old hardware (swap-cabinet/charger)
    // counts under these same field names: a "vs yesterday" comparison or
    // activity-chart point spanning that cutover date will show one
    // meaningless jump, then self-correct the day after since every
    // comparison is only against the immediately prior day.
    three_wheeler: { type: Number, default: 0 },
    four_wheeler: { type: Number, default: 0 },
    swap_station: { type: Number, default: 0 },
    charging_station: { type: Number, default: 0 },

    // Status split across every asset type, for "vs previous period" deltas.
    active: { type: Number, default: 0 },
    idle: { type: Number, default: 0 },
    offline: { type: Number, default: 0 },
    maintenance: { type: Number, default: 0 },

    total: { type: Number, default: 0 },
  },
  { timestamps: false },
);

assetSnapshotSchema.index({ captured_at: -1 });

// Snapshots are operational chart data, not business records. 90 days covers
// the longest range the dashboard offers (30d) with room for comparison
// against the preceding period.
assetSnapshotSchema.index({ captured_at: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

const AssetSnapshot = mongoose.model('AssetSnapshot', assetSnapshotSchema);

module.exports = { AssetSnapshot };
