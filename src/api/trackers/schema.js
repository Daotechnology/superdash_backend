'use strict';

const Joi = require('joi');

const outputControlSchema = Joi.object({
  state: Joi.string().valid('on', 'off').required(),
  index: Joi.number().integer().min(0),
});

const odometerSchema = Joi.object({
  value_km: Joi.number().min(0).required(),
});

const customCommandSchema = Joi.object({
  data: Joi.string().trim().min(1).max(500).required(),
});

module.exports = {
  outputControlSchema,
  odometerSchema,
  customCommandSchema,
};
