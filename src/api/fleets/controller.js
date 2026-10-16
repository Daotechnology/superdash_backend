'use strict';

const { Fleet, FleetAsset } = require('../../models/fleet');
const { NotFoundError, ConflictError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { fetchAllTrackers } = require('../../services/trackerFeed');
const report = require('../../services/fleetChargeReport');
const { paginated } = require('../../utils/response');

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

// ── EV Charge Report ─────────────────────────────────────────────────────────
// Charges started from SuperDash for this fleet's vehicles — see
// services/fleetChargeReport.js for what is and isn't attributable to a fleet.

// GET /fleets/:id/charge-report/summary?period=&asset_id=&driver=&station_id=&status=
const getChargeReportSummary = async (req, res) => {
  const fleet = await Fleet.findById(req.params.id).lean();
  if (!fleet) throw new NotFoundError('Fleet not found');

  const all = await report.buildRows(fleet._id, req.query.period);
  return success(res, {
    period: req.query.period,
    ...report.summarise(report.applyFilters(all, req.query)),
    filters: await report.filterOptions(fleet._id, all),
  });
};

// GET /fleets/:id/charge-report?period=&asset_id=&driver=&station_id=&status=&page=&limit=
// format=csv returns every matching row (no paging) as a download.
const listChargeReport = async (req, res) => {
  const fleet = await Fleet.findById(req.params.id).lean();
  if (!fleet) throw new NotFoundError('Fleet not found');

  const rows = report.applyFilters(await report.buildRows(fleet._id, req.query.period), req.query);

  if (req.query.format === 'csv') {
    const name = `${fleet.name.replace(/[^A-Za-z0-9]+/g, '-')}-charge-report-${req.query.period}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(report.toCsv(rows));
  }

  const { page, limit } = req.query;
  return paginated(res, rows.slice((page - 1) * limit, page * limit), { page, limit, total: rows.length });
};

module.exports = {
  getChargeReportSummary, listChargeReport,
  listFleets,
  createFleet,
  getFleet,
  updateFleet,
  deleteFleet,
  listUnassignedAssets,
  assignAssets,
  unassignAsset,
};
