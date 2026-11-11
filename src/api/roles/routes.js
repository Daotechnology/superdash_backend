'use strict';

const { Router } = require('express');
const {
  getPermissionCatalog, listRoles, getRole, createRole, updateRole, deleteRole,
} = require('./controller');
const { createRoleSchema, updateRoleSchema, ROLE_FIELDS } = require('./schema');

// Records body fields a role update doesn't understand before validation
// strips them, so the response can say what was ignored instead of
// reporting success while silently dropping part of the request.
const noteUnknownFields = (req, res, next) => {
  req.ignoredFields = Object.keys(req.body ?? {}).filter((k) => !ROLE_FIELDS.includes(k));
  next();
};
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/permissions', can('roles.view'), getPermissionCatalog);

router.get('/', can('roles.view'), listRoles);
router.post('/', can('roles.create'), validate(createRoleSchema), createRole);
router.get('/:id', can('roles.view'), getRole);
router.patch('/:id', can('roles.edit'), noteUnknownFields, validate(updateRoleSchema), updateRole);
router.delete('/:id', can('roles.delete'), deleteRole);

module.exports = router;
