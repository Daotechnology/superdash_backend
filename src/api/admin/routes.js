'use strict';

const { Router } = require('express');
const { registerUser, listUsers } = require('./controller');
const { registerUserSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { adminApiKey } = require('../../middlewares/auth');

const router = Router();

router.use(adminApiKey);

router.post('/users', validate(registerUserSchema), registerUser);
router.get('/users', listUsers);

module.exports = router;
