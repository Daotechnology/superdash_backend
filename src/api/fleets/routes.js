'use strict';

const { Router } = require('express');
const {
  listFleets, createFleet, getFleet, updateFleet, deleteFleet,
  listUnassignedAssets, assignAssets, unassignAsset,
} = require('./controller');
const {
  createFleetSchema, updateFleetSchema, assignAssetsSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('fleets:manage'));

// Static routes — must come before "/:id"
router.get('/unassigned-assets', listUnassignedAssets);

router.get('/', listFleets);
router.post('/', validate(createFleetSchema), createFleet);

router.get('/:id', getFleet);
router.patch('/:id', validate(updateFleetSchema), updateFleet);
router.delete('/:id', deleteFleet);

router.post('/:id/assets', validate(assignAssetsSchema), assignAssets);
router.delete('/:id/assets/:assetId', unassignAsset);

module.exports = router;
