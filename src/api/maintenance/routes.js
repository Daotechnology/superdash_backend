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
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('maintenance:manage'));

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/summary', getMaintenanceSummary);
router.get('/', listMaintenanceTasks);
router.post('/', validate(createTaskSchema), createMaintenanceTask);
router.get('/:id', getMaintenanceTask);
router.patch('/:id', validate(updateTaskSchema), updateMaintenanceTask);
router.delete('/:id', deleteMaintenanceTask);

module.exports = router;
