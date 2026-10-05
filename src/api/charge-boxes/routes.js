'use strict';

const { Router } = require('express');
const {
  listChargeBoxes, getChargeBox, getChargeBoxSummary,
  chargeBoxCommand, listChargeSessions, getChargeSessionDetail,
  updateChargeBox, moveChargeBox, removeChargeBox,
} = require('./controller');
const { validate } = require('../../middlewares/validate');
const { updateChargeBoxSchema, moveChargeBoxSchema } = require('./schema');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('charge_boxes:manage'));

// Static routes must come before /:cbid.
router.get('/summary', getChargeBoxSummary);
router.get('/sessions', listChargeSessions);
router.get('/sessions/:id', getChargeSessionDetail);
router.get('/', listChargeBoxes);
router.get('/:cbid', getChargeBox);
router.post('/:cbid/commands/:cmd', chargeBoxCommand);

// Writes. The station move is its own route rather than a field on the
// update body: it re-attributes every session the box has recorded, which
// is not something to do by accident while correcting a name.
router.patch('/:cbid', validate(updateChargeBoxSchema), updateChargeBox);
router.patch('/:cbid/station', validate(moveChargeBoxSchema), moveChargeBox);
router.delete('/:cbid', removeChargeBox);

module.exports = router;
