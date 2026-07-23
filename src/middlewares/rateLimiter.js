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

const strictLimiter = rateLimit({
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

module.exports = { defaultLimiter, strictLimiter };
