'use strict';

const { Router } = require('express');
const authRoutes = require('./auth/routes');
const adminRoutes = require('./admin/routes');
const stationRoutes = require('./stations/routes');
const swapBoxRoutes = require('./swap-boxes/routes');
const chargeBoxRoutes = require('./charge-boxes/routes');
const cabinetRoutes = require('./cabinets/routes');
const batteryRoutes = require('./batteries/routes');
const faultRoutes = require('./faults/routes');
const trackerRoutes = require('./trackers/routes');
const fleetRoutes = require('./fleets/routes');
const geofenceRoutes = require('./geofences/routes');
const notificationRoutes = require('./notifications/routes');

const router = Router();

router.use('/auth', authRoutes);
router.use('/admin', adminRoutes);
router.use('/stations', stationRoutes);
router.use('/swap-boxes', swapBoxRoutes);
router.use('/charge-boxes', chargeBoxRoutes);
router.use('/cabinets', cabinetRoutes);
router.use('/batteries', batteryRoutes);
router.use('/faults', faultRoutes);
router.use('/trackers', trackerRoutes);
router.use('/fleets', fleetRoutes);
router.use('/geofences', geofenceRoutes);
router.use('/notifications', notificationRoutes);

module.exports = router;
