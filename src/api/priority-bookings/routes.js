'use strict';

const { Router } = require('express');
const Joi = require('joi');
const {
  listBookings, getBooking, checkInBooking, completeBooking, noShowBooking, bookingSummary, receiveEvent,
} = require('./controller');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can, priorityChargeServiceKey } = require('../../middlewares/auth');
const { loadStationScope } = require('../../middlewares/stationScope');

const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': '{#label} must be YYYY-MM-DD' });

// "today" (Lagos time) or a date; leave it out for every date.
const dateOrToday = Joi.alternatives().try(Joi.string().valid('today'), date)
  .messages({ 'alternatives.match': 'date must be "today" or YYYY-MM-DD' });

const scopeQuery = {
  station_id: Joi.string().hex().length(24),
  date: dateOrToday,
  from: date,
  to: date,
};

const listQuery = Joi.object({
  ...scopeQuery,
  // schedule = still to be served; history = completed, no-show, cancelled.
  view: Joi.string().valid('schedule', 'history', 'all'),
  status: Joi.string().valid('pending_payment', 'reserved', 'cancelled', 'completed', 'no_show', 'expired'),
  billing: Joi.string().valid('subscription', 'pay_per_session'),
  scope: Joi.string().valid('upcoming', 'past', 'all'),
  search: Joi.string().trim().max(100).allow(''),
  page: Joi.number().integer().min(1),
  limit: Joi.number().integer().min(1).max(200),
});

const eventSchema = Joi.object({
  type: Joi.string().valid(
    'priority_booking.confirmed',
    'priority_booking.cancelled',
    'priority_booking.reminder',
    'priority_booking.session_complete',
    'priority_booking.extended',
    'priority_booking.late_fee_refund_due',
    'priority_booking.session_paid',
    'priority_booking.session_refund_due',
  ).required(),
  message: Joi.string().max(1000).required(),
  station_id: Joi.string().allow('', null),
  booking_reference: Joi.string().max(40).required(),
}).unknown(true);

const router = Router();

// From the Priority Charge service, not a user; before the token check.
router.post('/internal/events', priorityChargeServiceKey, validate(eventSchema), receiveEvent);

router.use(authenticate, loadStationScope);

router.get('/', can('priority_bookings.view'), validate(listQuery, 'query'), listBookings);
router.get('/summary', can('priority_bookings.view'), validate(Joi.object(scopeQuery), 'query'), bookingSummary);
router.get('/:id', can('priority_bookings.view'), getBooking);
router.post('/:id/check-in', can('priority_bookings.check_in'), checkInBooking);
router.post(
  '/:id/complete',
  can('priority_bookings.complete'),
  validate(Joi.object({ kwh: Joi.number().min(0).max(1000).required() })),
  completeBooking,
);
router.post('/:id/no-show', can('priority_bookings.no_show'), noShowBooking);

module.exports = router;
