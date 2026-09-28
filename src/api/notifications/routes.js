'use strict';

const { Router } = require('express');
const { listNotifications, markNotificationRead } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('notifications:manage'));

router.get('/', listNotifications);
router.patch('/:id/read', markNotificationRead);

module.exports = router;
