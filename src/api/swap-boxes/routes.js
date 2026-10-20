'use strict';

const { Router } = require('express');
const { getSwapBoxSummary, listProviders } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('swap_boxes.view'));

router.get('/summary', getSwapBoxSummary);
router.get('/providers', listProviders);

module.exports = router;
