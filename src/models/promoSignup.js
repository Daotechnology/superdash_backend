'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// TEMPORARY — Independence Day priority-charging campaign (October 2026).
//
// This model exists only to back the public signup form at POST /promo/signup.
// It is expected to be deleted once the campaign closes and the results have
// been read out of the live sheet. To remove the whole feature: delete
// src/api/promo/, delete this file, and drop the single promoRoutes line in
// src/api/index.js. Nothing else in the codebase references it.
//
// Records are kept AFTER the campaign ends rather than dropped, because the
// "one free charge per person" rule is enforced by looking for an existing row
// (see controller.js). Deleting the collection re-opens the offer to everyone
// who already claimed it.
// ─────────────────────────────────────────────────────────────────────────────

const mongoose = require('mongoose');

// The five stations carried on the campaign form. Held as display strings
// rather than ids because they are written straight into the live sheet that
// station managers read, and the campaign is too short to justify a join.
const STATIONS = [
  'Sheraton Hotel, Ikeja',
  'Marriot Hotel, Ikeja',
  'Federal Palace Hotel, Victoria Island',
  '20, Marina Road, Marina',
  'Sterling Cafe, Adeola Odeku',
];

const CONNECTOR_TYPES = ['GBT', 'CCS2', 'TYPE 1', 'TYPE 2', 'Tesla', 'CCS1'];
const VEHICLE_CATEGORIES = ['Commercial', 'Private'];

// Reasons are stored as codes rather than prose so the sheet can be filtered
// on them and the wording can change without invalidating stored rows.
const DISQUALIFY_REASONS = {
  CONNECTOR_NOT_SUPPORTED: 'CONNECTOR_NOT_SUPPORTED',
  COMMERCIAL_VEHICLE: 'COMMERCIAL_VEHICLE',
  ALREADY_CLAIMED: 'ALREADY_CLAIMED',
};

// A Nigerian mobile number is written at least three ways for the same line —
// +2348012345678, 08012345678 and 8012345678. Matching on the raw string would
// let one person claim the offer three times, so every lookup goes through the
// last 10 digits, which are stable across all three forms.
const phoneKey = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

const emailKey = (email) => String(email || '').trim().toLowerCase();

// Plate formatting is inconsistent on hand-entered forms ("ABC-123-XY",
// "abc 123 xy"), so separators and case are dropped for comparison only. The
// value the user typed is preserved separately for the sheet.
const registrationKey = (reg) => String(reg || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

const promoSignupSchema = new mongoose.Schema(
  {
    first_name: { type: String, required: true, trim: true },
    last_name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },

    vehicle_type: { type: String, required: true, trim: true },
    vehicle_registration: { type: String, required: true, trim: true },
    connector_type: { type: String, enum: CONNECTOR_TYPES, required: true },
    vehicle_category: { type: String, enum: VEHICLE_CATEGORIES, required: true },

    preferred_station: { type: String, enum: STATIONS, required: true },
    schedule_date: { type: Date, required: true },
    schedule_time: { type: String, required: true, trim: true },

    // Normalised forms, written by the controller and never by the client.
    // These are what the "already claimed" check reads — see controller.js.
    email_key: { type: String, required: true, index: true },
    phone_key: { type: String, required: true, index: true },
    vehicle_registration_key: { type: String, required: true, index: true },

    status: { type: String, enum: ['qualified', 'disqualified'], required: true },
    // Every reason that applied, not just the first. A commercial vehicle on a
    // CCS1 connector carries both, which is more useful to whoever reads the
    // sheet than an arbitrary precedence between them.
    disqualification_reasons: {
      type: [String],
      enum: Object.values(DISQUALIFY_REASONS),
      default: [],
    },

    // Sheet delivery is best effort and must never fail the signup (see
    // sheet.js). This flag is what POST /promo/resync uses to find rows that
    // were accepted but never reached the sheet.
    sheet_synced: { type: Boolean, default: false, index: true },
    sheet_synced_at: { type: Date, default: null },
  },
  { timestamps: true },
);

const PromoSignup = mongoose.model('PromoSignup', promoSignupSchema);

module.exports = {
  PromoSignup,
  STATIONS,
  CONNECTOR_TYPES,
  VEHICLE_CATEGORIES,
  DISQUALIFY_REASONS,
  phoneKey,
  emailKey,
  registrationKey,
};
