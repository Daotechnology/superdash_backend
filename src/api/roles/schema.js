'use strict';

const Joi = require('joi');
const { PERMISSIONS, LEGACY } = require('../../models/permissions');

// Catalog keys, '*', or one of the old coarse keys — those are still accepted
// so a role editor built on the old list keeps working, and are expanded to
// the per-action keys they cover before the role is saved (normalize).
const permission = Joi.string().valid('*', ...PERMISSIONS, ...Object.keys(LEGACY))
  .messages({ 'any.only': '{{#value}} is not a known permission — see GET /roles/permissions' });



// Other names a role editor may send the name under. Validation drops fields
// it doesn't know, so a name sent as role_name used to be thrown away while
// the permissions in the same request saved - the rename "succeeded" and
// changed nothing. Accepted here; anything else unknown is reported back as
// ignored_fields (see controller.js).
const NAME_ALIASES = ['role_name', 'roleName', 'title'];
const withNameAliases = (schema) => NAME_ALIASES.reduce(
  (s, alias) => s.rename(alias, 'name', { ignoreUndefined: true, override: true }),
  schema,
);

const createRoleSchema = withNameAliases(Joi.object({
  name: Joi.string().trim().min(1).max(60).required(),
  description: Joi.string().trim().max(300).allow('', null),
  permissions: Joi.array().items(permission).default([]),
}));

const updateRoleSchema = withNameAliases(Joi.object({
  name: Joi.string().trim().min(1).max(60),
  description: Joi.string().trim().max(300).allow('', null),
  permissions: Joi.array().items(permission),
}));

const ROLE_FIELDS = ['name', 'description', 'permissions', ...NAME_ALIASES];

module.exports = { createRoleSchema, updateRoleSchema, ROLE_FIELDS };
