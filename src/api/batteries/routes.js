'use strict';

const { Router } = require('express');
const { getBatteryDetail, listBatteries } = require('./controller');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.get('/', listBatteries);
router.get('/:batteryId', getBatteryDetail);

module.exports = router;
