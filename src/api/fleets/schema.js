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

// GET /fleets/:id/charge-report[/summary] — every filter optional.
// status takes one value, a comma-separated list, or failed_or_incomplete.
const chargeReportQuerySchema = Joi.object({
  period: Joi.string().valid('24h', '7d', '30d', '90d').default('7d'),
  asset_id: Joi.string().trim().max(100),
  driver: Joi.string().trim().max(100),
  station_id: Joi.string().trim().length(24).hex(),
  status: Joi.string().trim().pattern(/^(completed|active|failed|incomplete|abnormal|failed_or_incomplete)(,(completed|active|failed|incomplete|abnormal|failed_or_incomplete))*$/)
    .messages({ 'string.pattern.base': 'status must be completed, active, failed, incomplete, abnormal or failed_or_incomplete' }),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
  format: Joi.string().valid('json', 'csv').default('json'),
});

module.exports = {
  chargeReportQuerySchema,
  createFleetSchema,
  updateFleetSchema,
  assignAssetsSchema,
  updateAssetSchema,
};
