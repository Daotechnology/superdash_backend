'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note.

const Joi = require('joi');

const {
  STATION_IDS,
  STATION_NAMES,
  CONNECTOR_TYPES,
  VEHICLE_CATEGORIES,
} = require('../../models/promoSignup');

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

// The form is public, so validation here is the only thing standing between
// the internet and the collection. Every field is bounded and every choice
// field is a closed list — a connector type outside CONNECTOR_TYPES is a
// malformed request, not an unsupported vehicle, and is rejected rather than
// recorded as disqualified.
// Registry ids are stored uppercase (Station.station_id has uppercase: true),
// and Joi's valid() is case-sensitive, so a client echoing back "maik-ch-001"
// from its own lowercased state would be rejected for a value that is really
// correct. Uppercase first, then match.
const stationId = () => Joi.string().uppercase().valid(...STATION_IDS);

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

  // The form posts both. station_id is what everything downstream keys on;
  // preferred_station is accepted so the payload is readable and so the client
  // does not have to trust us to resolve the name, but it is optional and the
  // controller overwrites it from station_id rather than believing it. That
  // avoids a payload claiming Sheraton's id with Marina's name.
  station_id: stationId().required(),
  preferred_station: Joi.string().valid(...STATION_NAMES),

  // A calendar day in Lagos, not an instant — see the schedule_date comment in
  // the model for why this is a string rather than a Date.
  schedule_date: Joi.string().pattern(DATE_KEY).required()
    .messages({ 'string.pattern.base': 'schedule_date must be YYYY-MM-DD' }),
  // Slot start. Which values are legal depends on the station, so that check
  // lives in the controller where the station is known.
  schedule_time: Joi.string().pattern(/^\d{2}:00$/).required()
    .messages({ 'string.pattern.base': 'schedule_time must be a slot start time such as 12:00' }),
});

// station_id is the canonical spelling, matching chargebox_id / cabinet_id
// elsewhere in this API. camelCase is accepted as an alias on the query
// endpoints because the shared validate middleware runs with stripUnknown, so
// a client sending ?stationId=… would otherwise have it silently discarded and
// get back every station's rows believing they were filtered. A filter that
// quietly does nothing is worse than one that rejects.
const withStationIdAlias = (schema) => schema.rename('stationId', 'station_id', {
  ignoreUndefined: true,
  override: false,
});

const availabilityQuerySchema = withStationIdAlias(Joi.object({
  // Defaults to today in West Africa Time rather than UTC: at 00:30 WAT the
  // UTC date is still yesterday, and a customer opening the form just after
  // midnight should be offered today's slots, not a day that has passed.
  date: Joi.string().pattern(DATE_KEY)
    .messages({ 'string.pattern.base': 'date must be YYYY-MM-DD' }),
  station_id: stationId(),
}));

const listQuerySchema = withStationIdAlias(Joi.object({
  status: Joi.string().valid('qualified', 'disqualified'),
  station_id: stationId(),
  date: Joi.string().pattern(DATE_KEY),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(200).default(50),
}));

module.exports = { signupSchema, availabilityQuerySchema, listQuerySchema };
