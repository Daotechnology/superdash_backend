'use strict';

const { Router } = require('express');
const cors = require('cors');

const {
  listStations, getStation, listStationChargers, listStationCabinets,
  listChargers, getCharger, getAvailability, getMe, getHealth,
} = require('./controller');
const { listStationsQuery, listChargersQuery } = require('./schema');
const {
  authenticateApiClient, requireScope, attachRequestId,
} = require('../../middlewares/publicApiAuth');
const { openapi } = require('./openapi');

/**
 * Strict query validation.
 *
 * Deliberately not the shared `validate` middleware, which strips unknown keys.
 * See schema.js for why an unrecognised filter must be an error here rather
 * than a silent no-op.
 */
const validateQuery = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.query, { abortEarly: false, convert: true });
  if (error) {
    // The raw Joi error is handed on rather than a pre-mapped one: errorHandler
    // already turns `isJoi` into a 422 with a field-per-detail body, and
    // mapping it here first means it arrives with no `.path` left to read, so
    // every detail loses the field name — the single most useful thing in a
    // validation error.
    return next(error);
  }
  req.query = value;
  return next();
};

const router = Router();

// Request correlation runs before authentication so that even a rejected call
// carries an id a partner can quote back to us. A 401 nobody can trace is a
// support thread that goes nowhere.
router.use(attachRequestId);

// Open CORS, unlike the dashboard API's allow-list. This data describes public
// infrastructure and is read-only, so a partner building a store locator should
// not need us to add their domain before they can call it.
//
// It does NOT mean keys belong in browser code. A key shipped to a browser is a
// key published, and the documentation says so plainly; test keys exist for
// exactly that kind of experimentation.
router.use(cors({ origin: '*', methods: ['GET', 'OPTIONS'], maxAge: 86400 }));

// The spec is public and unauthenticated on purpose: a partner must be able to
// read it, generate a client and understand the contract before they have been
// issued a key. It describes the shape of the API, not any data in it.
router.get('/openapi.json', (req, res) => res.json(openapi));

router.use(authenticateApiClient);

// No scope required. Any valid key may ask who it is and whether we are up —
// gating these would make a partner's first diagnostic step fail for reasons
// unrelated to what they were diagnosing.
router.get('/me', getMe);
router.get('/health', getHealth);

router.get('/stations', requireScope('stations:read'), validateQuery(listStationsQuery), listStations);
router.get('/stations/:id', requireScope('stations:read'), getStation);
router.get('/stations/:id/chargers', requireScope('chargers:read'), listStationChargers);
router.get('/stations/:id/cabinets', requireScope('swap:read'), listStationCabinets);

router.get('/chargers', requireScope('chargers:read'), validateQuery(listChargersQuery), listChargers);
router.get('/chargers/:id', requireScope('chargers:read'), getCharger);

// Rolls up both equipment kinds, so it needs both scopes to be complete.
// Requiring only stations:read would hand a charger-scoped partner battery
// counts they were never granted.
router.get(
  '/availability',
  requireScope('stations:read'),
  requireScope('chargers:read'),
  getAvailability,
);

module.exports = router;
