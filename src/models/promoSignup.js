'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// TEMPORARY — Independence Day priority-charging campaign (October 2026).
//
// This model exists only to back the public signup form at POST /promo/signup.
// It is expected to be deleted once the campaign closes and the results have
// been read out of the live sheet. To remove the whole feature: delete
// src/api/promo/, delete this file, and drop the two promoRoutes lines in
// src/api/index.js. Nothing else in the codebase references it.
//
// Records are kept AFTER the campaign ends rather than dropped, because the
// "one free charge per person" rule is enforced by looking for an existing row
// (see controller.js). Deleting the collection re-opens the offer to everyone
// who already claimed it.
// ─────────────────────────────────────────────────────────────────────────────

const mongoose = require('mongoose');

// Every booking is one hour. The whole slot model below assumes this — windows
// are split on it and a slot is identified by its start time alone.
const SLOT_HOURS = 1;

// The campaign stations, with the hours free charging is offered at each.
//
// `id` is the real Station.station_id from the station registry, not a
// campaign-local slug. The booking form and the station picker are fed from
// different endpoints, so anything else lets the two drift: a customer picks
// "Mariott Hotel, Ikeja" from a list keyed MAIK-CH-001 and the promo endpoint
// rejects it as unknown. Registry ids are stored uppercase, so these must be
// uppercase too.
//
// `name` is the customer-facing label and is deliberately NOT read back from
// the registry. Two registry names would show a visible error on a public
// form — FEPAHO-CH-001 reads "Victoria Hotel" where it means Victoria Island,
// and MAST-CH-001 reads "Marina Station" where the campaign advertises the
// street address. Matching happens on id alone, so the label is free to differ.
//
// `windows` are [openInclusive, closeExclusive] on a 24h clock, West Africa
// Time, and may be disjoint — Adeola Odeku closes over the middle of the day.
const STATION_LIST = [
  { id: 'SHCHST-CH-001', name: 'Sheraton Hotel, Ikeja', windows: [['10:00', '14:00']] },
  { id: 'MAIK-CH-001', name: 'Marriot Hotel, Ikeja', windows: [['10:00', '13:00']] },
  { id: 'FEPAHO-CH-001', name: 'Federal Palace Hotel, Victoria Island', windows: [['12:00', '14:00']] },
  { id: 'MAST-CH-001', name: '20, Marina Road, Marina', windows: [['12:00', '17:00']] },
  { id: 'FEPAST-CH-001', name: 'Sterling Cafe, Adeola Odeku', windows: [['08:00', '10:00'], ['14:00', '17:00']] },
];

const hh = (hour) => `${String(hour).padStart(2, '0')}:00`;

// Expands a station's windows into the bookable hours. A slot is identified by
// its start time — "12:00" is the 12:00-13:00 booking — because a one-hour
// duration makes the end time redundant, and one field is far harder to get
// inconsistent than two.
const slotsFor = (station) => station.windows.flatMap(([open, close]) => {
  const from = Number(open.slice(0, 2));
  const to = Number(close.slice(0, 2));
  const out = [];
  for (let h = from; h + SLOT_HOURS <= to; h += SLOT_HOURS) {
    out.push({ start: hh(h), end: hh(h + SLOT_HOURS), label: `${hh(h)} - ${hh(h + SLOT_HOURS)}` });
  }
  return out;
});

const STATIONS = STATION_LIST.map((s) => ({ ...s, slots: slotsFor(s) }));
const STATION_IDS = STATIONS.map((s) => s.id);
const STATION_NAMES = STATIONS.map((s) => s.name);
const stationById = (id) => STATIONS.find((s) => s.id === id) || null;

const DISQUALIFY_REASONS = {
  CONNECTOR_NOT_SUPPORTED: 'CONNECTOR_NOT_SUPPORTED',
  COMMERCIAL_VEHICLE: 'COMMERCIAL_VEHICLE',
  ALREADY_CLAIMED: 'ALREADY_CLAIMED',
};

const CONNECTOR_TYPES = ['GBT', 'CCS2', 'TYPE 1', 'TYPE 2', 'Tesla', 'CCS1'];
const VEHICLE_CATEGORIES = ['Commercial', 'Private'];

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

    // Both are stored. station_id is what the slot index and every lookup key
    // on; preferred_station is the display name, and is the only one of the
    // two written to the live sheet (see sheet.js) because a slug means
    // nothing to a station manager reading a row.
    station_id: { type: String, enum: STATION_IDS, required: true },
    preferred_station: { type: String, enum: STATION_NAMES, required: true },

    // Stored as a plain YYYY-MM-DD string, not a Date. The uniqueness rule is
    // "one booking per slot per calendar day in Lagos", and a Date carries a
    // UTC instant — 2026-10-02 at WAT midnight is 2026-10-01T23:00Z, which
    // would put two same-day bookings on different keys. The string is the
    // day the customer chose, with no timezone to get wrong.
    schedule_date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    // Slot start time, "HH:00". End is always start + SLOT_HOURS.
    schedule_time: { type: String, required: true, match: /^\d{2}:00$/ },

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

    // Email delivery timestamps. These are the idempotency record, not
    // decoration: the reminder job re-reads every upcoming booking on each
    // tick, and reminder_email_sent_at is the only thing stopping a customer
    // being emailed again every five minutes for the hour before their slot.
    // Written only after a confirmed 2xx from the provider, so a send that
    // failed is retried on the next tick rather than being silently dropped.
    confirmation_email_sent_at: { type: Date, default: null },
    reminder_email_sent_at: { type: Date, default: null, index: true },
  },
  { timestamps: true },
);

// Two people cannot hold the same hour at the same station on the same day.
//
// Enforced in the database rather than by checking before inserting, because a
// check-then-insert loses the race when two people submit the last slot at the
// same moment — both would read it as free. The insert is the check: the loser
// gets a duplicate-key error, which the controller turns into a 409.
//
// Partial, so it applies only to QUALIFIED bookings. A disqualified entrant
// (commercial vehicle, wrong connector, already claimed) is recorded with the
// slot they asked for but must not reserve it — they are not coming to charge.
promoSignupSchema.index(
  { station_id: 1, schedule_date: 1, schedule_time: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'qualified' },
    name: 'uniq_qualified_slot',
  },
);

const PromoSignup = mongoose.model('PromoSignup', promoSignupSchema);

module.exports = {
  PromoSignup,
  STATIONS,
  STATION_IDS,
  STATION_NAMES,
  stationById,
  SLOT_HOURS,
  CONNECTOR_TYPES,
  VEHICLE_CATEGORIES,
  DISQUALIFY_REASONS,
  phoneKey,
  emailKey,
  registrationKey,
};
