'use strict';

const { Router } = require('express');
const { listOcppLogs, getOcppLog } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('ocpp_logs.view'));

router.get('/:id', getOcppLog);
router.get('/', listOcppLogs);

module.exports = router;
