'use strict';

const { Router } = require('express');
const { cabinetCommand } = require('./controller');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.post('/:cid/commands/:cmd', cabinetCommand);

module.exports = router;
