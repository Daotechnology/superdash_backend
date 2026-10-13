'use strict';

// TEMPORARY — Independence Day campaign (October 2026). Remove with the rest
// of src/api/promo/.
//
// Tells the SuperDash team about every new signup the moment it lands, so
// nobody has to keep the sheet open to notice one. Goes to every ACTIVE
// SuperDash user: pending invites have never signed in and suspended accounts
// have been deliberately cut off, so neither should be receiving customer
// details.
//
// Disqualified submissions are included and labelled as such. The team asked
// to see every request, and a burst of rejections (say, everyone arriving on
// CCS1) is itself something they need to know about.

const { sendMail } = require('../../services/email');
const tpl = require('../../services/emailTemplate');
const { User } = require('../../models/user');
const { DISQUALIFY_REASONS } = require('../../models/promoSignup');
const { prettyDate, prettyTime } = require('./emails');
const logger = require('../../utils/logger');

const REASON_LABELS = {
  [DISQUALIFY_REASONS.CONNECTOR_NOT_SUPPORTED]: 'Connector not supported',
  [DISQUALIFY_REASONS.COMMERCIAL_VEHICLE]: 'Commercial vehicle',
  [DISQUALIFY_REASONS.ALREADY_CLAIMED]: 'Already claimed',
};

const build = (s) => {
  const qualified = s.status === 'qualified';
  const name = `${s.first_name} ${s.last_name}`.trim();
  const when = `${prettyDate(s.schedule_date)}, ${prettyTime(s.station_id, s.schedule_time)}`;
  const reasons = (s.disqualification_reasons || []).map((r) => REASON_LABELS[r] || r).join(', ');
  const statusLabel = qualified ? 'Qualified' : `Disqualified (${reasons})`;

  const subject = `New promo signup (${qualified ? 'Qualified' : 'Disqualified'}): ${name}, ${s.preferred_station}`;
  const title = 'New promo signup';

  const fields = [
    ['Status', statusLabel],
    ['Name', name],
    ['Email', s.email],
    ['Phone', s.phone],
    ['Vehicle Type', s.vehicle_type],
    ['Vehicle Registration No.', s.vehicle_registration],
    ['Vehicle Category', s.vehicle_category],
    ['Connector Type', s.connector_type],
    ['Charging Station', s.preferred_station],
    ['Date & Time', when],
  ];

  // detailRow escapes its value, so the free-text fields from the public form
  // cannot inject markup into the team's inboxes.
  const html = tpl.shell(title, [
    tpl.paragraph('A new request has come in through the Independence Day promo form.'),
    tpl.detailTable(fields.map(([label, value]) => tpl.detailRow(label, value))),
    tpl.paragraph(`<span style="color:${tpl.MUTED};">You are receiving this because you have an active SuperDash account.</span>`),
  ].join(''));

  const text = 'A new request has come in through the Independence Day promo form.\n\n'
    + `${fields.map(([label, value]) => `${label}: ${value ?? ''}`).join('\n')}\n\n`
    + 'You are receiving this because you have an active SuperDash account.\n';

  return { subject, html, text };
};

/**
 * Emails every active SuperDash user about a new signup.
 *
 * Never throws and is not awaited by the signup handler: the applicant's
 * response, the sheet push and their own confirmation must not wait on, or be
 * failed by, a staff notification.
 */
const notifyTeam = async (signup) => {
  try {
    const users = await User.find({ status: 'active' }).select('email name').lean();
    if (!users.length) return;

    const { subject, html, text } = build(signup);
    const results = await Promise.all(users.map((u) => sendMail({
      to: u.email, toName: u.name, subject, html, text,
    })));

    const sent = results.filter(Boolean).length;
    logger.info({ signup: String(signup._id), recipients: users.length, sent }, 'promo signup team alert sent');
  } catch (err) {
    logger.error({ err, signup: String(signup._id) }, 'promo signup team alert failed');
  }
};

module.exports = { notifyTeam, build };
