'use strict';

const { Router } = require('express');
const {
  listChargeBoxes, getChargeBox, getChargeBoxSummary,
  chargeBoxCommand, listChargeSessions, getChargeSessionDetail,
  updateChargeBox, moveChargeBox, removeChargeBox, getLiveSession,
} = require('./controller');
const { validate } = require('../../middlewares/validate');
const {
  updateChargeBoxSchema, moveChargeBoxSchema, chargeBoxQualifierSchema,
} = require('./schema');
const { authenticate, requirePermission: can, requirePermissionFor } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Start, stop and restart are separate permissions on one route.
const commandPermission = requirePermissionFor('cmd', {
  start: 'charge_boxes.start_session',
  stop: 'charge_boxes.stop_session',
  restart: 'charge_boxes.restart',
});

// Static routes must come before /:cbid.
router.get('/summary', can('charge_boxes.view'), getChargeBoxSummary);
router.get('/sessions', can('sessions.view'), listChargeSessions);
router.get('/sessions/live/:id', can('sessions.view'), getLiveSession);
router.get('/sessions/:id', can('sessions.view'), getChargeSessionDetail);
router.get('/', can('charge_boxes.view'), listChargeBoxes);
router.get('/:cbid', can('charge_boxes.view'), getChargeBox);
router.post('/:cbid/commands/:cmd', commandPermission, chargeBoxCommand);

// Writes. The station move is its own route rather than a field on the
// update body: it re-attributes every session the box has recorded, which
// is not something to do by accident while correcting a name.
//
// :cbid is a record id or a chargebox id. The latter does not identify a row
// on its own — the unique index is { station_id, chargebox_id } — so these
// take ?station_id= to say which attachment is meant. See
// resolveChargeBoxForWrite.
router.patch(
  '/:cbid',
  can('charge_boxes.edit'),
  validate(chargeBoxQualifierSchema, 'query'),
  validate(updateChargeBoxSchema),
  updateChargeBox,
);
router.patch('/:cbid/station', can('charge_boxes.move'), validate(moveChargeBoxSchema), moveChargeBox);
router.delete('/:cbid', can('charge_boxes.delete'), validate(chargeBoxQualifierSchema, 'query'), removeChargeBox);

module.exports = router;
