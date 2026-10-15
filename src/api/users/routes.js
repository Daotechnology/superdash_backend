'use strict';

const { Router } = require('express');
const {
  getUsersSummary, listUsers, getUser, createUser, updateUser, deleteUser,
  getUserStations, setUserStations,
} = require('./controller');
const { createUserSchema, updateUserSchema, setUserStationsSchema } = require('./schema');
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

// Station assignment, from the user's side — the same data as
// /stations/:id/admins (User.station_ids), for the Access Control screen.
router.get('/:id/stations', getUserStations);
router.put('/:id/stations', validate(setUserStationsSchema), setUserStations);

module.exports = router;
