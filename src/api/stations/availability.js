'use strict';

const Joi = require('joi');
const { Station } = require('../../models/station');
const {
  StationAvailability, DAYS, toPlain, resolveDay, windowsLabel, slotFits, toMinutes, lagosToday,
} = require('../../models/stationAvailability');
const { callPriorityCharge } = require('../../utils/priorityChargeClient');
const { NotFoundError, ValidationError } = require('../../utils/errors');
const { success } = require('../../utils/response');
const logger = require('../../utils/logger');

// The station's "Set Daily Operating Hours" dialog: when it takes Priority
// Charge bookings. See models/stationAvailability.js.

const time = Joi.string().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).messages({ 'string.pattern.base': '{#label} must be HH:mm, e.g. 08:00' });
const windowsSchema = Joi.array().items(Joi.object({ start: time.required(), end: time.required() })).max(8);
const dateSchema = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).messages({ 'string.pattern.base': 'date must be YYYY-MM-DD' });

const exceptionSchema = Joi.object({
  date: dateSchema.required(),
  closed: Joi.boolean().default(true),
  windows: windowsSchema.default([]),
  note: Joi.string().trim().max(200).allow('').default(''),
});

const availabilitySchema = Joi.object({
  slot_minutes: Joi.number().integer().valid(15, 20, 30, 45, 60, 90, 120, 180, 240).default(60),
  weekly: Joi.object(Object.fromEntries(DAYS.map((d) => [d, Joi.object({
    enabled: Joi.boolean().required(),
    windows: windowsSchema.default([]),
  }).required()]))).required(),
  // Leave out to keep the station's current exceptions.
  exceptions: Joi.array().items(exceptionSchema).max(200).unique('date'),
});

// Windows must run forwards, not overlap, and each hold at least one slot —
// a window shorter than a slot would show as open but never be bookable.
const checkWindows = (windows, where, slotMinutes, details) => {
  const sorted = [...windows].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  sorted.forEach((w, i) => {
    const len = toMinutes(w.end) - toMinutes(w.start);
    if (len <= 0) details.push({ field: where, message: `${where}: ${w.start}-${w.end} must end after it starts` });
    else if (len < slotMinutes) {
      details.push({ field: where, message: `${where}: ${w.start}-${w.end} is shorter than one ${slotMinutes}-minute slot` });
    }
    if (i > 0 && toMinutes(w.start) < toMinutes(sorted[i - 1].end)) {
      details.push({ field: where, message: `${where}: ${sorted[i - 1].start}-${sorted[i - 1].end} and ${w.start}-${w.end} overlap` });
    }
  });
  return sorted;
};

const checkAvailability = (body) => {
  const details = [];
  const weekly = {};
  DAYS.forEach((d) => {
    const day = body.weekly[d];
    const windows = checkWindows(day.windows, `weekly.${d}`, body.slot_minutes, details);
    if (day.enabled && !windows.length) {
      details.push({ field: `weekly.${d}`, message: `weekly.${d}: add an open window, or switch the day off` });
    }
    weekly[d] = { enabled: day.enabled, windows };
  });
  const exceptions = (body.exceptions ?? []).map((e) => {
    const windows = checkWindows(e.windows, `exceptions.${e.date}`, body.slot_minutes, details);
    if (!e.closed && !windows.length) {
      details.push({ field: `exceptions.${e.date}`, message: `exceptions.${e.date}: add an open window, or mark the date closed` });
    }
    return { ...e, windows: e.closed ? [] : windows };
  });
  if (details.length) throw new ValidationError('Validation failed', details);
  return { weekly, exceptions };
};

const findStation = async (id) => {
  const station = await Station.findById(id).select('name station_id type').lean();
  if (!station) throw new NotFoundError('Station not found');
  return station;
};

const response = (station, doc) => {
  const availability = toPlain(doc);
  const today = resolveDay(availability, lagosToday());
  const from = lagosToday();
  return {
    station: { _id: station._id, name: station.name, station_id: station.station_id },
    ...availability,
    // "Today: 08:00 AM - 01:00 PM · 02:00 PM - 05:00 PM"
    today: { ...today, label: today.open ? windowsLabel(today.windows) : 'Closed' },
    upcoming_exceptions: availability.exceptions.filter((e) => e.date >= from),
  };
};

