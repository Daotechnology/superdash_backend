'use strict';

const rateLimit = require('express-rate-limit');
const { StatusCodes } = require('http-status-codes');

const config = require('../config');

const defaultLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests, please try again later.',
  },
  statusCode: StatusCodes.TOO_MANY_REQUESTS,
});

// Login, signup and the password routes. Counts failed attempts only
// (skipSuccessfulRequests), so a whole office signing in from one address
// never runs it out, while guessing a password stays at 30 tries per 15
// minutes.
const strictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many attempts, please try again later.',
  },
  statusCode: StatusCodes.TOO_MANY_REQUESTS,
});

// POST /auth/refresh needs its own ceiling, between the other two.
//
// strictLimiter (30 failed per 15 min) is right for login, where a human types a
// password, and wrong here. Refreshes are made by software, once per access
// token lifetime, by every signed-in client — and an office behind one NAT
// shares an IP. Twenty people on 15-minute access tokens produce twenty
// refreshes per window from one address, which strictLimiter would reject as
// an attack. Generous enough for a floor of staff, still far below what
// guessing a 256-bit token would need.
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many token refreshes, please try again shortly.',
  },
  statusCode: StatusCodes.TOO_MANY_REQUESTS,
});

// Public forms (promo signup), where abuse is successful submissions: every
// request counts, 10 per 15 minutes per address.
const publicFormLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many attempts, please try again later.',
  },
  statusCode: StatusCodes.TOO_MANY_REQUESTS,
});

module.exports = {
  defaultLimiter, strictLimiter, refreshLimiter, publicFormLimiter,
};
