'use strict';

const { Router } = require('express');
const { getDashboardOverview, getDashboardAssets } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// The overview spans vehicles, stations and alerts, so it can't sit behind
// any single resource permission. dashboard:view is its own read-only tier —
// seeing fleet-wide counts and positions is a lower bar than managing
// stations or commanding a vehicle, and shouldn't require either.
const view = requirePermission('dashboard:view');

router.get('/overview', view, getDashboardOverview);
router.get('/assets', view, getDashboardAssets);

module.exports = router;
