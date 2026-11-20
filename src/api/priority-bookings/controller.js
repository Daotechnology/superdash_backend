'use strict';

const { callPriorityCharge, postPriorityCharge } = require('../../utils/priorityChargeClient');
const { canAccessStation } = require('../../middlewares/stationScope');
const { NotFoundError } = require('../../utils/errors');
const mongoose = require('mongoose');
const { Notification } = require('../../models/notification');
const { User } = require('../../models/user');
const { sendStationBookingEmail } = require('../../services/email');
const logger = require('../../utils/logger');
const { success, created } = require('../../utils/response');

// Priority bay bookings live in the Qoray Priority Charge service; these
// endpoints show them to station staff. station_id throughout is the SuperDash
// Station _id.

// GET /priority-bookings?station_id=&date=&from=&to=&status=&scope=&search=&page=&limit=
const listBookings = async (req, res) => {
  const params = { ...req.query };
  // A user limited to certain stations only sees bookings at those. An empty
  // scope is sent as an empty list, which matches nothing — never as "all".
  if (req.stationScope !== null) params.station_ids = req.stationScope.map(String).join(',');
  if (params.station_id && !canAccessStation(req, params.station_id)) {
    return res.json({
      success: true,
      message: 'Success',
      data: [],
      meta: { page: 1, limit: params.limit ?? 50, total: 0, totalPages: 0 },
    });
  }

  const body = await callPriorityCharge('bookings', params);
  return res.json({ success: true, message: 'Success', data: body.data, meta: body.meta });
};

// GET /priority-bookings/:id — by booking id or reference (QPB-...).
const getBooking = async (req, res) => {
  const body = await callPriorityCharge(`bookings/${encodeURIComponent(req.params.id)}`);
  if (!canAccessStation(req, body.data.station.id)) throw new NotFoundError('Booking not found');
  return success(res, body.data);
};

// POST /priority-bookings/:id/check-in — the Charge Station Manager has
// verified the customer's plate at the bay. Stops the booking turning into a
// no-show when its 15-minute hold runs out.
// The station actions below all act on one booking at a station the user can
// see; one outside their stations is reported as not found.
const stationAction = (action, bodyOf = () => ({})) => async (req, res) => {
  const id = encodeURIComponent(req.params.id);
  const current = await callPriorityCharge(`bookings/${id}`);
  if (!canAccessStation(req, current.data.station.id)) throw new NotFoundError('Booking not found');
  const body = await postPriorityCharge(`bookings/${id}/${action}`, {
    staff_name: req.user.name || req.user.email,
    ...bodyOf(req),
  });
  return success(res, body.data, body.message);
};

const checkInBooking = stationAction('check-in');

// POST /priority-bookings/:id/complete { kwh } — "Mark as completed": records
// the energy read off the charger, deducts it from the customer's plan and
// retires the booking to history.
const completeBooking = stationAction('complete', (req) => ({ kwh: req.body.kwh }));

// POST /priority-bookings/:id/no-show — "No show".
const noShowBooking = stationAction('no-show');

// GET /priority-bookings/summary?station_id=&date=today|YYYY-MM-DD&from=&to=
// — the tiles: total scheduled, expected next, energy dispensed.
const bookingSummary = async (req, res) => {
  const params = { ...req.query };
  if (req.stationScope !== null) params.station_ids = req.stationScope.map(String).join(',');
  if (params.station_id && !canAccessStation(req, params.station_id)) {
    params.station_ids = '';
  }
  const body = await callPriorityCharge('bookings/summary', params);
  return success(res, body.data);
};

// POST /priority-bookings/internal/events — called by the Priority Charge
// service (service key, not a user) when station staff should know something
// about a booking, e.g. the customer paid the late fee and the bay is held
// longer. Shown in the notifications feed to users who can see the station.
// A retried delivery of the same event creates no second notification.
// Emails every active user assigned to the station (POST /stations/:id/admins)
// about a booking event. Best effort and not awaited: the in-app notification
// is already saved, and a mail outage must not make the Priority Charge
// service retry the event.
const emailStationStaff = async (stationId, event) => {
  if (!stationId) return;
  const staff = await User.find({ station_ids: stationId, status: 'active' }).select('email name').lean();
  const results = await Promise.all(staff.map((u) => sendStationBookingEmail({
    to: u.email,
    name: u.name,
    type: event.type,
    message: event.message,
    stationName: event.station_name,
    bookingRef: event.booking_reference,
    customerName: event.customer_name,
    licensePlate: event.license_plate,
    date: event.date,
    slot: event.slot,
  })));
  logger.info(
    {
      type: event.type, booking: event.booking_reference, station_id: String(stationId),
      recipients: staff.length, sent: results.filter(Boolean).length,
    },
    'priority booking event emailed to station staff',
  );
};

const receiveEvent = async (req, res) => {
  const { type, message, station_id: stationId, booking_reference: ref, ...data } = req.body;
  const dedupeKey = `${type}|${ref}|${data.payment_reference ?? ''}`;
  try {
    const n = await Notification.create({
      type,
      message,
      station_id: mongoose.isValidObjectId(stationId) ? stationId : null,
      booking_reference: ref,
      data,
      dedupe_key: dedupeKey,
    });
    // Only a newly recorded event is emailed; a retried one (duplicate
    // dedupe_key, below) was already sent.
    emailStationStaff(n.station_id, req.body).catch((err) => {
      logger.error({ err, type, booking: ref }, 'failed to email station staff about a booking event');
    });
    return created(res, { id: n._id }, 'Notification created');
  } catch (err) {
    if (err.code === 11000) return success(res, null, 'Already received');
    throw err;
  }
};

module.exports = {
  listBookings, getBooking, checkInBooking, completeBooking, noShowBooking, bookingSummary, receiveEvent,
};
