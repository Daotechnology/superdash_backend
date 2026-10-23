'use strict';

const { Router } = require('express');
const {
  getUsersSummary, listUsers, getUser, createUser, updateUser, deleteUser, resendWelcome,
  getUserStations, setUserStations,
} = require('./controller');
const { createUserSchema, updateUserSchema, setUserStationsSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

// Static routes before ":id" — same ordering reason as elsewhere in this
// codebase: Express matches by registration order.
router.get('/summary', can('users.view'), getUsersSummary);

router.get('/', can('users.view'), listUsers);
router.post('/', can('users.create'), validate(createUserSchema), createUser);
router.get('/:id', can('users.view'), getUser);
router.patch('/:id', can('users.edit'), validate(updateUserSchema), updateUser);
router.delete('/:id', can('users.delete'), deleteUser);
router.post('/:id/resend-welcome', can('users.resend_welcome'), resendWelcome);

// Station assignment, from the user's side — the same data as
// /stations/:id/admins (User.station_ids), for the Access Control screen.
router.get('/:id/stations', can('users.view'), getUserStations);
router.put('/:id/stations', can('users.assign_stations'), validate(setUserStationsSchema), setUserStations);

module.exports = router;
