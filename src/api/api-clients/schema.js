'use strict';

const Joi = require('joi');
const { SCOPE_NAMES } = require('../../models/apiClient');

const scopes = Joi.array().items(Joi.string().valid(...SCOPE_NAMES)).min(1);

const createApiClientSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120).required(),
  organization: Joi.string().trim().min(2).max(120).required(),
  // Required, not optional: when a key starts behaving oddly, or has to be
  // revoked at short notice, there must be someone to tell. A key with no
  // owner we can reach is a key we can only kill silently.
  contact_email: Joi.string().email().required(),
  scopes,
  environment: Joi.string().valid('live', 'test').default('live'),
  rate_limit_per_minute: Joi.number().integer().min(1).max(6000),
  notes: Joi.string().trim().max(2000).allow(null, ''),
});

// No key_hash, environment or key_last_four here — a credential is rotated,
// never edited, and letting an update touch the hash would be a way to set a
// key of someone's choosing rather than one of ours.
const updateApiClientSchema = Joi.object({
  name: Joi.string().trim().min(2).max(120),
  contact_email: Joi.string().email(),
  scopes,
  status: Joi.string().valid('active', 'suspended'),
  rate_limit_per_minute: Joi.number().integer().min(1).max(6000),
  notes: Joi.string().trim().max(2000).allow(null, ''),
}).min(1);

const revokeApiClientSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow(null, ''),
});

module.exports = { createApiClientSchema, updateApiClientSchema, revokeApiClientSchema };
