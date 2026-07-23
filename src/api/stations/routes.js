'use strict';

const { Router } = require('express');
const {
  listStations, stationsSummary, getStation, createStation, updateStation, deleteStation,
  listCabinets, getCabinet, addCabinet, updateCabinet, deleteCabinet,
  cabinetCommand,
  listChargeBoxes, addChargeBox, updateChargeBox, deleteChargeBox,
  listAvailableCabinets, getStationAnalytics, listStationFaults, listStationSessions, getSwapDetail,
} = require('./controller');
const {
  createStationSchema, updateStationSchema,
  createCabinetSchema, updateCabinetSchema,
  createChargeBoxSchema, updateChargeBoxSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Stations
router.get('/', listStations);
router.post('/', validate(createStationSchema), createStation);

// Static routes — must all come before /:id
router.get('/summary', stationsSummary);
router.get('/available-cabinets', listAvailableCabinets);

router.get('/:id', getStation);
router.patch('/:id', validate(updateStationSchema), updateStation);
router.delete('/:id', deleteStation);

// Analytics + sessions + faults (aggregator-backed)
router.get('/:id/analytics', getStationAnalytics);
router.get('/:id/faults', listStationFaults);
router.get('/:id/sessions', listStationSessions);
router.get('/:id/sessions/:sessionId', getSwapDetail);

// Cabinets (swap stations)
router.get('/:id/cabinets', listCabinets);
router.post('/:id/cabinets', validate(createCabinetSchema), addCabinet);
router.get('/:id/cabinets/:cid', getCabinet);
router.put('/:id/cabinets/:cid', validate(updateCabinetSchema), updateCabinet);
router.delete('/:id/cabinets/:cid', deleteCabinet);
router.post('/:id/cabinets/:cid/commands/:cmd', cabinetCommand);

// Charge boxes (charge stations)
router.get('/:id/charge-boxes', listChargeBoxes);
router.post('/:id/charge-boxes', validate(createChargeBoxSchema), addChargeBox);
router.put('/:id/charge-boxes/:cbid', validate(updateChargeBoxSchema), updateChargeBox);
router.delete('/:id/charge-boxes/:cbid', deleteChargeBox);

module.exports = router;
