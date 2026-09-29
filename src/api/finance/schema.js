'use strict';

const Joi = require('joi');

// Only page/limit are superdash's own; everything else is a Qoray Pay filter
// and passes through (.unknown), so a filter Qoray Pay adds later works
// without a superdash change.
const listQuerySchema = Joi.object({
  page: Joi.number().integer().min(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
}).unknown(true);

const userIdParamSchema = Joi.object({
  userId: Joi.string().guid().required(),
});

const loanIdParamSchema = Joi.object({
  loanId: Joi.string().guid().required(),
});

const scheduledDebitsQuerySchema = Joi.object({
  cycle_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).message('cycle_date must be YYYY-MM-DD'),
}).unknown(true);

module.exports = {
  listQuerySchema,
  userIdParamSchema,
  loanIdParamSchema,
  scheduledDebitsQuerySchema,
};
