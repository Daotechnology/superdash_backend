'use strict';

const Joi = require('joi');
const { PERMISSIONS } = require('../../models/role');

const permission = Joi.string().valid('*', ...PERMISSIONS);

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
