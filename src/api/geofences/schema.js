'use strict';

const Joi = require('joi');

const onBreachSchema = Joi.object({
  sms_alert: Joi.boolean(),
  in_app_notification: Joi.boolean(),
  auto_immobilize: Joi.boolean(),
});

const createGeofenceSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  type: Joi.string().valid('operational', 'restricted', 'both').required(),
  center_lat: Joi.number().min(-90).max(90).required(),
  center_lng: Joi.number().min(-180).max(180).required(),
  radius_km: Joi.number().min(0.01).required(),
  description: Joi.string().trim().max(500).allow('', null),
  on_breach: onBreachSchema.default({}),
});

const updateGeofenceSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  type: Joi.string().valid('operational', 'restricted', 'both'),
  center_lat: Joi.number().min(-90).max(90),
  center_lng: Joi.number().min(-180).max(180),
  radius_km: Joi.number().min(0.01),
  description: Joi.string().trim().max(500).allow('', null),
  on_breach: onBreachSchema,
});

const assignAssetsSchema = Joi.object({
  asset_ids: Joi.array().items(Joi.string().trim().min(1)).min(1).required(),
});

module.exports = {
  createGeofenceSchema,
  updateGeofenceSchema,
  assignAssetsSchema,
};
