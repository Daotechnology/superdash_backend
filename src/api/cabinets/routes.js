'use strict';

const { Router } = require('express');
const { cabinetCommand } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('cabinets.command'));

router.post('/:cid/commands/:cmd', cabinetCommand);

module.exports = router;
