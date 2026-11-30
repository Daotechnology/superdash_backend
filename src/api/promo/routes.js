'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note. Deleting
// this directory and the two promoRoutes lines in src/api/index.js removes the
// whole feature; nothing else imports it.

const { Router } = require('express');
const {
  listStations, getAvailability, submitSignup, listSignups, resyncSheet,
} = require('./controller');
const { signupSchema, availabilityQuerySchema, listQuerySchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { publicFormLimiter } = require('../../middlewares/rateLimiter');

const router = Router();

// ─── Public: everything the campaign landing page needs ──────────────────────
// All three are unauthenticated. The two reads take no write action and expose
// only the station list and which hours are still free, which is exactly what
// the page is there to advertise.

// No parameters and no validation — it returns the same five stations to
// everyone, and having the form fetch them beats hard-coding names that then
// drift from the ones the signup endpoint will accept.
router.get('/stations', listStations);

router.get('/availability', validate(availabilityQuerySchema, 'query'), getAvailability);

// publicFormLimiter (10 per 15 min per IP) rather than the app-wide default,
// because an open write endpoint on a public marketing page is the most
// attractive thing in this service to point a script at. Applied only to the
// write — rate-limiting the availability lookup would break the page for
// anyone browsing slots before deciding.
router.post('/signup', publicFormLimiter, validate(signupSchema), submitSignup);

// ─── Authenticated: the operator's view ──────────────────────────────────────
// Reuses dashboard:view rather than introducing a promo-specific permission.
// role.js validates every stored permission string against its PERMISSIONS
// list, so a 'promo:manage' added now would still be sitting in seeded role
// documents after this feature is deleted — and would then fail validation the
// next time one of those roles was saved. Not worth it for a campaign measured
// in weeks.
router.use(authenticate, requirePermission('dashboard.view'));

router.get('/signups', validate(listQuerySchema, 'query'), listSignups);
router.post('/resync', resyncSheet);

module.exports = router;
