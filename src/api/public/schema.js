'use strict';

const Joi = require('joi');

// Query validation for the public API.
//
// Unknown parameters are REJECTED here rather than stripped, which is the
// opposite of the internal API's `stripUnknown: true`. A typo'd filter that is
// silently dropped returns the whole collection while looking like a narrowed
// result — the caller believes they asked for Lagos and gets the country. We
// have already been bitten by exactly that (`stationId` vs `station_id` on the
// promo signups endpoint). For a partner integrating against us from the
// outside, with no access to our logs, a silent no-op filter is close to
// impossible to diagnose. Failing loudly costs them one 422 during
// development and saves them a wrong dataset in production.

const page = Joi.number().integer().min(1).default(1);
const limit = Joi.number().integer().min(1).max(200).default(50);

// "lat,lng" — a single parameter because the two halves are meaningless apart,
// and accepting them separately invites a request carrying only one.
const near = Joi.string()
  .pattern(/^-?\d{1,2}(\.\d+)?,\s*-?\d{1,3}(\.\d+)?$/)
  .message('near must be "latitude,longitude", e.g. "6.4305,3.4164"');

const listStationsQuery = Joi.object({
  type: Joi.string().valid('charge', 'swap'),
  status: Joi.string().valid('active', 'inactive', 'maintenance'),
  state: Joi.string().trim().max(60),
  near,
  radius_km: Joi.number().min(0.1).max(1000).default(50),
  include: Joi.string().valid('availability'),
  page,
  limit,
});

const listChargersQuery = Joi.object({
  station_id: Joi.string().trim().max(64),
  status: Joi.string().valid('available', 'in_use', 'out_of_service', 'offline', 'unknown'),
  current_type: Joi.string().valid('ac', 'dc'),
  page,
  limit,
});

const emptyQuery = Joi.object({});

module.exports = { listStationsQuery, listChargersQuery, emptyQuery };
