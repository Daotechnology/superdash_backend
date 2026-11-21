'use strict';

const axios = require('axios');
const config = require('../../config');
const {
  Geofence, GeofenceAsset, BreachEvent,
} = require('../../models/geofence');
const { Notification } = require('../../models/notification');
const { FleetAsset } = require('../../models/fleet');
const { geofencePositions } = require('../../services/batteryFleet');
const logger = require('../../utils/logger');
const { NotFoundError, ConflictError } = require('../../utils/errors');
const {
  success, created, noContent, paginated,
} = require('../../utils/response');

const callAggregator = async (path, params) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 12000,
  });
  return (data ?? {}).data ?? {};
};

const callAggregatorPost = async (path) => {
  const { data } = await axios.post(`${config.aggregator.baseUrl}/api/v1/${path}`, null, {
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 12000,
  });
  return data ?? {};
};

// Mirrors trackers/controller.js's deriveStatus.
const deriveTrackerStatus = (t) => {
  if (t.locked) return 'immobilized';
  if (t.status !== 'online') return 'offline';
  return t.motion ? 'moving' : 'idle';
};

const fetchAllTrackers = async () => {
  const d = await callAggregator('trackers', {});
  return (d.trackers ?? []).map((t) => ({
    asset_id: t.device_id ?? null,
    asset_name: t.device_name ?? null,
    status: deriveTrackerStatus(t),
    location:
      t.latitude != null && t.longitude != null
        ? { latitude: t.latitude, longitude: t.longitude }
        : null,
  }));
};

const EARTH_RADIUS_KM = 6371;
const haversineKm = (lat1, lng1, lat2, lng2) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Where one asset stands relative to one zone, given its live tracker point
// (null if the tracker has never reported a position, or is offline).
const computeStatus = (zone, point) => {
  if (!point) return 'unknown';
  const distanceKm = haversineKm(zone.center_lat, zone.center_lng, point.latitude, point.longitude);
  return distanceKm <= zone.radius_km ? 'inside' : 'outside';
};

// operational zones want assets INSIDE (outside/unknown = violation);
// restricted zones want assets OUTSIDE (only a confirmed "inside" counts as
// a violation — "unknown" isn't treated as an intrusion since we can't
// confirm one). "both" zones have no wrong side at all — every crossing is
// notification-worthy, not just one direction — so they're never a
// "violation" in this single-bad-state sense; see checkBreaches, which
// detects "both" transitions by comparing status directly instead.
const isViolation = (zoneType, status) => {
  if (zoneType === 'operational') return status !== 'inside';
  if (zoneType === 'restricted') return status === 'inside';
  return false; // 'both'
};

const breachTypeFor = (zoneType, status) => {
  if (status === 'unknown') return 'location_unknown';
  if (zoneType === 'operational') return 'left_operational_zone';
  if (zoneType === 'restricted') return 'entered_restricted_zone';
  return status === 'inside' ? 'entered_zone' : 'left_zone'; // 'both'
};

// Every tracker and battery position, keyed by asset_id — shared by every
// handler below that needs live positions for one or more zones' assigned
// assets. Batteries are assets too (assigned by battery ID); trackers win on
// the unlikely clash of IDs. batteriesOk is false when the battery feed could
// not be read, so its batteries are missing rather than truly unlocated.
const loadPositions = async () => {
  const [trackers, batteries] = await Promise.all([
    fetchAllTrackers(),
    geofencePositions().catch((err) => {
      logger.warn({ err: err.message }, 'geofences: battery positions unavailable');
      return null;
    }),
  ]);
  return {
    byAssetId: Object.fromEntries([...(batteries ?? []), ...trackers].map((t) => [t.asset_id, t])),
    batteriesOk: batteries !== null,
  };
};

const buildStatusIndex = async () => (await loadPositions()).byAssetId;

// ── Zones ────────────────────────────────────────────────────────────────────

