'use strict';

const { Router } = require('express');
const Joi = require('joi');
const { usersSummary, listUsers, getUser } = require('./controller');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, can('priority_users.view'));

const listQuery = Joi.object({
  // Name, email, phone, plate or customer code (QPC-…).
  search: Joi.string().trim().max(100).allow(''),
  // The customer's plan standing: active | expired | cancelled | none
  // (never subscribed).
  status: Joi.string().valid('active', 'expired', 'cancelled', 'none'),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(200).default(20),
});

router.get('/summary', usersSummary);
router.get('/', validate(listQuery, 'query'), listUsers);
router.get('/:id', getUser);

module.exports = router;
