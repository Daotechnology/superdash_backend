'use strict';

const { Router } = require('express');
const {
  getPermissionCatalog, listRoles, getRole, createRole, updateRole, deleteRole,
} = require('./controller');
const { createRoleSchema, updateRoleSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('roles:manage'));

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/permissions', getPermissionCatalog);

router.get('/', listRoles);
router.post('/', validate(createRoleSchema), createRole);
router.get('/:id', getRole);
router.patch('/:id', validate(updateRoleSchema), updateRole);
router.delete('/:id', deleteRole);

module.exports = router;
