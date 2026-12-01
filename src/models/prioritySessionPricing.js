'use strict';

const mongoose = require('mongoose');

// "Pay per session": how customers without a subscription pay for a booking.
// One document for the whole network, set from SuperDash; the Priority Charge
// service reads it over GET /priority-plans/internal/pay-per-session and
// snapshots it onto each booking, so a change here affects new bookings only.
//
// The price is per kWh. When booking, the customer chooses how many kWh to
// buy — min_kwh to max_kwh in steps of kwh_step (10, 20, 30 …) — and pays
// kwh × price_per_kwh through Paystack. Energy used beyond what they bought is
// overage at overage_rate_per_kwh (price_per_kwh if not set). Nothing is
// refunded: not on cancellation, no-show, or kWh bought but not used.
const SINGLETON_KEY = 'default';

const prioritySessionPricingSchema = new mongoose.Schema(
  {
    key: {
      type: String, default: SINGLETON_KEY, unique: true, immutable: true,
    },
    // Naira per kWh bought.
    price_per_kwh: { type: Number, required: true, min: 0 },
    // The amounts a customer can choose: min_kwh, min_kwh + kwh_step, … up
    // to max_kwh.
    min_kwh: { type: Number, default: 10, min: 1 },
    max_kwh: { type: Number, default: 100, min: 1 },
    kwh_step: { type: Number, default: 10, min: 1 },
    // Naira per kWh used beyond what was bought; null = price_per_kwh.
    overage_rate_per_kwh: { type: Number, default: null, min: 0 },
    description: { type: String, trim: true, default: '' },
    // Off: customers without a subscription cannot book.
    is_active: { type: Boolean, default: true },
    updated_by: { type: String, default: null },
  },
  { timestamps: true },
);

const PrioritySessionPricing = mongoose.model(
  'PrioritySessionPricing',
  prioritySessionPricingSchema,
);

// min_kwh, min_kwh + step, … max_kwh, each with what it costs.
const kwhOptions = (p) => {
  const out = [];
  for (let k = p.min_kwh; k <= p.max_kwh && out.length < 200; k += p.kwh_step) {
    out.push({ kwh: k, amount: Math.round(k * p.price_per_kwh * 100) / 100 });
  }
  return out;
};

// A record saved before the price became per kWh has no price_per_kwh; it
// counts as not set up until a price per kWh is saved.
const toView = (p) => (p && typeof p.price_per_kwh === 'number'
  ? {
    configured: true,
    price_per_kwh: p.price_per_kwh,
    min_kwh: p.min_kwh,
    max_kwh: p.max_kwh,
    kwh_step: p.kwh_step,
    overage_rate_per_kwh: p.overage_rate_per_kwh ?? p.price_per_kwh,
    kwh_options: kwhOptions(p),
    description: p.description,
    is_active: p.is_active,
    updated_by: p.updated_by ?? null,
    updated_at: p.updatedAt ?? null,
  }
  : {
    configured: false,
    price_per_kwh: null,
    min_kwh: null,
    max_kwh: null,
    kwh_step: null,
    overage_rate_per_kwh: null,
    kwh_options: [],
    description: '',
    is_active: false,
    updated_by: null,
    updated_at: null,
  });

const getPricing = () => PrioritySessionPricing.findOne({ key: SINGLETON_KEY });

module.exports = {
  PrioritySessionPricing, SINGLETON_KEY, getPricing, toView,
};
