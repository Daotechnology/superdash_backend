'use strict';

const { Router } = require('express');
const {
  listStations, stationsSummary, getStation, createStation, updateStation, deleteStation,
  listCabinets, getCabinet, addCabinet, updateCabinet, deleteCabinet,
  listChargeBoxes, addChargeBox, updateChargeBox, deleteChargeBox,
  listAvailableCabinets, getStationAnalytics, listStationFaults, listStationSessions, getSwapDetail,
  listStationAdmins, assignStationAdmins, unassignStationAdmin,
  listLiveSessions, setPriorityCharging,
} = require('./controller');
const {
  priorityChargingSchema, assignAdminsSchema, createStationSchema, updateStationSchema,
  createCabinetSchema, updateCabinetSchema,
  createChargeBoxSchema, updateChargeBoxSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');
const { loadStationScope, guardStationParam } = require('../../middlewares/stationScope');
const { listPublicStations, publicStationsQuery } = require('./public');
const {
  getAvailability, putAvailability, putException, deleteException, availabilitySchema, exceptionSchema,
} = require('./availability');

const router = Router();

// Public, no token — see ./public.js. Registered before the auth middleware.
router.get('/public', validate(publicStationsQuery, 'query'), listPublicStations);

// Every route names its own permission (models/permissions.js). Routes nested
// under a station still pass the station scope check below.
router.use(authenticate, loadStationScope);

// Every /:id route is limited to the stations assigned to the caller — see
// middlewares/stationScope.js. Wildcard admins pass through untouched.
router.param('id', guardStationParam);

// Stations
router.get('/', can('stations.view'), listStations);
router.post('/', can('stations.create'), validate(createStationSchema), createStation);

// Static routes — must all come before /:id
router.get('/summary', can('stations.view'), stationsSummary);
router.get('/available-cabinets', can('cabinets.view'), listAvailableCabinets);

router.get('/:id', can('stations.view'), getStation);
router.patch('/:id', can('stations.edit'), validate(updateStationSchema), updateStation);

// Priority Charge opening hours ("Edit Availability") — see ./availability.js
router.get('/:id/availability', can('stations.view'), getAvailability);
router.put('/:id/availability', can('stations.edit'), validate(availabilitySchema), putAvailability);
router.post('/:id/availability/exceptions', can('stations.edit'), validate(exceptionSchema), putException);
router.delete('/:id/availability/exceptions/:date', can('stations.edit'), deleteException);
router.delete('/:id', can('stations.delete'), deleteStation);
router.patch('/:id/priority-charging', can('stations.manage_priority'), validate(priorityChargingSchema), setPriorityCharging);

// Station admins — who is assigned to this station. Changing the assignment
// is its own permission: a scoped station manager must not be able to hand
// their stations to someone else, or take on more of them.
router.get('/:id/admins', can('stations.view'), listStationAdmins);
router.post('/:id/admins', can('stations.assign_admins'), validate(assignAdminsSchema), assignStationAdmins);
router.delete('/:id/admins/:userId', can('stations.assign_admins'), unassignStationAdmin);

// Analytics + sessions + faults (aggregator-backed)
router.get('/:id/analytics', can('stations.view'), getStationAnalytics);
router.get('/:id/faults', can('stations.view'), listStationFaults);
router.get('/:id/sessions', can('sessions.view'), listStationSessions);
// Before /:id/sessions/:sessionId, or "live" would be taken for a session id.
router.get('/:id/sessions/live', can('sessions.view'), listLiveSessions);
router.get('/:id/sessions/:sessionId', can('sessions.view'), getSwapDetail);

// Cabinets (swap stations)
router.get('/:id/cabinets', can('cabinets.view'), listCabinets);
router.post('/:id/cabinets', can('cabinets.create'), validate(createCabinetSchema), addCabinet);
router.get('/:id/cabinets/:cid', can('cabinets.view'), getCabinet);
router.put('/:id/cabinets/:cid', can('cabinets.edit'), validate(updateCabinetSchema), updateCabinet);
router.delete('/:id/cabinets/:cid', can('cabinets.delete'), deleteCabinet);

// Charge boxes (charge stations)
router.get('/:id/charge-boxes', can('charge_boxes.view'), listChargeBoxes);
router.post('/:id/charge-boxes', can('charge_boxes.create'), validate(createChargeBoxSchema), addChargeBox);
router.put('/:id/charge-boxes/:cbid', can('charge_boxes.edit'), validate(updateChargeBoxSchema), updateChargeBox);
router.delete('/:id/charge-boxes/:cbid', can('charge_boxes.delete'), deleteChargeBox);

module.exports = router;
