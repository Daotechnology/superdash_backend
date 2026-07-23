'use strict';

const { Router } = require('express');
const {
  listGeofences, createGeofence, getGeofenceSummary, listBreaches,
  getGeofence, listZoneAssets, updateGeofence, deleteGeofence,
  assignAssets, unassignAsset, getAssetGeofences,
  checkBreaches,
} = require('./controller');
const {
  createGeofenceSchema, updateGeofenceSchema, assignAssetsSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes — must come before "/:id"
router.get('/summary', getGeofenceSummary);
router.get('/breaches', listBreaches);
router.post('/check-breaches', checkBreaches);
router.get('/assets/:assetId', getAssetGeofences);

router.get('/', listGeofences);
router.post('/', validate(createGeofenceSchema), createGeofence);

router.get('/:id', getGeofence);
router.get('/:id/assets', listZoneAssets);
router.patch('/:id', validate(updateGeofenceSchema), updateGeofence);
router.delete('/:id', deleteGeofence);

router.post('/:id/assets', validate(assignAssetsSchema), assignAssets);
router.delete('/:id/assets/:assetId', unassignAsset);

module.exports = router;
