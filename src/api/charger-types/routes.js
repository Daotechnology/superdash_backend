'use strict';

const { Router } = require('express');
const {
  listChargerTypes, listPublicChargerTypes, getSummary, getChargerType, createChargerType, updateChargerType,
  deleteChargerType, getChargerTypeImage,
  listStationAssignments, getStationAssignment, setStationAssignment,
} = require('./controller');
const {
  createChargerTypeSchema, updateChargerTypeSchema, listChargerTypesQuery,
  listStationsQuery, setStationTypesSchema,
} = require('./schema');
const { imageUpload } = require('./upload');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');
const { loadStationScope } = require('../../middlewares/stationScope');

const router = Router();

// Public, no token. The image is loaded by <img> tags, which cannot send one.
router.get('/public', validate(listChargerTypesQuery, 'query'), listPublicChargerTypes);
router.get('/:id/image', getChargerTypeImage);

router.use(authenticate);

// Static routes — must come before "/:id"
router.get('/summary', can('charger_types.view'), getSummary);

// Station assignment
router.get('/stations', can('charger_types.view'), loadStationScope, validate(listStationsQuery, 'query'), listStationAssignments);
router.get('/stations/:stationId', can('charger_types.view'), loadStationScope, getStationAssignment);
router.put('/stations/:stationId', can('charger_types.assign'), loadStationScope, validate(setStationTypesSchema), setStationAssignment);

router.get('/', can('charger_types.view'), validate(listChargerTypesQuery, 'query'), listChargerTypes);
router.post('/', can('charger_types.create'), imageUpload, validate(createChargerTypeSchema), createChargerType);

router.get('/:id', can('charger_types.view'), loadStationScope, getChargerType);
router.patch('/:id', can('charger_types.edit'), imageUpload, validate(updateChargerTypeSchema), updateChargerType);
router.delete('/:id', can('charger_types.delete'), deleteChargerType);

module.exports = router;
