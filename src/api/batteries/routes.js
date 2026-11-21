'use strict';

const { Router } = require('express');
const {
  getBatterySummary, listBatteries, getBatteryDetail, getBatteryHistory,
  getBatteryGeofences, addBatteryGeofence, removeBatteryGeofence,
} = require('./controller');
const { addGeofenceSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { NotFoundError } = require('../../utils/errors');

const router = Router();

router.use(authenticate);

const view = requirePermission('batteries.view');

router.get('/summary', view, getBatterySummary);
router.get('/', view, listBatteries);
router.get('/:batteryId', view, getBatteryDetail);
router.get('/:batteryId/history', view, getBatteryHistory);

// Geofencing a battery is assigning it to a zone, the same as a tracker
// (POST /geofences/:id/assets also works with battery IDs).
router.get('/:batteryId/geofences', view, requirePermission('geofences.view'), getBatteryGeofences);
router.post(
  '/:batteryId/geofences',
  view,
  requirePermission('geofences.assign_assets'),
  validate(addGeofenceSchema),
  addBatteryGeofence,
);
router.delete(
  '/:batteryId/geofences/:geofenceId',
  view,
  requirePermission('geofences.assign_assets'),
  (req, res, next) => (/^[0-9a-f]{24}$/i.test(req.params.geofenceId)
    ? next()
    : next(new NotFoundError('Battery is not in this geofence'))),
  removeBatteryGeofence,
);

module.exports = router;
