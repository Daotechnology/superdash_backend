'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note.

const { created, success, paginated } = require('../../utils/response');
const { BadRequestError, ConflictError } = require('../../utils/errors');
const { pushToSheet } = require('./sheet');
const { sendConfirmation } = require('./emails');
const { notifyTeam } = require('./teamAlert');
const {
  PromoSignup,
  STATIONS,
  stationById,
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

// Lagos is UTC+1 year round. Taken from UTC rather than the host clock so the
// answer does not depend on how the container happens to be configured: at
// 00:30 in Lagos the UTC date is still yesterday, and someone opening the form
// just after midnight must be offered today, not a day that has already gone.
const todayInLagos = () => new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * GET /promo/stations — public, no token, no query parameters.
 *
 * The campaign station list with the hours offered at each. The form calls
 * this to build its dropdown rather than hard-coding five names that would
 * then have to be kept in step with the backend.
 */
const listStations = async (req, res) => {
  const stations = STATIONS.map((s) => ({
    id: s.id,
    name: s.name,
    windows: s.windows,
    slots: s.slots,
    total_slots: s.slots.length,
  }));
  return success(res, { stations }, 'Stations');
};

/**
 * GET /promo/availability?date=YYYY-MM-DD&station_id=... — public.
 *
 * Which slots are still free on a given day. Availability is derived from
 * QUALIFIED bookings only: a disqualified entrant is recorded against the slot
 * they asked for but never reserves it, because they are not coming to charge.
 *
 * Nothing resets this overnight and nothing needs to — the day is part of the
 * key, so tomorrow simply has no bookings against it yet.
 */
const getAvailability = async (req, res) => {
  const date = req.query.date || todayInLagos();
  const stations = req.query.station_id
    ? STATIONS.filter((s) => s.id === req.query.station_id)
    : STATIONS;

  const taken = await PromoSignup.find({
    schedule_date: date,
    status: 'qualified',
    ...(req.query.station_id ? { station_id: req.query.station_id } : {}),
  }).select('station_id schedule_time').lean();

  // station id -> Set of booked start times, so the per-slot check below stays
  // O(1) instead of scanning the booking list once per slot.
  const bookedBy = new Map();
  taken.forEach((b) => {
    if (!bookedBy.has(b.station_id)) bookedBy.set(b.station_id, new Set());
    bookedBy.get(b.station_id).add(b.schedule_time);
  });

  const payload = stations.map((s) => {
    const booked = bookedBy.get(s.id) || new Set();
    const slots = s.slots.map((slot) => ({ ...slot, available: !booked.has(slot.start) }));
    return {
      id: s.id,
      name: s.name,
      slots,
      total_slots: slots.length,
      available_count: slots.filter((x) => x.available).length,
    };
  });

  return success(res, { date, stations: payload }, 'Availability');
};

/**
 * POST /promo/signup — public, unauthenticated.
 *
 * Every submission that is genuinely a submission gets stored, including
 * disqualified ones: the sheet is specified to carry all submissions with
 * their status, a disqualified row is the only record that someone attempted
 * to claim, and the "already claimed" rule is enforced by the presence of a
 * prior row.
 *
 * A rejected slot is the deliberate exception. An unknown or taken slot is NOT
 * stored, because storing it would put the applicant's email in the collection
 * and permanently disqualify them under that same rule — punishing them for
 * clicking a slot that someone else took a second earlier.
 */
const submitSignup = async (req, res) => {
  const body = req.body;

  const station = stationById(body.station_id);
  if (!station) throw new BadRequestError('Unknown station');

  const slot = station.slots.find((s) => s.start === body.schedule_time);
  if (!slot) {
    throw new BadRequestError(
      `${body.schedule_time} is not a charging slot at ${station.name}. `
      + `Available start times: ${station.slots.map((s) => s.start).join(', ')}`,
    );
  }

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

  let signup;
  try {
    signup = await PromoSignup.create({
      ...body,
      ...keys,
      // Taken from the resolved station rather than the request, so a payload
      // pairing one station's id with another's name cannot put a misleading
      // name on the sheet.
      preferred_station: station.name,
      status: reasons.length ? 'disqualified' : 'qualified',
      disqualification_reasons: reasons,
    });
  } catch (err) {
    // 11000 can only come from uniq_qualified_slot here — the only unique
    // index on this collection — so someone took this hour between the
    // availability call and this submit.
    if (err.code === 11000) {
      throw new ConflictError(
        `The ${slot.label} slot at ${station.name} has just been taken. Please choose another time.`,
      );
    }
    throw err;
  }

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

  // Confirmation goes only to qualified applicants. A disqualified submission
  // has no booking to confirm, and telling someone their session is confirmed
  // when it is not would send them to a station for nothing — the response
  // below already carries the reason they were turned down.
  //
  // Awaited for the same reason as the sheet push, and for a second one: the
  // reminder job keys off these records, so a confirmation that quietly failed
  // would leave a customer whose only warning is an email an hour beforehand.
  if (signup.status === 'qualified') {
    const mailed = await sendConfirmation(signup);
    if (mailed) {
      signup.confirmation_email_sent_at = new Date();
      await signup.save();
    }
  }

  // Every active SuperDash user hears about every submission, qualified or
  // not. Deliberately NOT awaited: one email per staff member is several
  // ZeptoMail round trips the applicant should not sit through, and
  // notifyTeam never rejects, so it cannot fail this request either.
  notifyTeam(signup);

  // The applicant is told the outcome and why. The reason is not sensitive,
  // and "you have already claimed this" is far better than a generic refusal
  // for anyone who genuinely forgot they applied.
  return created(res, {
    id: signup._id,
    status: signup.status,
    reasons,
    station: { id: station.id, name: station.name },
    slot: { date: signup.schedule_date, start: slot.start, end: slot.end, label: slot.label },
    message: reasons.length ? MESSAGES[reasons[0]] : MESSAGES.qualified,
  }, 'Submission received');
};

/**
 * GET /promo/signups — authenticated. The same data as the sheet, for anyone
 * who would rather read it in the dashboard, and the fallback if the sheet
 * integration is broken.
 *
 * Defaults to qualified only. The dashboard is read as a list of who is coming
 * to a station, and a rejected submission is not a booking — mixing the two
 * invites someone to count rows and plan for people who were never given a
 * slot. Disqualified rows are still stored and still returned on an explicit
 * ?status=disqualified, which is what the duplicate check reads and what
 * anyone auditing a rejection needs.
 */
const listSignups = async (req, res) => {
  const {
    status, station_id: stationId, date, page, limit,
  } = req.query;

  const filter = { status: status || 'qualified' };
  if (stationId) filter.station_id = stationId;
  if (date) filter.schedule_date = date;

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

module.exports = {
  listStations, getAvailability, submitSignup, listSignups, resyncSheet,
};
