'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');
const { UnauthorizedError, ForbiddenError } = require('../utils/errors');

const authenticate = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new UnauthorizedError('No token provided');
  }

  const token = header.slice(7);

  try {
    req.user = jwt.verify(token, config.jwt.secret);
  } catch {
    throw new UnauthorizedError('Invalid or expired token');
  }

  return next();
};

const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    throw new ForbiddenError('Admin access required');
  }
  return next();
};

const adminApiKey = (req, res, next) => {
  const key = req.headers['x-admin-key'];
  if (!key || key !== config.admin.apiKey) {
    throw new ForbiddenError('Invalid admin key');
  }
  return next();
};

module.exports = { authenticate, requireAdmin, adminApiKey };
