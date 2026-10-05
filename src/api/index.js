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
const ocppLogRoutes = require('./ocpp-logs/routes');
const maintenanceRoutes = require('./maintenance/routes');
const userRoutes = require('./users/routes');
const roleRoutes = require('./roles/routes');
const performanceRoutes = require('./performance/routes');
const dashboardRoutes = require('./dashboard/routes');
const sessionRoutes = require('./sessions/routes');
const financeRoutes = require('./finance/routes');
// TEMPORARY — Independence Day campaign (October 2026). Delete this line and
// src/api/promo/ + src/models/promoSignup.js to remove the feature entirely.
const promoRoutes = require('./promo/routes');
const apiClientRoutes = require('./api-clients/routes');

const router = Router();

router.use('/auth', authRoutes);
router.use('/admin', adminRoutes);
router.use('/users', userRoutes);
router.use('/roles', roleRoutes);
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
router.use('/ocpp-logs', ocppLogRoutes);
router.use('/maintenance', maintenanceRoutes);
router.use('/performance', performanceRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/sessions', sessionRoutes);
router.use('/finance', financeRoutes);
// Issuing and revoking the keys that open /api/public/v1 to third parties.
router.use('/api-clients', apiClientRoutes);
router.use('/promo', promoRoutes); // TEMPORARY — campaign, see above

module.exports = router;
