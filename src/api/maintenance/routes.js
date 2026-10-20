'use strict';

const { Router } = require('express');
const {
  getMaintenanceSummary,
  listMaintenanceTasks,
  createMaintenanceTask,
  getMaintenanceTask,
  updateMaintenanceTask,
  deleteMaintenanceTask,
} = require('./controller');
const { createTaskSchema, updateTaskSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/summary', can('maintenance.view'), getMaintenanceSummary);
router.get('/', can('maintenance.view'), listMaintenanceTasks);
router.post('/', can('maintenance.create'), validate(createTaskSchema), createMaintenanceTask);
router.get('/:id', can('maintenance.view'), getMaintenanceTask);
router.patch('/:id', can('maintenance.edit'), validate(updateTaskSchema), updateMaintenanceTask);
router.delete('/:id', can('maintenance.delete'), deleteMaintenanceTask);

module.exports = router;
