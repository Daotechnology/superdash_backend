'use strict';

const { Router } = require('express');
const { getPerformanceReport } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('performance:view'));

router.get('/report', getPerformanceReport);

module.exports = router;
