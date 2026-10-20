'use strict';

const Joi = require('joi');
const { PERMISSIONS, LEGACY } = require('../../models/permissions');

// Catalog keys, '*', or one of the old coarse keys — those are still accepted
// so a role editor built on the old list keeps working, and are expanded to
// the per-action keys they cover before the role is saved (normalize).
const permission = Joi.string().valid('*', ...PERMISSIONS, ...Object.keys(LEGACY))
  .messages({ 'any.only': '{{#value}} is not a known permission — see GET /roles/permissions' });

const createRoleSchema = Joi.object({
  name: Joi.string().trim().min(1).max(60).required(),
  description: Joi.string().trim().max(300).allow('', null),
  permissions: Joi.array().items(permission).default([]),
});

const updateRoleSchema = Joi.object({
  name: Joi.string().trim().min(1).max(60),
  description: Joi.string().trim().max(300).allow('', null),
  permissions: Joi.array().items(permission),
});

module.exports = { createRoleSchema, updateRoleSchema };
