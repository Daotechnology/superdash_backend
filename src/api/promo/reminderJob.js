'use strict';

// TEMPORARY — Independence Day campaign (October 2026). Remove with the rest
// of src/api/promo/.
//
// Sends the "starts in 1 hour" email. Runs on the same setInterval pattern as
// services/assetSnapshot.js rather than pulling in a cron dependency for one
// temporary job.

const { PromoSignup } = require('../../models/promoSignup');
const { sendReminder } = require('./emails');
const logger = require('../../utils/logger');

const TICK_MS = 5 * 60 * 1000;
const LEAD_MS = 60 * 60 * 1000;

// West Africa Time is UTC+1 all year — no daylight saving — so the offset can
// be a constant. schedule_date and schedule_time are the wall-clock day and
// hour the customer picked in Lagos, and this turns that pair back into the
// instant it refers to.
const WAT_OFFSET = '+01:00';
const sessionStart = (s) => new Date(`${s.schedule_date}T${s.schedule_time}:00${WAT_OFFSET}`);

// The WAT calendar day a given instant falls on. Used to narrow the query:
// schedule_date is a string, so the window cannot be expressed in Mongo, but
// an hour-wide window can only ever touch two calendar days.
const watDateKey = (instant) => new Date(instant.getTime() + 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);

// One pass. Picks up every qualified booking starting within the next hour
// that has not already been reminded, and emails it.
//
// The window is "has not started yet, and starts within the hour" rather than
// "starts in 59 to 60 minutes". A restart or a slow tick would step straight
// over a narrow band and the customer would simply never be reminded; with
// this shape a missed tick is caught by the next one, and the sent-at stamp is
// what keeps it to a single send.
const runReminderSweep = async () => {
  const now = new Date();
  const until = new Date(now.getTime() + LEAD_MS);

  const candidates = await PromoSignup.find({
    status: 'qualified',
    reminder_email_sent_at: null,
    schedule_date: { $in: [...new Set([watDateKey(now), watDateKey(until)])] },
  }).lean();

  const due = candidates.filter((s) => {
    const start = sessionStart(s);
    return start > now && start <= until;
  });

  if (!due.length) return 0;

  let sent = 0;
  // eslint-disable-next-line no-restricted-syntax -- sequential on purpose, see below
  for (const signup of due) {
    // Sequential, not Promise.all: this is a handful of records per tick and
    // firing them in parallel only risks tripping a provider rate limit for a
    // few milliseconds of gain.
    // eslint-disable-next-line no-await-in-loop
    const ok = await sendReminder(signup);
    if (ok) {
      // eslint-disable-next-line no-await-in-loop
      await PromoSignup.updateOne(
        { _id: signup._id },
        { $set: { reminder_email_sent_at: new Date() } },
      );
      sent += 1;
    }
  }

  logger.info({ due: due.length, sent }, 'promo reminder sweep complete');
  return sent;
};

const startPromoReminderJob = () => {
  const tick = () => runReminderSweep().catch(
    (err) => logger.warn({ err }, 'promo reminder sweep failed'),
  );

  tick();
  const timer = setInterval(tick, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();

  logger.info({ interval_ms: TICK_MS, lead_ms: LEAD_MS }, 'promo reminder job started');
  return () => clearInterval(timer);
};

module.exports = { startPromoReminderJob, runReminderSweep, sessionStart };
