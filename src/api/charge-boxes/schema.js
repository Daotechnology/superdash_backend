'use strict';

const Joi = require('joi');

// Mirrors the chargeBoxSchema enums in models/station.js. Kept as literals
// rather than imported so a model change that widens an enum is a deliberate
// decision here too, not something that silently becomes writable over HTTP.
const PROVIDERS = ['infypower', 'bluesky'];
const TYPES = ['ac', 'dc'];
const STATUSES = ['active', 'inactive', 'maintenance'];

// PATCH /charge-boxes/:cbid — metadata only.
//
// station_id is deliberately absent: moving a charge box re-attributes every
// session it has ever recorded (see the move handler), which is a different
// kind of change from renaming one, and worth its own endpoint rather than a
// field someone can set by accident while fixing a typo.
//
// chargebox_id is absent for a harder reason: it is the identifier the
// aggregator keys sessions on. Editing it here would not rename anything
// upstream — it would silently orphan every session the box has recorded and
// adopt any belonging to whatever box already used the new id.
const updateChargeBoxSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120),
  provider: Joi.string().valid(...PROVIDERS),
  type: Joi.string().valid(...TYPES),
  price: Joi.number().min(0).allow(null),
  status: Joi.string().valid(...STATUSES),
}).min(1).messages({
  'object.min': 'provide at least one field to update',
});

// PATCH /charge-boxes/:cbid/station
//
// from_station_id names which registration to move, for a charger attached to
// more than one station. Deliberately not called station_id — that is already
// the destination here, and one name for both ends of a move is a mistake
// waiting to happen.
const moveChargeBoxSchema = Joi.object({
  station_id: Joi.string().trim().required()
    .messages({ 'any.required': 'station_id is required — the station to move this charge box to' }),
  from_station_id: Joi.string().trim(),
});

// ?station_id= on PATCH /:cbid and DELETE /:cbid.
//
// Optional, because most chargers are registered once and naming the station
// would be noise. It becomes the difference between a 400 and a successful
// write only for a charger attached to more than one station — which, with
// LAEKY02001 and LAAAA01002 both duplicated today, is not hypothetical.
//
// Accepts a station_id ("MAST-CH-001") or a station record id; resolveStation
// handles either.
const chargeBoxQualifierSchema = Joi.object({
  station_id: Joi.string().trim().max(64),
});

// POST /charge-boxes/:cbid/commands/start
//
// Only connector_id is required, so a start without the new details still
// works exactly as before. asset_id is the tracker's device id; when it is
// given without fleet_id, the fleet is taken from the tracker's assignment.
// battery_level is the vehicle's state of charge (%) before charging — on a
// DC charger that reports SoC, the charger's own reading takes precedence.
const startCommandSchema = Joi.object({
  connector_id: Joi.number().integer().min(1).required(),
  fleet_id: Joi.string().trim().length(24).hex().allow(null),
  asset_id: Joi.string().trim().min(1).max(100).allow(null),
  battery_level: Joi.number().min(0).max(100).allow(null),
});

module.exports = {
  startCommandSchema, updateChargeBoxSchema, moveChargeBoxSchema, chargeBoxQualifierSchema };
