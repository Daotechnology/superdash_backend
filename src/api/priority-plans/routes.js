'use strict';

const { Router } = require('express');
const {
  listPlans, getPlan, createPlan, updatePlan, deletePlan, listPlansForService,
} = require('./controller');
const { createPlanSchema, updatePlanSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const {
  authenticate, requirePermission: can, priorityChargeServiceKey,
} = require('../../middlewares/auth');

const router = Router();

// Service-to-service, so it sits before the user-token check.
router.get('/internal', priorityChargeServiceKey, listPlansForService);

router.use(authenticate);

router.get('/', can('priority_plans.view'), listPlans);
router.post('/', can('priority_plans.create'), validate(createPlanSchema), createPlan);

router.get('/:id', can('priority_plans.view'), getPlan);
router.patch('/:id', can('priority_plans.edit'), validate(updatePlanSchema), updatePlan);
router.delete('/:id', can('priority_plans.delete'), deletePlan);

module.exports = router;
