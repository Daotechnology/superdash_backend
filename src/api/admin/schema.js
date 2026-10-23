'use strict';

const Joi = require('joi');

const registerUserSchema = Joi.object({
  email: Joi.string().email().required(),
  name: Joi.string().trim().min(1).max(100).required(),
  role_id: Joi.string().trim().length(24).hex().required(),
  // Optional: generated and emailed when absent. Same rule as POST /users.
  password: Joi.string().min(8),
  regions: Joi.array().items(Joi.string().trim().min(1).max(60)).default([]),
});

module.exports = { registerUserSchema };
