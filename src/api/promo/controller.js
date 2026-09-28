'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note.

const { created, success, paginated } = require('../../utils/response');
const { pushToSheet } = require('./sheet');
const {
  PromoSignup,
  DISQUALIFY_REASONS,
  phoneKey,
  emailKey,
  registrationKey,
} = require('../../models/promoSignup');

// CCS1 is not fitted on any station in this campaign, so a CCS1 vehicle cannot
// be served regardless of eligibility. Kept as a list rather than a literal
// because which connectors are unsupported is a property of the estate, and
// the estate is the thing most likely to change mid-campaign.
const UNSUPPORTED_CONNECTORS = ['CCS1'];

// The offer is for private drivers. Fleet and commercial operators are handled
// under separate commercial terms.
const INELIGIBLE_CATEGORIES = ['Commercial'];

const MESSAGES = {
  qualified: "You're confirmed. We'll be in touch with your slot at the station you chose.",
  [DISQUALIFY_REASONS.CONNECTOR_NOT_SUPPORTED]:
    'The stations in this offer do not support your connector type.',
  [DISQUALIFY_REASONS.COMMERCIAL_VEHICLE]:
    'This offer is for private vehicles only.',
  [DISQUALIFY_REASONS.ALREADY_CLAIMED]:
    'These details have already been used for this offer.',
};

/**
 * POST /promo/signup — public, unauthenticated.
 *
 * Every submission is stored, including disqualified ones. Three reasons:
 * the sheet is specified to carry all submissions with their status; a
 * disqualified row is the only record that someone attempted to claim; and
 * the "already claimed" rule below is enforced by the presence of a prior row,
 * so dropping rejections would let a rejected applicant retry indefinitely.
 */
const submitSignup = async (req, res) => {
  const body = req.body;

  const keys = {
    email_key: emailKey(body.email),
    phone_key: phoneKey(body.phone),
    vehicle_registration_key: registrationKey(body.vehicle_registration),
  };

  // Matched on any one of the three, not all three, because the same person
  // re-applying with a fresh email address is exactly what this is here to
  // catch. The vehicle registration covers two people sharing one car.
  //
  // NOTE: this matches ANY prior submission, including one that was itself
  // disqualified — so an applicant who first applied with a CCS1 connector is
  // permanently blocked even if they return with a supported vehicle. That is
  // the rule as specified ("a returning contact detail is not qualified"). If
  // it should instead only block people who previously QUALIFIED, add
  // `status: 'qualified'` to this query and nothing else changes.
  const existing = await PromoSignup.findOne({
    $or: [
      { email_key: keys.email_key },
      { phone_key: keys.phone_key },
      { vehicle_registration_key: keys.vehicle_registration_key },
    ],
  }).select('_id').lean();

  const reasons = [];
  if (UNSUPPORTED_CONNECTORS.includes(body.connector_type)) {
    reasons.push(DISQUALIFY_REASONS.CONNECTOR_NOT_SUPPORTED);
  }
  if (INELIGIBLE_CATEGORIES.includes(body.vehicle_category)) {
    reasons.push(DISQUALIFY_REASONS.COMMERCIAL_VEHICLE);
  }
  if (existing) {
    reasons.push(DISQUALIFY_REASONS.ALREADY_CLAIMED);
  }

  const signup = await PromoSignup.create({
    ...body,
    ...keys,
    status: reasons.length ? 'disqualified' : 'qualified',
    disqualification_reasons: reasons,
  });

  // Awaited rather than fired and forgotten: the station managers work off the
  // sheet, so a row that silently never arrives is a customer who turns up to
  // a station expecting a booking nobody can see. pushToSheet never throws, so
  // the worst case is an extra few seconds and sheet_synced staying false.
  const synced = await pushToSheet(signup);
  if (synced) {
    signup.sheet_synced = true;
    signup.sheet_synced_at = new Date();
    await signup.save();
  }

  // The applicant is told the outcome and why. The reason is not sensitive,
  // and "you have already claimed this" is far better than a generic refusal
  // for anyone who genuinely forgot they applied.
  return created(res, {
    id: signup._id,
    status: signup.status,
    reasons,
    message: reasons.length ? MESSAGES[reasons[0]] : MESSAGES.qualified,
  }, 'Submission received');
};

/**
 * GET /promo/signups — authenticated. The same data as the sheet, for anyone
 * who would rather read it in the dashboard, and the fallback if the sheet
 * integration is broken.
 */
const listSignups = async (req, res) => {
  const { status, station, page, limit } = req.query;

  const filter = {};
  if (status) filter.status = status;
  if (station) filter.preferred_station = station;

  const [rows, total] = await Promise.all([
    PromoSignup.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    PromoSignup.countDocuments(filter),
  ]);

  return paginated(res, rows, { page, limit, total });
};

/**
 * POST /promo/resync — authenticated.
 *
 * Re-sends every row that never reached the sheet. Exists because the sheet is
 * the operational surface: if the webhook URL is wrong for an hour, signups
 * keep succeeding but station managers see nothing, and without this the only
 * repair is re-entering them by hand.
 */
const resyncSheet = async (req, res) => {
  const pending = await PromoSignup.find({ sheet_synced: false })
    .sort({ createdAt: 1 })
    .limit(200);

  let sent = 0;
  for (const doc of pending) {
    // Sequential on purpose — Apps Script Web Apps serialise execution per
    // deployment anyway, and firing 200 concurrent requests at one would
    // simply produce 200 timeouts.
    // eslint-disable-next-line no-await-in-loop
    if (await pushToSheet(doc)) {
      doc.sheet_synced = true;
      doc.sheet_synced_at = new Date();
      // eslint-disable-next-line no-await-in-loop
      await doc.save();
      sent += 1;
    }
  }

  return success(res, { attempted: pending.length, sent }, 'Resync complete');
};

module.exports = { submitSignup, listSignups, resyncSheet };
