'use strict';

const mongoose = require('mongoose');

// Plans sold by the Qoray Priority Charge service (qoray-priority-charge).
// SuperDash is the only place they are created or edited; that service reads
// the active ones over GET /priority-plans/internal and serves them to its
// own frontend. It snapshots a plan onto each subscription, so editing a plan
// here changes what new subscribers pay, never what an existing one paid.

// Plans are sold in 30-day cycles — "1-Month (30 Days)", "3-Month (90 Days)".
const DAYS_PER_MONTH = 30;

// Each term is priced from monthly_price, not stored as its own price, so the
// 3-month price cannot drift from the 1-month one when either is edited.
const billingTermSchema = new mongoose.Schema(
  {
    months: { type: Number, required: true, min: 1, max: 12 },
    discount_percent: { type: Number, default: 0, min: 0, max: 100 },
  },
  { _id: false },
);

const priorityPlanSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, trim: true, default: '' },
    // kWh included per 30-day cycle. A 3-month term gets this three times.
    monthly_kwh: { type: Number, required: true, min: 1 },
    // Naira, for one 30-day cycle with no discount.
    monthly_price: { type: Number, required: true, min: 0 },
    billing_terms: {
      type: [billingTermSchema],
      default: [{ months: 1, discount_percent: 0 }, { months: 3, discount_percent: 10 }],
    },
    // Naira per kWh charged beyond the cycle's allowance.
    overage_rate_per_kwh: { type: Number, required: true, min: 0, default: 500 },
    // The "MOST POPULAR" badge.
    is_popular: { type: Boolean, default: false },
    sort_order: { type: Number, default: 0 },
    // Inactive plans are hidden from new signups but kept for existing ones.
    is_active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

const PriorityPlan = mongoose.model('PriorityPlan', priorityPlanSchema);

const round2 = (n) => Math.round(n * 100) / 100;

// The plan as both SuperDash and the Priority Charge frontend show it, with
// each term's price and effective rate worked out. E.g. 80 kWh at ₦44,000:
// 1 month → ₦44,000, ₦550/kWh; 3 months at 10% off → ₦118,800, ₦495/kWh.
const withPricing = (plan) => {
  const p = typeof plan.toObject === 'function' ? plan.toObject() : plan;
  const terms = [...(p.billing_terms ?? [])]
    .sort((a, b) => a.months - b.months)
    .map(({ months, discount_percent: discount }) => {
      const price = Math.round(p.monthly_price * months * (1 - discount / 100));
      const totalKwh = p.monthly_kwh * months;
      return {
        months,
        days: months * DAYS_PER_MONTH,
        discount_percent: discount,
        price,
        total_kwh: totalKwh,
        effective_rate_per_kwh: round2(price / totalKwh),
      };
    });
  return { ...p, terms };
};

module.exports = { PriorityPlan, withPricing, DAYS_PER_MONTH };
