'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note.

const Joi = require('joi');

const {
  STATIONS,
  CONNECTOR_TYPES,
  VEHICLE_CATEGORIES,
} = require('../../models/promoSignup');

// The form is public, so validation here is the only thing standing between
// the internet and the collection. Every field is bounded and every choice
// field is a closed list — a connector type outside CONNECTOR_TYPES is a
// malformed request, not an unsupported vehicle, and is rejected rather than
// recorded as disqualified.
const signupSchema = Joi.object({
  first_name: Joi.string().trim().min(1).max(60).required(),
  last_name: Joi.string().trim().min(1).max(60).required(),
  email: Joi.string().trim().email().max(150).required(),
  // Deliberately loose: accepts +2348012345678, 08012345678 and 8012345678.
  // The digits are normalised for matching in the model (phoneKey), so the
  // only thing enforced here is that it plausibly is a phone number.
  phone: Joi.string().trim().pattern(/^[+\d][\d\s()-]{6,19}$/).required()
    .messages({ 'string.pattern.base': 'phone must be a valid phone number' }),

  vehicle_type: Joi.string().trim().min(1).max(60).required(),
  vehicle_registration: Joi.string().trim().min(2).max(20).required(),
  connector_type: Joi.string().valid(...CONNECTOR_TYPES).required(),
  vehicle_category: Joi.string().valid(...VEHICLE_CATEGORIES).required(),

  preferred_station: Joi.string().valid(...STATIONS).required(),
  // The campaign runs on specific days, but the window is not enforced here —
  // a booking for the wrong date is a conversation with the customer, not a
  // validation failure, and rejecting it would lose the lead entirely.
  schedule_date: Joi.date().iso().required(),
  schedule_time: Joi.string().trim().max(20).required(),
});

const listQuerySchema = Joi.object({
  status: Joi.string().valid('qualified', 'disqualified'),
  station: Joi.string().valid(...STATIONS),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(200).default(50),
});

module.exports = { signupSchema, listQuerySchema };
