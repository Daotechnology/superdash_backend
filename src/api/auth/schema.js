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

// Same rule as signup and user creation.
const newPassword = Joi.string().min(8).max(128);

// POST /auth/forgot-password
const forgotPasswordSchema = Joi.object({
  email: Joi.string().email().required(),
});

// POST /auth/reset-password
const resetPasswordSchema = Joi.object({
  email: Joi.string().email().required(),
  code: Joi.string().trim().pattern(/^\d{6}$/).required()
    .messages({ 'string.pattern.base': 'code must be the 6-digit code from the email' }),
  new_password: newPassword.required(),
});

// PATCH /auth/me — the caller's own profile. Email is deliberately absent: it
// is the login, and changing it needs a verification step of its own.
const updateProfileSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
});

// POST /auth/change-password
const changePasswordSchema = Joi.object({
  current_password: Joi.string().required(),
  new_password: newPassword.required()
    .invalid(Joi.ref('current_password'))
    .messages({ 'any.invalid': 'new_password must be different from current_password' }),
});

module.exports = {
  loginSchema,
  signupSchema,
  refreshSchema,
  logoutSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
  changePasswordSchema,
};
