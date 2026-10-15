'use strict';

const Joi = require('joi');

const objectId = Joi.string().trim().length(24).hex();

const createUserSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  email: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
  role_id: objectId.required(),
  regions: Joi.array().items(Joi.string().trim().min(1).max(60)).default([]),
});

const updateUserSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  role_id: objectId,
  regions: Joi.array().items(Joi.string().trim().min(1).max(60)),
  status: Joi.string().valid('active', 'suspended'),
});

// Replaces the user's whole assignment; an empty list unassigns everything.
const setUserStationsSchema = Joi.object({
  station_ids: Joi.array().items(objectId).unique().required(),
});

module.exports = { createUserSchema, updateUserSchema, setUserStationsSchema };
