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

// Viewing is one permission; every remote action on a physical vehicle is its
// own, so a role can be trusted to request a position without being trusted
// to stop an engine. See models/permissions.js.
const view = requirePermission('trackers.view');
const can = requirePermission;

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
router.post('/:id/immobilize', can('trackers.immobilize'), postImmobilize);
router.post('/:id/resume', can('trackers.immobilize'), postResume);
router.post('/:id/output', can('trackers.output'), validate(outputControlSchema), postOutputControl);
router.post('/:id/position-request', can('trackers.position_request'), postPositionRequest);
router.post('/:id/odometer', can('trackers.odometer'), validate(odometerSchema), postOdometer);
router.post('/:id/alarm/arm', can('trackers.alarm'), postAlarmArm);
router.post('/:id/alarm/disarm', can('trackers.alarm'), postAlarmDisarm);
router.post('/:id/voice-monitoring', can('trackers.voice_monitoring'), postVoiceMonitoring);
router.post('/:id/commands/custom', can('trackers.custom_command'), validate(customCommandSchema), postCustomCommand);
router.patch('/:id', can('trackers.edit'), validate(updateAssetSchema), updateTrackerAsset);
router.get('/', view, listTrackers);

module.exports = router;
