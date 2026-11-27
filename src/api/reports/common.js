'use strict';

const { BadRequestError } = require('../../utils/errors');

// Shared by the operations reports: the reporting window for a period, the
// window it is compared with, headline comparisons and CSV lines.

const DAY = 864e5;
const LAGOS_OFFSET = 3600e3; // WAT, UTC+1, no DST

// Lagos midnight of the day containing t, as a Date.
const lagosDayStart = (t) => new Date(Math.floor((t + LAGOS_OFFSET) / DAY) * DAY - LAGOS_OFFSET);
const lagosParts = (t) => {
  const d = new Date(t + LAGOS_OFFSET);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), day: d.getUTCDate(), dow: d.getUTCDay() };
};
const lagosDate = (y, m, day) => new Date(Date.UTC(y, m, day) - LAGOS_OFFSET);
const parseDate = (s, name) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? '');
  if (!m) throw new BadRequestError(`${name} must be YYYY-MM-DD`);
  return lagosDate(+m[1], +m[2] - 1, +m[3]);
};

// period → the window, the one it is compared with, and the trend bucket.
// Each comparison window is as long as the current one and ends as far into
// its period: today so far against yesterday up to the same time.
const windowFor = (period, from, to, now = Date.now()) => {
  const today = lagosDayStart(now);
  let since;
  let until = new Date(now);
  let prevSince;
  let prevUntil;
  let compared;
  if (period === 'today') {
    since = today;
    prevSince = new Date(since - DAY);
    prevUntil = new Date(until - DAY);
    compared = 'yesterday';
  } else if (period === 'week') {
    const { dow } = lagosParts(now);
    since = new Date(today - ((dow + 6) % 7) * DAY); // Monday
    prevSince = new Date(since - 7 * DAY);
    prevUntil = new Date(until - 7 * DAY);
    compared = 'last_week';
  } else if (period === 'month') {
    const { y, m } = lagosParts(now);
    since = lagosDate(y, m, 1);
    prevSince = lagosDate(y, m - 1, 1);
    prevUntil = new Date(Math.min(prevSince.getTime() + (until - since), since.getTime()));
    compared = 'last_month';
  } else if (period === 'custom') {
    since = parseDate(from, 'from');
    until = new Date(Math.min(parseDate(to, 'to').getTime() + DAY, now));
    if (until <= since) throw new BadRequestError('from must be on or before to, and not in the future');
    if (until - since > 366 * DAY) throw new BadRequestError('A custom range can be at most a year');
    prevUntil = since;
    prevSince = new Date(since - (until - since));
    compared = 'previous_period';
  } else {
    throw new BadRequestError('period must be today, week, month or custom');
  }
  return {
    since, until, prevSince, prevUntil, compared, hourly: until - since <= 2 * DAY,
  };
};

const round = (v, dp = 1) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const sum = (xs, f) => xs.reduce((a, x) => a + (f(x) ?? 0), 0);

// A headline figure with its comparison. Counts and amounts change by
// percent; rates by percentage points.
const metric = (value, previous, unit) => {
  let change = null;
  if (value != null && previous != null) {
    if (unit === 'pp') change = round(value - previous);
    else if (previous !== 0) change = round(((value - previous) / previous) * 100);
  }
  return {
    value, previous, change, change_unit: unit,
  };
};

// Device statuses that mean connected right now.
const ONLINE = ['online', 'in_use', 'faulted'];

const csvLine = (xs) => xs.map((v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}).join(',');

module.exports = {
  windowFor, round, sum, metric, csvLine, ONLINE,
};
