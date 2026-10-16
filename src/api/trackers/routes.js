'use strict';

const { Router } = require('express');
const {
  getTrackerSummary,
  listTrackers,
  getTrackerByName,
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
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Two tiers, not one blanket permission: trackers:view covers read-only
// dashboard access, trackers:command gates everything that either issues a
// remote action to a physical vehicle or edits its Fleet Asset metadata —
// a meaningfully higher trust tier than just looking at the map.
const view = requirePermission('trackers:view');
const command = requirePermission('trackers:command');

// Static routes before ":id" — Express matches by registration order, so
// "/trips" must come first or it'd be swallowed by "/:id".
// No standalone GET "/:id" — /:id/history is a superset (asset header +
// period stats) so there's one asset-details endpoint, not two.
router.get('/summary', view, getTrackerSummary);
router.get('/trips', view, getFleetTrips);
router.get('/by-name/:name', view, getTrackerByName);
router.get('/:id/history', view, getTrackerHistory);
router.get('/:id/report', view, getTrackerReport);
router.get('/:id/trips', view, getTrackerTrips);
router.get('/:id/timeline', view, getTrackerTimeline);
router.post('/:id/immobilize', command, postImmobilize);
router.post('/:id/resume', command, postResume);
router.post('/:id/output', command, validate(outputControlSchema), postOutputControl);
router.post('/:id/position-request', command, postPositionRequest);
router.post('/:id/odometer', command, validate(odometerSchema), postOdometer);
router.post('/:id/alarm/arm', command, postAlarmArm);
router.post('/:id/alarm/disarm', command, postAlarmDisarm);
router.post('/:id/voice-monitoring', command, postVoiceMonitoring);
router.post('/:id/commands/custom', command, validate(customCommandSchema), postCustomCommand);
router.patch('/:id', command, validate(updateAssetSchema), updateTrackerAsset);
router.get('/', view, listTrackers);

module.exports = router;
