'use strict';

const { Router } = require('express');
const { getBatteryDetail, listBatteries } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('batteries.view'));

router.get('/', listBatteries);
router.get('/:batteryId', getBatteryDetail);

module.exports = router;
