'use strict';

const { Router } = require('express');
const {
  signup, login, refresh, me, logout, logoutAll, listSessions, revokeSession,
  forgotPassword, resetPassword, updateProfile, changePassword,
} = require('./controller');
const {
  signupSchema, loginSchema, refreshSchema, logoutSchema,
  forgotPasswordSchema, resetPasswordSchema, updateProfileSchema, changePasswordSchema,
} = require('./schema');
const { validate } = require('../../middlewares/validate');
const { authenticate } = require('../../middlewares/auth');
const { strictLimiter, refreshLimiter } = require('../../middlewares/rateLimiter');

const router = Router();

router.post('/signup', strictLimiter, validate(signupSchema), signup);
router.post('/login', strictLimiter, validate(loginSchema), login);

// Unauthenticated by design: it has to work once the access token has expired,
// which is the only time a client needs it. The refresh token IS the
// credential here.
//
// Its own limiter, not login's — see refreshLimiter. Refreshes come from
// software on a timer and several staff can share one office IP, so login's
// ten-per-window ceiling would lock out a floor of legitimate users.
router.post('/refresh', refreshLimiter, validate(refreshSchema), refresh);

// authenticate stays on logout even though the refresh token identifies the
// session on its own: it is what lets us check the token being revoked belongs
// to the caller, so a stolen token cannot be used to sign its owner out.
router.post('/logout', authenticate, validate(logoutSchema), logout);
router.post('/logout-all', authenticate, logoutAll);

router.get('/sessions', authenticate, listSessions);
router.delete('/sessions/:family', authenticate, revokeSession);

router.get('/me', authenticate, me);
router.patch('/me', authenticate, validate(updateProfileSchema), updateProfile);

// Password. forgot/reset are unauthenticated by nature and share login's
// strict limiter — the reset code is short, so guessing has to stay slow.
router.post('/forgot-password', strictLimiter, validate(forgotPasswordSchema), forgotPassword);
router.post('/reset-password', strictLimiter, validate(resetPasswordSchema), resetPassword);
router.post('/change-password', authenticate, strictLimiter, validate(changePasswordSchema), changePassword);

module.exports = router;
