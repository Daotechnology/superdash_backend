'use strict';

const { Router } = require('express');
const { getSwapBoxSummary, listProviders } = require('./controller');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.get('/summary', getSwapBoxSummary);
router.get('/providers', listProviders);

module.exports = router;
