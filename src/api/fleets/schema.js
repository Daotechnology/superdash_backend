'use strict';

const Joi = require('joi');

const createFleetSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  type: Joi.string().valid('tricycle', 'four_wheeler', 'battery').required(),
});

const updateFleetSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  type: Joi.string().valid('tricycle', 'four_wheeler', 'battery'),
});

const assignAssetsSchema = Joi.object({
  asset_ids: Joi.array().items(Joi.string().trim().min(1)).min(1).required(),
});

const updateAssetSchema = Joi.object({
  asset_name: Joi.string().trim().max(100).allow('', null),
  driver_name: Joi.string().trim().max(100).allow('', null),
  vehicle_name: Joi.string().trim().max(100).allow('', null),
  internal_asset_id: Joi.string().trim().max(100).allow('', null),
  maintenance_flagged: Joi.boolean(),
  maintenance_note: Joi.string().trim().max(500).allow('', null),
});

module.exports = {
  createFleetSchema,
  updateFleetSchema,
  assignAssetsSchema,
  updateAssetSchema,
};
