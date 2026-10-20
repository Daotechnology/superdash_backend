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
const { authenticate, adminApiKey, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

// Gated by X-Admin-Key instead of a user JWT — this is meant to be called by
// a scheduled job (cron, every 5 min) with no browser session, so it must
// come before the router-wide authenticate() below or every call would need
// a real (expiring) user token.
router.post('/check-breaches', adminApiKey, checkBreaches);

router.use(authenticate);

// Static routes — must come before "/:id"
router.get('/summary', can('geofences.view'), getGeofenceSummary);
router.get('/breaches', can('geofences.view'), listBreaches);
router.get('/assets/:assetId', can('geofences.view'), getAssetGeofences);

router.get('/', can('geofences.view'), listGeofences);
router.post('/', can('geofences.create'), validate(createGeofenceSchema), createGeofence);

router.get('/:id', can('geofences.view'), getGeofence);
router.get('/:id/assets', can('geofences.view'), listZoneAssets);
router.patch('/:id', can('geofences.edit'), validate(updateGeofenceSchema), updateGeofence);
router.delete('/:id', can('geofences.delete'), deleteGeofence);

router.post('/:id/assets', can('geofences.assign_assets'), validate(assignAssetsSchema), assignAssets);
router.delete('/:id/assets/:assetId', can('geofences.assign_assets'), unassignAsset);

module.exports = router;
