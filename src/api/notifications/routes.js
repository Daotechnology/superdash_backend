'use strict';

const { Router } = require('express');
const { listNotifications, markNotificationRead } = require('./controller');
const { authenticate } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.get('/', listNotifications);
router.patch('/:id/read', markNotificationRead);

module.exports = router;
