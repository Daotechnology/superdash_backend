'use strict';

const Joi = require('joi');

const registerUserSchema = Joi.object({
  email: Joi.string().email().required(),
  name: Joi.string().trim().min(1).max(100).required(),
  role_id: Joi.string().trim().length(24).hex().required(),
});

module.exports = { registerUserSchema };
