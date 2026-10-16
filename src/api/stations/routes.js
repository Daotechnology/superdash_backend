'use strict';

const { Router } = require('express');
const {
  listStations, stationsSummary, getStation, createStation, updateStation, deleteStation,
  listCabinets, getCabinet, addCabinet, updateCabinet, deleteCabinet,
  listChargeBoxes, addChargeBox, updateChargeBox, deleteChargeBox,
  listAvailableCabinets, getStationAnalytics, listStationFaults, listStationSessions, getSwapDetail,
  listStationAdmins, assignStationAdmins, unassignStationAdmin,
  listLiveSessions,
} = require('./controller');
const {
  assignAdminsSchema, createStationSchema, updateStationSchema,
  createCabinetSchema, updateCabinetSchema,
  createChargeBoxSchema, updateChargeBoxSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { loadStationScope, guardStationParam } = require('../../middlewares/stationScope');

const router = Router();

router.use(authenticate, requirePermission('stations:manage'), loadStationScope);

// Every /:id route is limited to the stations assigned to the caller — see
// middlewares/stationScope.js. Wildcard admins pass through untouched.
router.param('id', guardStationParam);

// Stations
router.get('/', listStations);
router.post('/', validate(createStationSchema), createStation);

// Static routes — must all come before /:id
router.get('/summary', stationsSummary);
router.get('/available-cabinets', listAvailableCabinets);

router.get('/:id', getStation);
router.patch('/:id', validate(updateStationSchema), updateStation);
router.delete('/:id', deleteStation);

// Station admins — who is assigned to this station. Changing the assignment
// also needs users:manage: a scoped station manager must not be able to hand
// their stations to someone else, or take on more of them.
router.get('/:id/admins', listStationAdmins);
router.post('/:id/admins', requirePermission('users:manage'), validate(assignAdminsSchema), assignStationAdmins);
router.delete('/:id/admins/:userId', requirePermission('users:manage'), unassignStationAdmin);

// Analytics + sessions + faults (aggregator-backed)
router.get('/:id/analytics', getStationAnalytics);
router.get('/:id/faults', listStationFaults);
router.get('/:id/sessions', listStationSessions);
// Before /:id/sessions/:sessionId, or "live" would be taken for a session id.
router.get('/:id/sessions/live', listLiveSessions);
router.get('/:id/sessions/:sessionId', getSwapDetail);

// Cabinets (swap stations)
router.get('/:id/cabinets', listCabinets);
router.post('/:id/cabinets', validate(createCabinetSchema), addCabinet);
router.get('/:id/cabinets/:cid', getCabinet);
router.put('/:id/cabinets/:cid', validate(updateCabinetSchema), updateCabinet);
router.delete('/:id/cabinets/:cid', deleteCabinet);

// Charge boxes (charge stations)
router.get('/:id/charge-boxes', listChargeBoxes);
router.post('/:id/charge-boxes', validate(createChargeBoxSchema), addChargeBox);
router.put('/:id/charge-boxes/:cbid', validate(updateChargeBoxSchema), updateChargeBox);
router.delete('/:id/charge-boxes/:cbid', deleteChargeBox);

module.exports = router;
