'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note. Deleting
// this directory and the one promoRoutes line in src/api/index.js removes the
// whole feature; nothing else imports it.

const { Router } = require('express');
const { submitSignup, listSignups, resyncSheet } = require('./controller');
const { signupSchema, listQuerySchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { strictLimiter } = require('../../middlewares/rateLimiter');

const router = Router();

// Public and unauthenticated — this is the endpoint the campaign landing page
// posts to. strictLimiter (10 per 15 min per IP) rather than the app-wide
// default, because an open write endpoint on a public marketing page is the
// most attractive thing in this service to point a script at.
router.post('/signup', strictLimiter, validate(signupSchema), submitSignup);

// Reuses dashboard:view rather than introducing a promo-specific permission.
// role.js validates every stored permission string against its PERMISSIONS
// list, so a 'promo:manage' added now would still be sitting in seeded role
// documents after this feature is deleted — and would then fail validation the
// next time one of those roles was saved. Not worth it for a campaign measured
// in weeks.
router.use(authenticate, requirePermission('dashboard:view'));

router.get('/signups', validate(listQuerySchema, 'query'), listSignups);
router.post('/resync', resyncSheet);

module.exports = router;
