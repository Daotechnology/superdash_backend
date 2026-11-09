'use strict';

const mongoose = require('mongoose');

const {
  ChargerType, StationChargerType, toResponse, toSummary, stationIdsWithTypes, typesByStation,
} = require('../../models/chargerType');
const { Station } = require('../../models/station');
const { BadRequestError, ConflictError, NotFoundError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { recordAudit } = require('../../services/audit');
const { canAccessStation, stationScopeFilter } = require('../../middlewares/stationScope');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const findType = async (id, { withImage = false } = {}) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Charger type not found');
  const query = ChargerType.findById(id);
  if (withImage) query.select('+image');
  const type = await query;
  if (!type) throw new NotFoundError('Charger type not found');
  return type;
};

// A station outside the caller's scope is reported as not found, as on
// /stations/:id, so a scoped user cannot probe which ids exist.
const findStation = async (req, id) => {
  if (!mongoose.isValidObjectId(id) || !canAccessStation(req, id)) {
    throw new NotFoundError('Station not found');
  }
  const station = await Station.findById(id).lean();
  if (!station) throw new NotFoundError('Station not found');
  return station;
};

// Names are unique ignoring case (models/chargerType.js).
const saveType = async (type) => {
  try {
    await type.save();
  } catch (err) {
    if (err.code === 11000) throw new ConflictError(`A charger type named "${type.name}" already exists`);
    throw err;
  }
};

const audit = (req, action, type, metadata) =>
  recordAudit({
    actor: req.user,
    action,
    targetType: 'charger_type',
    targetId: type._id,
    targetLabel: type.name,
    metadata,
  });

const stationSummary = (s) => ({
  _id: s._id,
  name: s.name,
  station_id: s.station_id,
  type: s.type,
  status: s.status,
  state: s.location?.state ?? null,
});

// ── Charger types ────────────────────────────────────────────────────────────