const listGeofences = async (req, res) => {
  const { search, type } = req.query;
  const filter = {};
  if (search) filter.name = { $regex: search, $options: 'i' };
  if (type) filter.type = type;

  const zones = await Geofence.find(filter).sort({ createdAt: -1 }).lean();
  const ids = zones.map((z) => z._id);

  const counts = await GeofenceAsset.aggregate([
    { $match: { geofence_id: { $in: ids } } },
    { $group: { _id: '$geofence_id', count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map((c) => [c._id.toString(), c.count]));

  const data = zones.map((z) => ({ ...z, asset_count: countMap[z._id.toString()] ?? 0 }));
  return success(res, data);
};

const createGeofence = async (req, res) => {
  const zone = await Geofence.create(req.body);
  return created(res, zone, 'Geofence created');
};

// Live per-asset status for every asset assigned to one zone — shared by
// getGeofence (embedded in the full zone payload) and listZoneAssets (its own
// endpoint, for callers that just want the asset table without re-fetching
// zone metadata/on_breach config on every poll).
const buildZoneAssets = async (zone) => {
  const assignments = await GeofenceAsset.find({ geofence_id: zone._id }).lean();
  const trackerByAssetId = await buildStatusIndex();
  const assetIds = assignments.map((a) => a.asset_id);
  const metaDocs = await FleetAsset.find({ asset_id: { $in: assetIds } }).lean();
  const metaByAssetId = Object.fromEntries(metaDocs.map((m) => [m.asset_id, m]));

  return assignments.map((a) => {
    const tracker = trackerByAssetId[a.asset_id] ?? null;
    const status = computeStatus(zone, tracker?.location ?? null);
    const meta = metaByAssetId[a.asset_id] ?? {};
    return {
      asset_id: a.asset_id,
      asset_name: tracker?.asset_name ?? null,
      custom_name: meta.asset_name ?? null,
      driver_name: meta.driver_name ?? null,
      status,
      violation: isViolation(zone.type, status),
    };
  });
};

const getGeofence = async (req, res) => {
  const zone = await Geofence.findById(req.params.id).lean();
  if (!zone) throw new NotFoundError('Geofence not found');

  const assets = await buildZoneAssets(zone);

  return success(res, {
    ...zone,
    asset_count: assets.length,
    assets_inside: assets.filter((a) => a.status === 'inside').length,
    assets_outside: assets.filter((a) => a.status === 'outside').length,
    assets_unknown: assets.filter((a) => a.status === 'unknown').length,
    assets,
  });
};

// GET /geofences/:id/assets — just the asset table for one zone.
const listZoneAssets = async (req, res) => {
  const zone = await Geofence.findById(req.params.id).lean();
  if (!zone) throw new NotFoundError('Geofence not found');

  const assets = await buildZoneAssets(zone);
  return success(res, { geofence_id: zone._id, assets, total: assets.length });
};

const updateGeofence = async (req, res) => {
  const zone = await Geofence.findByIdAndUpdate(req.params.id, req.body, { new: true });
  if (!zone) throw new NotFoundError('Geofence not found');
  return success(res, zone, 'Geofence updated');
};

const deleteGeofence = async (req, res) => {
  const zone = await Geofence.findById(req.params.id);
  if (!zone) throw new NotFoundError('Geofence not found');

  const assetCount = await GeofenceAsset.countDocuments({ geofence_id: zone._id });
  if (assetCount > 0) {
    throw new ConflictError('Cannot delete a geofence that still has assets assigned to it');
  }

  await zone.deleteOne();
  return noContent(res);
};

// ── Asset assignment ────────────────────────────────────────────────────────
// Unlike Fleet (one fleet per asset), an asset can be assigned to many zones
// at once, so there's no "already assigned elsewhere" conflict check here.

const assignAssets = async (req, res) => {
  const zone = await Geofence.findById(req.params.id);
  if (!zone) throw new NotFoundError('Geofence not found');

  const { asset_ids: assetIds } = req.body;

  await Promise.all(
    assetIds.map((assetId) => GeofenceAsset.findOneAndUpdate(
      { geofence_id: zone._id, asset_id: assetId },
      { $setOnInsert: { geofence_id: zone._id, asset_id: assetId } },
      { upsert: true, setDefaultsOnInsert: true },
    )),
  );

  return success(res, { assigned: assetIds.length }, 'Assets assigned');
};

const unassignAsset = async (req, res) => {
  const doc = await GeofenceAsset.findOneAndDelete({
    geofence_id: req.params.id,
    asset_id: req.params.assetId,
  });
  if (!doc) throw new NotFoundError('Asset not assigned to this geofence');
  return noContent(res);
};

// GET /geofences/assets/:assetId — "Zones this asset is assigned to" (the
// asset detail page's Geofence Status card).
const getAssetGeofences = async (req, res) => {
  const assignments = await GeofenceAsset.find({ asset_id: req.params.assetId })
    .populate('geofence_id')
    .lean();

  const trackerByAssetId = await buildStatusIndex();
  const tracker = trackerByAssetId[req.params.assetId] ?? null;

  const zones = assignments
    .filter((a) => a.geofence_id) // skip if the referenced zone was deleted
    .map((a) => {
      const zone = a.geofence_id;
      const status = computeStatus(zone, tracker?.location ?? null);
      return {
        geofence_id: zone._id.toString(),
        name: zone.name,
        type: zone.type,
        description: zone.description,
        radius_km: zone.radius_km,
        status,
        violation: isViolation(zone.type, status),
      };
    });

  return success(res, { asset_id: req.params.assetId, zones });
};

// ── Summary + breach log ─────────────────────────────────────────────────────

const getGeofenceSummary = async (req, res) => {
  const zones = await Geofence.find().lean();
  const activeByType = zones.reduce((acc, z) => {
    acc[z.type] = (acc[z.type] ?? 0) + 1;
    return acc;
  }, {});

  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);
  const startOfYesterday = new Date(startOfToday.getTime() - 24 * 3600 * 1000);

  const [breachesToday, breachesYesterday, assignments] = await Promise.all([
    BreachEvent.countDocuments({ createdAt: { $gte: startOfToday } }),
    BreachEvent.countDocuments({ createdAt: { $gte: startOfYesterday, $lt: startOfToday } }),
    GeofenceAsset.find().populate('geofence_id', 'type radius_km center_lat center_lng').lean(),
  ]);

  const trackerByAssetId = await buildStatusIndex();

  const violatingAssetIds = new Set();
  const assignedAssetIds = new Set();
  for (const a of assignments) {
    if (!a.geofence_id) continue; // zone deleted, assignment orphaned
    assignedAssetIds.add(a.asset_id);
    const tracker = trackerByAssetId[a.asset_id] ?? null;
    const status = computeStatus(a.geofence_id, tracker?.location ?? null);
    if (isViolation(a.geofence_id.type, status)) violatingAssetIds.add(a.asset_id);
  }

  return success(res, {
    active_zones: { total: zones.length, by_type: activeByType },
    breaches_today: { count: breachesToday, delta_vs_yesterday: breachesToday - breachesYesterday },
    assets_outside_zone: { count: violatingAssetIds.size, asset_ids: [...violatingAssetIds] },
    assets_inside_zone: {
      count: assignedAssetIds.size - violatingAssetIds.size,
      total_assigned: assignedAssetIds.size,
    },
  });
};

const listBreaches = async (req, res) => {
  const hours = Number(req.query.hours) || 24;
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 20;
  const since = new Date(Date.now() - hours * 3600 * 1000);
  const filter = { createdAt: { $gte: since } };

  const [total, events] = await Promise.all([
    BreachEvent.countDocuments(filter),
    BreachEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('geofence_id', 'name')
      .lean(),
  ]);

  const data = events.map((e) => ({
    asset_id: e.asset_id,
    geofence_id: e.geofence_id?._id?.toString() ?? null,
    geofence_name: e.geofence_id?.name ?? null,
    breach_type: e.breach_type,
    driver_name: e.driver_name,
    actions_taken: e.actions_taken,
    created_at: e.createdAt,
  }));

  return paginated(res, data, { page, limit, total });
};

// ── Breach detection ─────────────────────────────────────────────────────────
// No in-process scheduler exists in this codebase — this endpoint IS the
// detection engine, but something external (a cron job, a systemd timer) has
// to call it periodically for near-real-time breach detection. It's
// edge-triggered off GeofenceAsset.last_status: a breach is only logged (and
// its actions only run) the moment an assignment transitions INTO a
// violating state, not on every call while it stays violating — otherwise a
// vehicle parked outside its zone overnight would spam the log and try to
// re-immobilize itself on every check.
const checkBreaches = async (req, res) => {
  const assignments = await GeofenceAsset.find().populate('geofence_id').lean();
  const { byAssetId: trackerByAssetId, batteriesOk } = await loadPositions();

  const relevantAssetIds = [...new Set(assignments.map((a) => a.asset_id))];
  const metaDocs = await FleetAsset.find({ asset_id: { $in: relevantAssetIds } }).lean();
  const metaByAssetId = Object.fromEntries(metaDocs.map((m) => [m.asset_id, m]));

  let newBreaches = 0;

  for (const a of assignments) {
    if (!a.geofence_id) continue; // zone was deleted, assignment is orphaned
    // With the battery feed down, an asset missing from the index may be a
    // battery we simply could not read — not checked, rather than logged as
    // a location_unknown breach it never had.
    if (!batteriesOk && !trackerByAssetId[a.asset_id]) continue;
    const zone = a.geofence_id;
    const tracker = trackerByAssetId[a.asset_id] ?? null;
    const status = computeStatus(zone, tracker?.location ?? null);

    // "both" zones have no single "violating" state (see isViolation) — a
    // breach is any confirmed status change, in either direction — so they
    // can't use the violatingNow/wasViolating edge-trigger below, which only
    // ever fires on entry into ONE bad state. "unknown" on either side is
    // excluded, same reasoning as operational/restricted: can't confirm a
    // real crossing happened without a real position on both ends.
    let breachType = null;
    if (zone.type === 'both') {
      const changed = a.last_checked_at && status !== a.last_status
        && status !== 'unknown' && a.last_status !== 'unknown';
      if (changed) breachType = breachTypeFor(zone.type, status);
    } else {
      const violatingNow = isViolation(zone.type, status);
      // On an assignment's very first check (last_checked_at never set), treat
      // it as not-previously-violating regardless of last_status's default
      // ('unknown', which isViolation counts as violating for operational
      // zones). Without this, an asset that's already outside its zone the
      // first time it's ever checked never gets its transition detected —
      // both "before" and "now" read as violating, so nothing looks like a
      // change, and the very first real breach is silently lost.
      const wasViolating = a.last_checked_at ? isViolation(zone.type, a.last_status) : false;
      if (violatingNow && !wasViolating) breachType = breachTypeFor(zone.type, status);
    }

    if (breachType) {
      newBreaches += 1;
      const driverName = metaByAssetId[a.asset_id]?.driver_name ?? null;

      let autoImmobilized = false;
      if (zone.on_breach?.auto_immobilize && status !== 'unknown') {
        try {
          await callAggregatorPost(`trackers/${a.asset_id}/immobilize`);
          autoImmobilized = true;
        } catch (_) {
          // aggregator refused (e.g. asset currently moving) or is unreachable —
          // still logged as a breach, just without a successful immobilize.
        }
      }

      let inAppNotified = false;
      if (zone.on_breach?.in_app_notification) {
        const verb = breachType.startsWith('entered') ? 'entered' : 'left';
        await Notification.create({
          type: 'geofence_breach',
          message: `${tracker?.asset_name ?? a.asset_id} ${verb} ${zone.name}`,
          asset_id: a.asset_id,
          geofence_id: zone._id,
        });
        inAppNotified = true;
      }

      await BreachEvent.create({
        geofence_id: zone._id,
        asset_id: a.asset_id,
        breach_type: breachType,
        driver_name: driverName,
        actions_taken: {
          sms_alert: false, // no SMS provider wired up — flag lives on the zone, not executed
          in_app_notification: inAppNotified,
          auto_immobilize: autoImmobilized,
        },
      });
    }

    await GeofenceAsset.updateOne(
      { _id: a._id },
      { $set: { last_status: status, last_checked_at: new Date() } },
    );
  }

  return success(res, { checked: assignments.length, new_breaches: newBreaches });
};

module.exports = {
  listGeofences,
  createGeofence,
  getGeofenceSummary,
  listBreaches,
  getGeofence,
  listZoneAssets,
  updateGeofence,
  deleteGeofence,
  assignAssets,
  unassignAsset,
  getAssetGeofences,
  checkBreaches,
};
