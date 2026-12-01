'use strict';

const mongoose = require('mongoose');

const { PriorityPlan, withPricing } = require('../../models/priorityPlan');
const {
  PrioritySessionPricing, SINGLETON_KEY, getPricing, toView,
} = require('../../models/prioritySessionPricing');
const { BadRequestError, NotFoundError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { recordAudit } = require('../../services/audit');

const findPlan = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Plan not found');
  const plan = await PriorityPlan.findById(id);
  if (!plan) throw new NotFoundError('Plan not found');
  return plan;
};

const byDisplayOrder = { sort_order: 1, monthly_price: 1 };

// GET /priority-plans?active=true|false
const listPlans = async (req, res) => {
  const filter = {};
  if (req.query.active === 'true') filter.is_active = true;
  if (req.query.active === 'false') filter.is_active = false;
  const plans = await PriorityPlan.find(filter).sort(byDisplayOrder).lean();
  return success(res, plans.map(withPricing));
};

const getPlan = async (req, res) => success(res, withPricing(await findPlan(req.params.id)));

const createPlan = async (req, res) => {
  const plan = await PriorityPlan.create(req.body);
  recordAudit({
    actor: req.user,
    action: 'priority_plan.created',
    targetType: 'priority_plan',
    targetId: plan._id,
    targetLabel: plan.name,
    metadata: req.body,
  });
  return created(res, withPricing(plan), 'Plan created');
};

const updatePlan = async (req, res) => {
  const plan = await findPlan(req.params.id);
  plan.set(req.body);
  await plan.save();
  recordAudit({
    actor: req.user,
    action: 'priority_plan.updated',
    targetType: 'priority_plan',
    targetId: plan._id,
    targetLabel: plan.name,
    metadata: req.body,
  });
  return success(res, withPricing(plan), 'Plan updated');
};

// Safe for existing subscribers: Priority Charge keeps its own copy of the
// plan on every subscription. To stop new signups but keep the plan on
// record, PATCH is_active: false instead.
const deletePlan = async (req, res) => {
  const plan = await findPlan(req.params.id);
  await plan.deleteOne();
  recordAudit({
    actor: req.user,
    action: 'priority_plan.deleted',
    targetType: 'priority_plan',
    targetId: plan._id,
    targetLabel: plan.name,
  });
  return noContent(res);
};

// GET /priority-plans/internal — for the Priority Charge service only.
const listPlansForService = async (req, res) => {
  const plans = await PriorityPlan.find({ is_active: true }).sort(byDisplayOrder).lean();
  return success(res, plans.map(withPricing));
};

// ── Pay per session ─────────────────────────────────────────────────────────
// The one price for customers without a subscription.

// GET /priority-plans/pay-per-session
const getSessionPricing = async (req, res) => success(res, toView(await getPricing()));

// PUT /priority-plans/pay-per-session { price_per_kwh, min_kwh, max_kwh,
// kwh_step, overage_rate_per_kwh, description, is_active } — creates it the
// first time.
const updateSessionPricing = async (req, res) => {
  const existing = await getPricing();
  if (!existing && req.body.price_per_kwh === undefined) {
    throw new BadRequestError('price_per_kwh is required the first time pay per session is set up');
  }
  const merged = {
    min_kwh: 10, max_kwh: 100, kwh_step: 10, ...existing?.toObject(), ...req.body,
  };
  if (merged.min_kwh > merged.max_kwh) {
    throw new BadRequestError('min_kwh cannot be more than max_kwh');
  }
  const pricing = await PrioritySessionPricing.findOneAndUpdate(
    { key: SINGLETON_KEY },
    { $set: { ...req.body, updated_by: req.user?.email ?? null } },
    {
      new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true,
    },
  );
  recordAudit({
    actor: req.user,
    action: 'priority_session_pricing.updated',
    targetType: 'priority_session_pricing',
    targetId: pricing._id,
    targetLabel: 'Pay per session',
    metadata: req.body,
  });
  return success(res, toView(pricing), 'Pay per session price updated');
};

// GET /priority-plans/internal/pay-per-session — for the Priority Charge
// service only.
const sessionPricingForService = async (req, res) => success(res, toView(await getPricing()));

module.exports = {
  listPlans,
  getPlan,
  createPlan,
  updatePlan,
  deletePlan,
  listPlansForService,
  getSessionPricing,
  updateSessionPricing,
  sessionPricingForService,
};