// GET /charger-types?power_type=ac|dc|ac_dc|all&search=
const listChargerTypes = async (req, res) => {
  const { power_type: powerType, search } = req.query;
  const filter = {};
  if (powerType && powerType !== 'all') filter.power_type = powerType;
  if (search) {
    const re = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: re }, { standard: re }];
  }

  const types = await ChargerType.find(filter).sort({ name: 1 }).lean();
  const counts = await StationChargerType.aggregate([
    { $match: { charger_type_id: { $in: types.map((t) => t._id) } } },
    { $group: { _id: '$charger_type_id', count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map((c) => [String(c._id), c.count]));

  return success(
    res,
    types.map((t) => toResponse(t, { station_count: countMap[String(t._id)] ?? 0 })),
  );
};

// GET /charger-types/public?power_type=&search= — no login. Every charger
// type, for station finders and the Priority Charge site. station_count only
// counts stations that are published (see Station.published).
const listPublicChargerTypes = async (req, res) => {
  const { power_type: powerType, search } = req.query;
  const filter = {};
  if (powerType && powerType !== 'all') filter.power_type = powerType;
  if (search) {
    const re = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: re }, { standard: re }];
  }

  const [types, published] = await Promise.all([
    ChargerType.find(filter).sort({ name: 1 }).lean(),
    // Same rule as /stations/public: no published field counts as published.
    Station.find({ published: { $ne: false } }).distinct('_id'),
  ]);
  const counts = await StationChargerType.aggregate([
    { $match: { charger_type_id: { $in: types.map((t) => t._id) }, station_id: { $in: published } } },
    { $group: { _id: '$charger_type_id', count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map((c) => [String(c._id), c.count]));

  return success(
    res,
    types.map((t) => ({
      ...toSummary(t),
      description: t.description,
      station_count: countMap[String(t._id)] ?? 0,
    })),
  );
};

// GET /charger-types/summary — the three tiles at the top of the page.
const getSummary = async (req, res) => {
  const [totalTypes, stationsConfigured, totalAssignments] = await Promise.all([
    ChargerType.countDocuments(),
    StationChargerType.distinct('station_id').then((ids) => ids.length),
    StationChargerType.countDocuments(),
  ]);
  return success(res, {
    total_types: totalTypes,
    stations_configured: stationsConfigured,
    total_assignments: totalAssignments,
  });
};

// GET /charger-types/:id — with the stations that offer it (only those the
// caller may see).
const getChargerType = async (req, res) => {
  const type = await findType(req.params.id);
  const links = await StationChargerType.find({ charger_type_id: type._id }).lean();
  const stations = await Station.find({
    ...stationScopeFilter(req),
    _id: { $in: links.map((l) => l.station_id) },
  })
    .sort({ name: 1 })
    .lean();
  return success(
    res,
    toResponse(type, { station_count: links.length, stations: stations.map(stationSummary) }),
  );
};

// POST /charger-types — JSON, or multipart/form-data with an `image` file.
const createChargerType = async (req, res) => {
  const type = new ChargerType(req.body);
  if (req.image) {
    type.image = req.image;
    type.image_updated_at = new Date();
  }
  await saveType(type);
  audit(req, 'charger_type.created', type, { ...req.body, image: Boolean(req.image) });
  return created(res, toResponse(type, { station_count: 0 }), 'Charger type created');
};

// PATCH /charger-types/:id — any subset of fields; a new `image` replaces the
// old one, remove_image=true drops it.
const updateChargerType = async (req, res) => {
  const { remove_image: removeImage, ...changes } = req.body;
  if (!Object.keys(changes).length && !req.image && !removeImage) {
    throw new BadRequestError('Nothing to update');
  }

  const type = await findType(req.params.id);
  type.set(changes);
  if (req.image) {
    type.image = req.image;
    type.image_updated_at = new Date();
  } else if (removeImage) {
    type.image = null;
    type.image_updated_at = null;
  }
  await saveType(type);

  audit(req, 'charger_type.updated', type, {
    ...changes,
    ...(req.image && { image: 'replaced' }),
    ...(!req.image && removeImage && { image: 'removed' }),
  });
  const stationCount = await StationChargerType.countDocuments({ charger_type_id: type._id });
  return success(res, toResponse(type, { station_count: stationCount }), 'Charger type updated');
};

// DELETE /charger-types/:id — also removes it from every station.
const deleteChargerType = async (req, res) => {
  const type = await findType(req.params.id);
  const { deletedCount } = await StationChargerType.deleteMany({ charger_type_id: type._id });
  await type.deleteOne();
  audit(req, 'charger_type.deleted', type, { stations_unassigned: deletedCount });
  return noContent(res);
};

// GET /charger-types/:id/image — public, so an <img> tag can load it without
// a token. A connector picture is not sensitive.
const getChargerTypeImage = async (req, res) => {
  const type = await findType(req.params.id, { withImage: true });
  if (!type.image?.data) throw new NotFoundError('This charger type has no image');
  res.set({
    'Content-Type': type.image.content_type,
    'Content-Length': type.image.size,
    // The URL changes (?v=) whenever the image does.
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });
  return res.send(type.image.data);
};

// ── Station assignment ───────────────────────────────────────────────────────

// GET /charger-types/stations?search=&type=swap|charge&assignment=&charger_type=
// — the Station Assignment tab: every station the caller may see, each with
// the charger types assigned to it.
const listStationAssignments = async (req, res) => {
  const {
    search, type, assignment = 'all', charger_type: chargerType,
  } = req.query;
  const filter = stationScopeFilter(req);
  if (type) filter.type = type;
  if (search) {
    const re = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: re }, { station_id: re }, { 'location.state': re }];
  }
  if (chargerType) {
    // $and so it narrows the caller's scope rather than replacing it.
    filter.$and = [{ _id: { $in: await stationIdsWithTypes(chargerType) } }];
  }

  const stations = await Station.find(filter).sort({ name: 1 }).lean();
  const byStation = await typesByStation(stations.map((s) => s._id));

  let rows = stations.map((s) => {
    const assigned = byStation[String(s._id)] ?? [];
    return { ...stationSummary(s), charger_types: assigned, charger_type_count: assigned.length };
  });
  if (assignment === 'configured') rows = rows.filter((r) => r.charger_type_count > 0);
  if (assignment === 'unconfigured') rows = rows.filter((r) => r.charger_type_count === 0);

  return success(res, rows);
};

// GET /charger-types/stations/:stationId — one station's types, to pre-tick
// the boxes in the Assign Charger Types dialog.
const getStationAssignment = async (req, res, message) => {
  const station = await findStation(req, req.params.stationId);
  const links = await StationChargerType.find({ station_id: station._id }).lean();
  const types = await ChargerType.find({ _id: { $in: links.map((l) => l.charger_type_id) } })
    .sort({ name: 1 })
    .lean();
  return success(res, {
    ...stationSummary(station),
    charger_type_ids: types.map((t) => t._id),
    charger_types: types.map(toSummary),
  }, typeof message === 'string' ? message : undefined);
};

// PUT /charger-types/stations/:stationId — { charger_type_ids: [...] } is the
// station's complete selection, exactly as ticked in the dialog: types not
// listed are removed, new ones added. Sending the same list twice is a no-op.
const setStationAssignment = async (req, res) => {
  const station = await findStation(req, req.params.stationId);
  const wanted = req.body.charger_type_ids;

  const found = await ChargerType.find({ _id: { $in: wanted } }).select('_id').lean();
  if (found.length !== wanted.length) {
    const known = new Set(found.map((t) => String(t._id)));
    throw new BadRequestError(`Unknown charger type: ${wanted.filter((id) => !known.has(id)).join(', ')}`);
  }

  const current = await StationChargerType.find({ station_id: station._id }).lean();
  const currentIds = new Set(current.map((l) => String(l.charger_type_id)));
  const wantedIds = new Set(wanted);
  const toAdd = wanted.filter((id) => !currentIds.has(id));
  const toRemove = [...currentIds].filter((id) => !wantedIds.has(id));

  if (toRemove.length) {
    await StationChargerType.deleteMany({ station_id: station._id, charger_type_id: { $in: toRemove } });
  }
  if (toAdd.length) {
    // Upserts rather than inserts, so two saves of the same dialog racing
    // each other cannot fail on the unique index.
    await StationChargerType.bulkWrite(
      toAdd.map((id) => ({
        updateOne: {
          filter: { station_id: station._id, charger_type_id: id },
          update: { $setOnInsert: { station_id: station._id, charger_type_id: id } },
          upsert: true,
        },
      })),
    );
  }

  if (toAdd.length || toRemove.length) {
    recordAudit({
      actor: req.user,
      action: 'station.charger_types_updated',
      targetType: 'station',
      targetId: station._id,
      targetLabel: station.name,
      metadata: { added: toAdd, removed: toRemove },
    });
  }

  req.params.stationId = String(station._id);
  return getStationAssignment(req, res, 'Charger types updated');
};

module.exports = {
  listChargerTypes,
  listPublicChargerTypes,
  getSummary,
  getChargerType,
  createChargerType,
  updateChargerType,
  deleteChargerType,
  getChargerTypeImage,
  listStationAssignments,
  getStationAssignment,
  setStationAssignment,
};
