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
const { authenticate, adminApiKey, requirePermission } = require('../../middlewares/auth');

const router = Router();

// Gated by X-Admin-Key instead of a user JWT — this is meant to be called by
// a scheduled job (cron, every 5 min) with no browser session, so it must
// come before the router-wide authenticate() below or every call would need
// a real (expiring) user token.
router.post('/check-breaches', adminApiKey, checkBreaches);

router.use(authenticate, requirePermission('geofences:manage'));

// Static routes — must come before "/:id"
router.get('/summary', getGeofenceSummary);
router.get('/breaches', listBreaches);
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
