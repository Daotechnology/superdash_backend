'use strict';

const { callAggregator } = require('../utils/aggregatorClient');

// Raw tracker status vocabulary: moving/idle/offline/immobilized. locked is
// always false today (no remote-lock command exists), so "immobilized"
// never actually fires yet.
const deriveStatus = (t) => {
  if (t.locked) return 'immobilized';
  if (t.status !== 'online') return 'offline';
  return t.motion ? 'moving' : 'idle';
};

// Fetches every tracker from the aggregator, shaped to asset_id/asset_name/status.
// Shared by anything that needs to join tracker data onto a Fleet Asset by
// asset_id (== a tracker's device_id) — currently fleets/controller.js and
// services/assets.js.
const fetchAllTrackers = async () => {
  const d = await callAggregator('trackers', {});
  return (d.trackers ?? []).map((t) => ({
    asset_id: t.device_id ?? null,
    asset_name: t.device_name ?? null,
    status: deriveStatus(t),
    battery: t.battery_level ?? null,
    location:
      t.latitude != null && t.longitude != null
        ? { latitude: t.latitude, longitude: t.longitude }
        : null,
    last_seen: t.last_seen ?? null,
  }));
};

module.exports = { fetchAllTrackers, deriveStatus };
