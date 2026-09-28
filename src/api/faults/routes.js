'use strict';

const { Router } = require('express');
const { getFaultSummary, listFaults, getFaultDetail } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('faults:manage'));

router.get('/summary', getFaultSummary);
router.get('/:faultId', getFaultDetail);
router.get('/', listFaults);

module.exports = router;