// Reserved Priority Charge bookings, from today on, that the hours no longer
// cover. They are kept — customers booked in good faith — and listed so the
// station can contact them or serve them anyway. null when the Priority
// Charge service could not be asked.
const conflictsFor = async (stationId, doc) => {
  try {
    const body = await callPriorityCharge('bookings', {
      station_id: String(stationId), view: 'schedule', from: lagosToday(), limit: 200,
    });
    const availability = toPlain(doc);
    return body.data
      .filter((b) => !slotFits(availability, b.date, b.start_time, b.end_time))
      .map((b) => ({
        id: b.id,
        reference: b.reference,
        customer_name: b.customer?.name,
        customer_phone: b.customer?.phone,
        license_plate: b.license_plate,
        date: b.date,
        start_time: b.start_time,
        end_time: b.end_time,
      }));
  } catch (err) {
    logger.warn({ err: err.message, station: String(stationId) }, 'Could not check bookings against new hours');
    return null;
  }
};

const saved = async (req, res, station, doc, message) => {
  const conflicts = await conflictsFor(station._id, doc);
  return success(res, {
    ...response(station, doc),
    conflicts,
    ...(conflicts?.length && {
      warning: `${conflicts.length} existing booking(s) now fall outside the station's hours. They have been kept; contact the customers or serve them as booked.`,
    }),
  }, message);
};

// GET /stations/:id/availability
const getAvailability = async (req, res) => {
  const station = await findStation(req.params.id);
  const doc = await StationAvailability.findOne({ station_id: station._id }).lean();
  return success(res, response(station, doc));
};

// PUT /stations/:id/availability — the whole weekly schedule ("Save
// Availability"). exceptions, if sent, replace the station's list.
const putAvailability = async (req, res) => {
  const station = await findStation(req.params.id);
  const { weekly, exceptions } = checkAvailability(req.body);
  const update = {
    slot_minutes: req.body.slot_minutes,
    weekly,
    updated_by: req.user.name || req.user.email,
    ...(req.body.exceptions && { exceptions }),
  };
  const doc = await StationAvailability.findOneAndUpdate(
    { station_id: station._id },
    { $set: update, $setOnInsert: { station_id: station._id } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return saved(req, res, station, doc, 'Availability saved');
};

// POST /stations/:id/availability/exceptions — add or replace one date: a
// holiday closure, or special hours for that day.
const putException = async (req, res) => {
  const station = await findStation(req.params.id);
  const current = toPlain(await StationAvailability.findOne({ station_id: station._id }).lean());
  const details = [];
  const windows = checkWindows(req.body.windows, `exceptions.${req.body.date}`, current.slot_minutes, details);
  if (!req.body.closed && !windows.length) {
    details.push({ field: 'windows', message: 'Add an open window, or mark the date closed' });
  }
  if (details.length) throw new ValidationError('Validation failed', details);

  const exception = { ...req.body, windows: req.body.closed ? [] : windows };
  const exceptions = [...current.exceptions.filter((e) => e.date !== exception.date), exception];
  const doc = await StationAvailability.findOneAndUpdate(
    { station_id: station._id },
    {
      $set: { exceptions, updated_by: req.user.name || req.user.email },
      // A station with no hours of its own yet keeps the default hours.
      $setOnInsert: { station_id: station._id, slot_minutes: current.slot_minutes, weekly: current.weekly },
    },
    { upsert: true, new: true },
  ).lean();
  return saved(req, res, station, doc, exception.closed ? `Closed on ${exception.date}` : `Special hours set for ${exception.date}`);
};

// DELETE /stations/:id/availability/exceptions/:date
const deleteException = async (req, res) => {
  const station = await findStation(req.params.id);
  const doc = await StationAvailability.findOneAndUpdate(
    { station_id: station._id },
    { $pull: { exceptions: { date: req.params.date } }, $set: { updated_by: req.user.name || req.user.email } },
    { new: true },
  ).lean();
  if (!doc) throw new NotFoundError('No exception for that date');
  return success(res, response(station, doc), `Exception for ${req.params.date} removed`);
};

module.exports = {
  getAvailability, putAvailability, putException, deleteException, availabilitySchema, exceptionSchema,
};
