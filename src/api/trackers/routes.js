'use strict';

const { Router } = require('express');
const {
  getTrackerSummary,
  listTrackers,
  updateTrackerAsset,
  postImmobilize,
  postResume,
  postOutputControl,
  postPositionRequest,
  postOdometer,
  postAlarmArm,
  postAlarmDisarm,
  postVoiceMonitoring,
  postCustomCommand,
  getTrackerHistory,
  getTrackerReport,
  getTrackerTrips,
  getFleetTrips,
  getTrackerTimeline,
} = require('./controller');
const { updateAssetSchema } = require('../fleets/schema');
const { outputControlSchema, odometerSchema, customCommandSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes before ":id" — Express matches by registration order, so
// "/trips" must come first or it'd be swallowed by "/:id".
// No standalone GET "/:id" — /:id/history is a superset (asset header +
// period stats) so there's one asset-details endpoint, not two.
router.get('/summary', getTrackerSummary);
router.get('/trips', getFleetTrips);
router.get('/:id/history', getTrackerHistory);
router.get('/:id/report', getTrackerReport);
router.get('/:id/trips', getTrackerTrips);
router.get('/:id/timeline', getTrackerTimeline);
router.post('/:id/immobilize', postImmobilize);
router.post('/:id/resume', postResume);
router.post('/:id/output', validate(outputControlSchema), postOutputControl);
router.post('/:id/position-request', postPositionRequest);
router.post('/:id/odometer', validate(odometerSchema), postOdometer);
router.post('/:id/alarm/arm', postAlarmArm);
router.post('/:id/alarm/disarm', postAlarmDisarm);
router.post('/:id/voice-monitoring', postVoiceMonitoring);
router.post('/:id/commands/custom', validate(customCommandSchema), postCustomCommand);
router.patch('/:id', validate(updateAssetSchema), updateTrackerAsset);
router.get('/', listTrackers);

module.exports = router;
