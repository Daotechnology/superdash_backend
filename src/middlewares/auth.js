'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');
const { UnauthorizedError, ForbiddenError } = require('../utils/errors');
const userModel = require('../models/user');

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

  // Presence stamp for the Access Control "Active Now" tile — best-effort,
  // never blocks or fails the request it's riding on.
  userModel.touchActive(req.user.id).catch(() => {});

  return next();
};

// Permissions are embedded in the JWT at login (see api/auth/controller.js's
// signToken) rather than looked up per request — a role's permission list
// changing mid-session only takes effect on that user's next login, which is
// the standard tradeoff for not hitting Mongo on every authenticated call.
// '*' (wildcard, e.g. the seeded Admin role) always passes.
const requirePermission = (permission) => (req, res, next) => {
  const perms = req.user?.permissions ?? [];
  if (!perms.includes('*') && !perms.includes(permission)) {
    throw new ForbiddenError(`Missing required permission: ${permission}`);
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

module.exports = { authenticate, requirePermission, adminApiKey };
