'use strict';

const axios = require('axios');
const config = require('../../config');
const { Fleet, FleetAsset } = require('../../models/fleet');
const { NotFoundError, ConflictError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');

const callAggregator = async (path, params) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 12000,
  });
  return (data ?? {}).data ?? {};
};

// Mirrors trackers/controller.js's deriveStatus — locked is always false today
// (no remote-lock command exists), so "immobilized" never fires yet.
const deriveStatus = (t) => {
  if (t.locked) return 'immobilized';
  if (t.status !== 'online') return 'offline';
  return t.motion ? 'moving' : 'idle';
};

// Fetches every tracker from the aggregator, shaped to asset_id/asset_name/status.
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

// ── Fleets ───────────────────────────────────────────────────────────────────

const listFleets = async (req, res) => {
  const { search } = req.query;
  const filter = {};
  if (search) filter.name = { $regex: search, $options: 'i' };

  const fleets = await Fleet.find(filter).sort({ createdAt: -1 }).lean();
  const ids = fleets.map((f) => f._id);

  const counts = await FleetAsset.aggregate([
    { $match: { fleet_id: { $in: ids } } },
    { $group: { _id: '$fleet_id', count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map((c) => [c._id.toString(), c.count]));

  const data = fleets.map((f) => ({
    ...f,
    asset_count: countMap[f._id.toString()] ?? 0,
  }));

  return success(res, data);
};

const createFleet = async (req, res) => {
  const fleet = await Fleet.create(req.body);
  return created(res, fleet, 'Fleet created');
};

const getFleet = async (req, res) => {
  const fleet = await Fleet.findById(req.params.id).lean();
  if (!fleet) throw new NotFoundError('Fleet not found');

  const assetDocs = await FleetAsset.find({ fleet_id: fleet._id }).lean();
  const metaByAssetId = Object.fromEntries(assetDocs.map((a) => [a.asset_id, a]));
  const assetIdSet = new Set(assetDocs.map((a) => a.asset_id));

  const emptySummary = { total_assets: 0, moving: 0, idle: 0, offline: 0, immobilized: 0 };
  if (assetIdSet.size === 0) {
    return success(res, { ...fleet, summary: emptySummary, assets: [] });
  }

  const allTrackers = await fetchAllTrackers();
  const assets = allTrackers
    .filter((t) => assetIdSet.has(t.asset_id))
    .map((t) => {
      const meta = metaByAssetId[t.asset_id] ?? {};
      return {
        ...t,
        custom_name: meta.asset_name ?? null,
        driver_name: meta.driver_name ?? null,
        vehicle_name: meta.vehicle_name ?? null,
        internal_asset_id: meta.internal_asset_id ?? null,
      };
    });

  const summary = assets.reduce(
    (acc, a) => {
      acc.total_assets += 1;
      acc[a.status] = (acc[a.status] ?? 0) + 1;
      return acc;
    },
    { ...emptySummary },
  );

  return success(res, { ...fleet, summary, assets });
};

const updateFleet = async (req, res) => {
  const fleet = await Fleet.findByIdAndUpdate(req.params.id, req.body, { new: true });
  if (!fleet) throw new NotFoundError('Fleet not found');
  return success(res, fleet, 'Fleet updated');
};

const deleteFleet = async (req, res) => {
  const fleet = await Fleet.findById(req.params.id);
  if (!fleet) throw new NotFoundError('Fleet not found');

  const assetCount = await FleetAsset.countDocuments({ fleet_id: fleet._id });
  if (assetCount > 0) {
    throw new ConflictError('Cannot delete a fleet that still has assets assigned to it');
  }

  await fleet.deleteOne();
  return noContent(res);
};

// ── Asset assignment ────────────────────────────────────────────────────────

// GET /fleets/unassigned-assets?search= — all tracker assets with no fleet.
const listUnassignedAssets = async (req, res) => {
  const { search } = req.query;

  const [allTrackers, assignedDocs] = await Promise.all([
    fetchAllTrackers(),
    FleetAsset.find({ fleet_id: { $ne: null } }).distinct('asset_id'),
  ]);
  const assignedSet = new Set(assignedDocs);

  let assets = allTrackers.filter((t) => t.asset_id && !assignedSet.has(t.asset_id));

  if (search) {
    const term = search.toLowerCase();
    assets = assets.filter((a) => (a.asset_name ?? '').toLowerCase().includes(term));
  }

  return success(res, { assets, total: assets.length });
};

const assignAssets = async (req, res) => {
  const fleet = await Fleet.findById(req.params.id);
  if (!fleet) throw new NotFoundError('Fleet not found');

  const { asset_ids: assetIds } = req.body;

  const existing = await FleetAsset.find({ asset_id: { $in: assetIds } }).lean();
  const conflicting = existing.filter(
    (a) => a.fleet_id && a.fleet_id.toString() !== fleet._id.toString(),
  );
  if (conflicting.length) {
    throw new ConflictError(
      `Already assigned to another fleet: ${conflicting.map((c) => c.asset_id).join(', ')}`,
    );
  }

  await Promise.all(
    assetIds.map((assetId) =>
      FleetAsset.findOneAndUpdate(
        { asset_id: assetId },
        { fleet_id: fleet._id },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      )),
  );

  return success(res, { assigned: assetIds.length }, 'Assets assigned');
};

const unassignAsset = async (req, res) => {
  const doc = await FleetAsset.findOne({
    asset_id: req.params.assetId,
    fleet_id: req.params.id,
  });
  if (!doc) throw new NotFoundError('Asset not found in this fleet');

  doc.fleet_id = null;
  await doc.save();

  return noContent(res);
};

module.exports = {
  listFleets,
  createFleet,
  getFleet,
  updateFleet,
  deleteFleet,
  listUnassignedAssets,
  assignAssets,
  unassignAsset,
};
