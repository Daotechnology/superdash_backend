'use strict';

const Joi = require('joi');

const loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
});

const signupSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
  name: Joi.string().trim().min(1).max(100).required(),
});

// POST /auth/refresh
const refreshSchema = Joi.object({
  refresh_token: Joi.string().trim().required()
    .messages({ 'any.required': 'refresh_token is required' }),
});

// POST /auth/logout — the token is optional. A client that has already
// discarded it is in the state logout exists to produce, so refusing the call
// would only teach clients to skip it.
const logoutSchema = Joi.object({
  refresh_token: Joi.string().trim(),
});

module.exports = {
  loginSchema, signupSchema, refreshSchema, logoutSchema,
};
