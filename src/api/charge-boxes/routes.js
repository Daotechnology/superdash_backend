'use strict';

const { Router } = require('express');
const {
  listChargeBoxes, getChargeBox, getChargeBoxSummary,
  chargeBoxCommand, listChargeSessions, getChargeSessionDetail,
} = require('./controller');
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

module.exports = router;
