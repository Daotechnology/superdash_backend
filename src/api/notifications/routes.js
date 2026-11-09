'use strict';

const { Router } = require('express');
const { listNotifications, markNotificationRead } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { loadStationScope } = require('../../middlewares/stationScope');

const router = Router();

router.use(authenticate);

router.get('/', requirePermission('notifications.view'), loadStationScope, listNotifications);
router.patch('/:id/read', requirePermission('notifications.mark_read'), markNotificationRead);

module.exports = router;
