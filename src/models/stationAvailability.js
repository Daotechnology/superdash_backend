'use strict';

const mongoose = require('mongoose');

// When a station takes Priority Charge bookings: weekly opening hours (one or
// more open windows per day, e.g. 08:00-13:00 and 14:00-17:00 around lunch),
// the length of a bookable slot, and date exceptions (holidays, special
// hours). Set on the station's "Edit Availability" dialog; the Priority
// Charge service reads it through GET /stations/public and builds its time
// slots from it.
//
// A station with no document here uses DEFAULT_AVAILABILITY. Times are Lagos
// wall-clock times ("HH:mm"); dates are Lagos dates ("YYYY-MM-DD").

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const windowSchema = new mongoose.Schema(
  { start: { type: String, required: true }, end: { type: String, required: true } },
  { _id: false },
);

const daySchema = new mongoose.Schema(
  {
    // "Station accepts bookings on this day".
    enabled: { type: Boolean, default: false },
    windows: { type: [windowSchema], default: [] },
  },
  { _id: false },
);

const exceptionSchema = new mongoose.Schema(
  {
    date: { type: String, required: true },
    // closed: no bookings that day. Otherwise windows replace the weekly
    // hours for that date.
    closed: { type: Boolean, default: true },
    windows: { type: [windowSchema], default: [] },
    note: { type: String, trim: true, default: '' },
  },
  { _id: false },
);

const stationAvailabilitySchema = new mongoose.Schema(
  {
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', required: true, unique: true },
    slot_minutes: { type: Number, min: 15, max: 240, default: 60 },
    weekly: Object.fromEntries(DAYS.map((d) => [d, { type: daySchema, default: () => ({}) }])),
    exceptions: { type: [exceptionSchema], default: [] },
    updated_by: { type: String, default: null },
  },
  { timestamps: true },
);

const StationAvailability = mongoose.model('StationAvailability', stationAvailabilitySchema);

const workday = { enabled: true, windows: [{ start: '08:00', end: '17:00' }] };
const closedDay = { enabled: false, windows: [] };

// What a station without its own hours uses: Monday to Friday, 8:00-17:00,
// one-hour slots — the rule Priority Charge applied before hours could be set.
const DEFAULT_AVAILABILITY = {
  slot_minutes: 60,
  weekly: {
    sunday: closedDay,
    monday: workday,
    tuesday: workday,
    wednesday: workday,
    thursday: workday,
    friday: workday,
    saturday: closedDay,
  },
  exceptions: [],
};

const toMinutes = (t) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

// "13:00" -> "1:00 PM"
const label = (t) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

const weekdayOf = (date) => DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
const lagosToday = () => new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);

// A plain object in the shape the API returns, whether stored or default.
const toPlain = (doc) => {
  const src = doc ?? DEFAULT_AVAILABILITY;
  return {
    slot_minutes: src.slot_minutes,
    weekly: Object.fromEntries(DAYS.map((d) => [d, {
      enabled: Boolean(src.weekly?.[d]?.enabled),
      windows: (src.weekly?.[d]?.windows ?? []).map((w) => ({ start: w.start, end: w.end })),
    }])),
    exceptions: [...(src.exceptions ?? [])]
      .map((e) => ({
        date: e.date,
        closed: e.closed,
        windows: (e.windows ?? []).map((w) => ({ start: w.start, end: w.end })),
        note: e.note ?? '',
      }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    is_default: !doc,
    updated_by: doc?.updated_by ?? null,
    updated_at: doc?.updatedAt ?? null,
  };
};

// The hours that apply on one date: an exception for that date if there is
// one, otherwise that weekday's hours.
const resolveDay = (availability, date) => {
  const exception = availability.exceptions.find((e) => e.date === date);
  if (exception) {
    const open = !exception.closed && exception.windows.length > 0;
    return {
      date, open, windows: open ? exception.windows : [], source: 'exception', note: exception.note,
    };
  }
  const day = weekdayOf(date);
  const weekly = availability.weekly[day];
  const open = weekly.enabled && weekly.windows.length > 0;
  return {
    date, weekday: day, open, windows: open ? weekly.windows : [], source: 'weekly', note: '',
  };
};

const windowsLabel = (windows) => windows.map((w) => `${label(w.start)} - ${label(w.end)}`).join(', ');

// Whether a booking's slot still fits the hours (used to warn about
// bookings that a change of hours leaves outside them).
const slotFits = (availability, date, startTime, endTime) => {
  const day = resolveDay(availability, date);
  if (!day.open) return false;
  const s = toMinutes(startTime);
  const e = toMinutes(endTime);
  return day.windows.some((w) => toMinutes(w.start) <= s && e <= toMinutes(w.end));
};

module.exports = {
  StationAvailability,
  DAYS,
  DEFAULT_AVAILABILITY,
  toPlain,
  resolveDay,
  windowsLabel,
  slotFits,
  toMinutes,
  lagosToday,
};
