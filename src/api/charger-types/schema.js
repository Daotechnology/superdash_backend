'use strict';

const Joi = require('joi');

const { POWER_TYPES } = require('../../models/chargerType');

// Bodies may arrive as multipart form fields (when an image is attached), so
// every value can be a string: Joi's conversion turns "350" into 350 and
// "true" into true, and an empty field is treated as not sent.
const fields = {
  name: Joi.string().trim().min(1).max(50),
  standard: Joi.string().trim().min(1).max(100),
  power_type: Joi.string().valid(...POWER_TYPES),
  max_power_kw: Joi.number().min(0).max(2000).allow(null).empty(''),
  description: Joi.string().trim().max(1000).allow(''),
};

const createChargerTypeSchema = Joi.object({
  ...fields,
  name: fields.name.required(),
  standard: fields.standard.required(),
});

const updateChargerTypeSchema = Joi.object({
  ...fields,
  // Drop the current image without uploading a new one.
  remove_image: Joi.boolean(),
});

const listChargerTypesQuery = Joi.object({
  power_type: Joi.string().valid(...POWER_TYPES, 'all'),
  search: Joi.string().trim().max(100).allow(''),
});

const listStationsQuery = Joi.object({
  search: Joi.string().trim().max(100).allow(''),
  type: Joi.string().valid('swap', 'charge'),
  // configured = stations with at least one type; unconfigured = none.
  assignment: Joi.string().valid('configured', 'unconfigured', 'all'),
  // Charger type ids or names, comma-separated; stations with ANY of them.
  charger_type: Joi.string().trim().max(500),
});

const setStationTypesSchema = Joi.object({
  // The station's complete selection; an empty list clears it.
  charger_type_ids: Joi.array().items(Joi.string().hex().length(24)).unique().max(100).required(),
});

module.exports = {
  createChargerTypeSchema,
  updateChargerTypeSchema,
  listChargerTypesQuery,
  listStationsQuery,
  setStationTypesSchema,
};
