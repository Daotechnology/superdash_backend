'use strict';

const mongoose = require('mongoose');

// EV connector standards (CCS2, Type 2, GB/T, ...) and which stations offer
// them. Managed from the Charger Types page; see api/charger-types/.

const POWER_TYPES = ['ac', 'dc', 'ac_dc'];

const chargerTypeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // The standard the connector follows, e.g. "IEC 62196-3".
    standard: { type: String, required: true, trim: true },
    power_type: { type: String, enum: POWER_TYPES, default: 'ac' },
    max_power_kw: { type: Number, min: 0, default: null },
    description: { type: String, trim: true, default: '' },

    // The connector picture, kept in Mongo with the type rather than on disk:
    // the container has no persistent volume, and these are a handful of small
    // icons. Never selected by default — list and detail responses carry
    // image_url instead, and GET /charger-types/:id/image serves the bytes.
    image: {
      type: new mongoose.Schema(
        {
          data: { type: Buffer, required: true },
          content_type: { type: String, required: true },
          size: { type: Number, required: true },
        },
        { _id: false },
      ),
      default: null,
      select: false,
    },
    // Changes whenever the image does, so image_url can carry it as a cache
    // buster and browsers may cache the image itself indefinitely.
    image_updated_at: { type: Date, default: null },
  },
  { timestamps: true },
);

// "ccs2" and "CCS2" are the same connector.
chargerTypeSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

// One row per (station, charger type) pair. Kept out of the Station document
// so this module can be added or removed without touching stations.
const stationChargerTypeSchema = new mongoose.Schema(
  {
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', required: true },
    charger_type_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ChargerType', required: true },
  },
  { timestamps: true },
);

stationChargerTypeSchema.index({ station_id: 1, charger_type_id: 1 }, { unique: true });
stationChargerTypeSchema.index({ charger_type_id: 1 });

const ChargerType = mongoose.model('ChargerType', chargerTypeSchema);
const StationChargerType = mongoose.model('StationChargerType', stationChargerTypeSchema);

const imageUrl = (type) =>
  type.image_updated_at
    ? `/api/v1/charger-types/${type._id}/image?v=${new Date(type.image_updated_at).getTime()}`
    : null;

// The charger type as every endpoint returns it.
const toResponse = (type, extra = {}) => ({
  _id: type._id,
  name: type.name,
  standard: type.standard,
  power_type: type.power_type,
  max_power_kw: type.max_power_kw,
  description: type.description,
  image_url: imageUrl(type),
  createdAt: type.createdAt,
  updatedAt: type.updatedAt,
  ...extra,
});

// The short form used inside station responses.
const toSummary = (type) => ({
  _id: type._id,
  name: type.name,
  standard: type.standard,
  power_type: type.power_type,
  max_power_kw: type.max_power_kw,
  image_url: imageUrl(type),
});

const OBJECT_ID = /^[0-9a-f]{24}$/i;

// For ?charger_type= filters: a comma-separated list of charger type ids or
// names ("CCS2,Type 2"), names matched ignoring case. Returns the ids of the
// stations offering ANY of them; a value matching no type contributes nothing,
// so an unknown type filters down to no stations rather than being ignored.
const stationIdsWithTypes = async (param) => {
  const values = String(param).split(',').map((v) => v.trim()).filter(Boolean);
  const ids = values.filter((v) => OBJECT_ID.test(v));
  const names = values.filter((v) => !OBJECT_ID.test(v));
  const types = await ChargerType.find({ $or: [{ _id: { $in: ids } }, { name: { $in: names } }] })
    .collation({ locale: 'en', strength: 2 })
    .select('_id')
    .lean();
  if (!types.length) return [];
  return StationChargerType.distinct('station_id', {
    charger_type_id: { $in: types.map((t) => t._id) },
  });
};

// { "<station _id>": [summary, ...] } for the given stations, each list sorted
// by name.
const typesByStation = async (stationIds) => {
  const links = await StationChargerType.find({ station_id: { $in: stationIds } }).lean();
  const types = await ChargerType.find({ _id: { $in: links.map((l) => l.charger_type_id) } }).lean();
  const typeMap = Object.fromEntries(types.map((t) => [String(t._id), toSummary(t)]));
  const out = {};
  for (const l of links) {
    const t = typeMap[String(l.charger_type_id)];
    if (t) (out[String(l.station_id)] ??= []).push(t);
  }
  Object.values(out).forEach((list) => list.sort((a, b) => a.name.localeCompare(b.name)));
  return out;
};

module.exports = {
  ChargerType,
  StationChargerType,
  POWER_TYPES,
  toResponse,
  toSummary,
  stationIdsWithTypes,
  typesByStation,
};
