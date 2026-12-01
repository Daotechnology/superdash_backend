'use strict';

const { Router } = require('express');

const { validate } = require('../../middlewares/validate');
const {
  authenticate, requirePermission: can, priorityChargeServiceKey,
} = require('../../middlewares/auth');

const {
  listPlans,
  getPlan,
  createPlan,
  updatePlan,
  deletePlan,
  listPlansForService,
  getSessionPricing,
  updateSessionPricing,
  sessionPricingForService,
} = require('./controller');
const { createPlanSchema, updatePlanSchema, sessionPricingSchema } = require('./schema');

const router = Router();

// Service-to-service, so it sits before the user-token check.
router.get('/internal', priorityChargeServiceKey, listPlansForService);
router.get('/internal/pay-per-session', priorityChargeServiceKey, sessionPricingForService);

router.use(authenticate);

router.get('/', can('priority_plans.view'), listPlans);
router.post('/', can('priority_plans.create'), validate(createPlanSchema), createPlan);

// Pay per session: one price for customers without a subscription. Before
// /:id so "pay-per-session" is not taken for a plan id.
router.get('/pay-per-session', can('priority_plans.view'), getSessionPricing);
router.put(
  '/pay-per-session',
  can('priority_plans.edit'),
  validate(sessionPricingSchema),
  updateSessionPricing,
);

router.get('/:id', can('priority_plans.view'), getPlan);
router.patch('/:id', can('priority_plans.edit'), validate(updatePlanSchema), updatePlan);
router.delete('/:id', can('priority_plans.delete'), deletePlan);

module.exports = router;
