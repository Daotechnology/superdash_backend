'use strict';

const { StatusCodes } = require('http-status-codes');

const config = require('../config');
const logger = require('../utils/logger');
const { AppError } = require('../utils/errors');

const ERROR_CODES = {
  BadRequestError: 'BAD_REQUEST',
  UnauthorizedError: 'UNAUTHORIZED',
  ForbiddenError: 'FORBIDDEN',
  NotFoundError: 'NOT_FOUND',
  ConflictError: 'CONFLICT',
  ValidationError: 'VALIDATION_ERROR',
  InternalError: 'INTERNAL_SERVER_ERROR',
};

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || StatusCodes.INTERNAL_SERVER_ERROR;
  let message = err.message || 'Internal Server Error';
  let code = ERROR_CODES[err.name] || 'INTERNAL_SERVER_ERROR';
  let details;

  if (err.isJoi || err.name === 'ValidationError') {
    statusCode = StatusCodes.UNPROCESSABLE_ENTITY;
    message = 'Validation failed';
    code = 'VALIDATION_ERROR';
    details = err.details?.map((d) => ({
      // Joi errors carry path; middlewares/validate.js has already turned
      // them into { field, message }.
      field: d.path?.join('.') ?? d.field,
      message: d.message.replace(/['"]/g, ''),
    }));
  }

  if (err.name === 'SyntaxError' && err.status === 400) {
    statusCode = StatusCodes.BAD_REQUEST;
    message = 'Invalid JSON payload';
    code = 'BAD_REQUEST';
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    statusCode = StatusCodes.CONFLICT;
    message = 'Duplicate value — resource already exists';
    code = 'CONFLICT';
  }

  const isOperational = err instanceof AppError && err.isOperational;

  if (!isOperational) {
    logger.error({ err, req: { method: req.method, url: req.url } }, 'Unhandled error');
  }

  const error = { code, ...(details && { details }) };

  const body = {
    success: false,
    message,
    data: null,
    error,
    // Partner API callers are told to quote this when reporting a problem, so
    // it has to survive the failure path — an error with no correlation id is
    // the one case where they most need it and we would least have it.
    ...(req.requestId && { meta: { request_id: req.requestId } }),
    ...(config.isDev && !isOperational && { stack: err.stack }),
  };

  return res.status(statusCode).json(body);
};

const notFoundHandler = (req, res) => {
  return res.status(StatusCodes.NOT_FOUND).json({
    success: false,
    message: `Route ${req.method} ${req.path} not found`,
    data: null,
    error: { code: 'NOT_FOUND' },
  });
};

module.exports = { errorHandler, notFoundHandler };
