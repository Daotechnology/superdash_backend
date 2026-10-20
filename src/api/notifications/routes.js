'use strict';

const { Router } = require('express');
const { listNotifications, markNotificationRead } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('notifications.view'), listNotifications);
router.patch('/:id/read', requirePermission('notifications.mark_read'), markNotificationRead);

module.exports = router;
