'use strict';

const { Router } = require('express');
const {
  listFleets, createFleet, getFleet, updateFleet, deleteFleet,
  listUnassignedAssets, assignAssets, unassignAsset,
  getChargeReportSummary, listChargeReport,
} = require('./controller');
const {
  createFleetSchema, updateFleetSchema, assignAssetsSchema, chargeReportQuerySchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes — must come before "/:id"
router.get('/unassigned-assets', can('fleets.view'), listUnassignedAssets);

router.get('/', can('fleets.view'), listFleets);
router.post('/', can('fleets.create'), validate(createFleetSchema), createFleet);

router.get('/:id', can('fleets.view'), getFleet);
router.patch('/:id', can('fleets.edit'), validate(updateFleetSchema), updateFleet);
router.delete('/:id', can('fleets.delete'), deleteFleet);

router.post('/:id/assets', can('fleets.assign_assets'), validate(assignAssetsSchema), assignAssets);
router.delete('/:id/assets/:assetId', can('fleets.assign_assets'), unassignAsset);

// EV Charge Report
router.get('/:id/charge-report/summary', can('fleets.view_charge_report'), validate(chargeReportQuerySchema, 'query'), getChargeReportSummary);
router.get('/:id/charge-report', can('fleets.view_charge_report'), validate(chargeReportQuerySchema, 'query'), listChargeReport);

module.exports = router;
