'use strict';

const { Router } = require('express');
const { listSessions, getSessionsSummary } = require('./controller');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

// Fleet-wide read-only visibility spanning charge boxes and swap cabinets —
// same rationale as dashboard:view on GET /dashboard/overview, not either
// resource's own manage permission.
router.use(authenticate, requirePermission('dashboard:view'));

router.get('/summary', getSessionsSummary);
router.get('/', listSessions);

module.exports = router;
