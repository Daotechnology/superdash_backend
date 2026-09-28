'use strict';

const { Router } = require('express');
const {
  getUsersSummary, listUsers, getUser, createUser, updateUser, deleteUser,
} = require('./controller');
const { createUserSchema, updateUserSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('users:manage'));

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/summary', getUsersSummary);

router.get('/', listUsers);
router.post('/', validate(createUserSchema), createUser);
router.get('/:id', getUser);
router.patch('/:id', validate(updateUserSchema), updateUser);
router.delete('/:id', deleteUser);

module.exports = router;
