'use strict';

const { Router } = require('express');
const { signup, login, me, logout } = require('./controller');
const { signupSchema, loginSchema } = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate } = require('../../middlewares/auth');
const { strictLimiter } = require('../../middlewares/rateLimiter');

const router = Router();

router.post('/signup', strictLimiter, validate(signupSchema), signup);
router.post('/login', strictLimiter, validate(loginSchema), login);
router.post('/logout', authenticate, logout);
router.get('/me', authenticate, me);

module.exports = router;
