'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config');
const { StatusCodes } = require('http-status-codes');
const { AppError, UnauthorizedError, ForbiddenError } = require('../utils/errors');
const userModel = require('../models/user');
const { normalize, withImplied } = require('../models/permissions');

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
// signAccessToken) rather than looked up per request — a role's permission
// list changing mid-session only takes effect on that user's next login or
// token refresh, which is the standard tradeoff for not hitting Mongo on every
// authenticated call. '*' (wildcard, e.g. the seeded Admin role) always passes.
//
// The keys are per action (models/permissions.js). A token signed before that
// change still carries the old coarse keys (stations:manage, …) until it
// expires, so those are expanded to what they used to cover rather than
// locking everyone out on deploy.
const effectivePermissions = (user) => {
  const perms = user?.permissions ?? [];
  if (user && user.effectivePermissions) return user.effectivePermissions;
  const set = perms.includes('*') ? null : withImplied(normalize(perms));
  if (user) user.effectivePermissions = set;
  return set;
};

const hasPermission = (user, permission) => {
  if (!user) return false;
  const set = effectivePermissions(user);
  return set === null || set.has(permission);
};

const requirePermission = (permission) => {
  const guard = (req, res, next) => {
    if (!hasPermission(req.user, permission)) {
      throw new ForbiddenError(`Missing required permission: ${permission}`);
    }
    return next();
  };
  // Lets the route table be audited for which permission guards what.
  guard.permissions = [permission];
  return guard;
};

// For routes whose action is a URL segment, e.g. POST /charge-boxes/:cbid/
// commands/:cmd. An action missing from the map falls through to the handler,
// which rejects unknown commands itself.
const requirePermissionFor = (param, map) => {
  const guard = (req, res, next) => {
    const permission = map[req.params[param]];
    if (permission && !hasPermission(req.user, permission)) {
      throw new ForbiddenError(`Missing required permission: ${permission}`);
    }
    return next();
  };
  guard.permissions = Object.values(map);
  return guard;
};

const adminApiKey = (req, res, next) => {
  const key = req.headers['x-admin-key'];
  if (!key || key !== config.admin.apiKey) {
    throw new ForbiddenError('Invalid admin key');
  }
  return next();
};

// The Qoray Priority Charge service, reading plans (api/priority-plans).
// 503 rather than 403 while unconfigured, so a missing key reads as a
// deployment gap and not as that service presenting the wrong one.
const priorityChargeServiceKey = (req, res, next) => {
  const expected = config.priorityCharge.serviceKey;
  if (!expected) {
    throw new AppError('Priority Charge service key is not configured', StatusCodes.SERVICE_UNAVAILABLE);
  }
  const given = Buffer.from(String(req.headers['x-service-key'] ?? ''));
  const want = Buffer.from(expected);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    throw new ForbiddenError('Invalid service key');
  }
  return next();
};

module.exports = {
  authenticate, requirePermission, requirePermissionFor, hasPermission, adminApiKey,
  priorityChargeServiceKey,
};
