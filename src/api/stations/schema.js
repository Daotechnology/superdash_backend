'use strict';

const Joi = require('joi');

const locationSchema = Joi.object({
  address: Joi.string().trim().allow('', null),
  state: Joi.string().trim().allow('', null),
  lga: Joi.string().trim().allow('', null),
});

const createStationSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  type: Joi.string().valid('swap', 'charge').required(),
  status: Joi.string().valid('active', 'inactive', 'maintenance').default('active'),
  location: locationSchema.default({}),
});

const updateStationSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  status: Joi.string().valid('active', 'inactive', 'maintenance'),
  location: locationSchema,
});

const createCabinetSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  cabinet_id: Joi.string().trim().min(1).max(50).required(),
  provider: Joi.string().valid('kingbo', 'jinpeng').required(),
  price: Joi.number().min(0).allow(null).default(null),
  box_count: Joi.number().integer().min(1).default(12),
  status: Joi.string().valid('active', 'inactive', 'maintenance').default('active'),
});

const updateCabinetSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  provider: Joi.string().valid('kingbo', 'jinpeng'),
  price: Joi.number().min(0).allow(null),
  box_count: Joi.number().integer().min(1),
  status: Joi.string().valid('active', 'inactive', 'maintenance'),
});

const createChargeBoxSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  chargebox_id: Joi.string().trim().min(1).max(50).required(),
  provider: Joi.string().valid('infypower', 'bluesky').required(),
  type: Joi.string().valid('ac', 'dc').required(),
  price: Joi.number().min(0).allow(null).default(null),
  status: Joi.string().valid('active', 'inactive', 'maintenance').default('active'),
});

const updateChargeBoxSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  provider: Joi.string().valid('infypower', 'bluesky'),
  type: Joi.string().valid('ac', 'dc'),
  price: Joi.number().min(0).allow(null),
  status: Joi.string().valid('active', 'inactive', 'maintenance'),
});

// PATCH /stations/:id/priority-charging
const priorityChargingSchema = Joi.object({
  enabled: Joi.boolean().strict().required()
    .messages({ 'boolean.base': 'enabled must be true or false' }),
});

const assignAdminsSchema = Joi.object({
  user_ids: Joi.array().items(Joi.string().trim().length(24).hex()).min(1).unique().required(),
});

module.exports = {
  priorityChargingSchema,
  assignAdminsSchema,
  createStationSchema,
  updateStationSchema,
  createCabinetSchema,
  updateCabinetSchema,
  createChargeBoxSchema,
  updateChargeBoxSchema,
};
