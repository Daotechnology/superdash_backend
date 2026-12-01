'use strict';

const Joi = require('joi');

const billingTerms = Joi.array()
  .items(Joi.object({
    months: Joi.number().integer().min(1).max(12).required(),
    discount_percent: Joi.number().min(0).max(100).default(0),
  }))
  .min(1)
  .unique('months')
  .messages({ 'array.unique': 'billing_terms cannot list the same number of months twice' });

const createPlanSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100).required(),
  description: Joi.string().trim().max(500).allow(''),
  monthly_kwh: Joi.number().positive().required(),
  monthly_price: Joi.number().min(0).required(),
  billing_terms: billingTerms,
  overage_rate_per_kwh: Joi.number().min(0),
  is_popular: Joi.boolean(),
  sort_order: Joi.number().integer(),
  is_active: Joi.boolean(),
});

const updatePlanSchema = Joi.object({
  name: Joi.string().trim().min(1).max(100),
  description: Joi.string().trim().max(500).allow(''),
  monthly_kwh: Joi.number().positive(),
  monthly_price: Joi.number().min(0),
  billing_terms: billingTerms,
  overage_rate_per_kwh: Joi.number().min(0),
  is_popular: Joi.boolean(),
  sort_order: Joi.number().integer(),
  is_active: Joi.boolean(),
}).min(1);

const sessionPricingSchema = Joi.object({
  price_per_kwh: Joi.number().min(0),
  min_kwh: Joi.number().min(1).max(1000),
  max_kwh: Joi.number().min(1).max(1000),
  kwh_step: Joi.number().min(1).max(1000),
  // null: charge overage at price_per_kwh.
  overage_rate_per_kwh: Joi.number().min(0).allow(null),
  description: Joi.string().trim().max(500).allow(''),
  is_active: Joi.boolean(),
}).min(1);

module.exports = { createPlanSchema, updatePlanSchema, sessionPricingSchema };
