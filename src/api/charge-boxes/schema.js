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
const moveChargeBoxSchema = Joi.object({
  station_id: Joi.string().trim().required()
    .messages({ 'any.required': 'station_id is required — the station to move this charge box to' }),
});

module.exports = { updateChargeBoxSchema, moveChargeBoxSchema };
