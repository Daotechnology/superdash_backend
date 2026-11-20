'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');
const tpl = require('./emailTemplate');

const ZEPTOMAIL_URL = 'https://api.zeptomail.com/v1.1/email';

/**
 * Sends one transactional email through ZeptoMail.
 *
 * This is the only outbound mail transport in the service. It replaced
 * Mailgun on 2026-10-06: account mail used to go out from the Mailgun
 * gabbihealth.com domain, so a new colleague's first message from SuperDash
 * arrived from a company they had never heard of. Everything now sends from
 * noreply@qoraymobility.com (MAIL_FROM).
 *
 * `from`/`fromName` override the service default. The campaign uses that to
 * send under its own display name; nothing else should need it.
 *
 * Returns true only on a confirmed send, so callers that record a sent-at
 * timestamp cannot mark an email delivered when it was not — that timestamp is
 * what stops the promo reminder job sending twice. Never throws: email is a
 * best-effort side effect and must not fail the request that triggered it.
 */
const sendMail = async ({
  to, toName, subject, html, text, from, fromName,
}) => {
  const { zeptomailToken } = config.mail;
  const address = from || config.mail.from;
  const name = fromName || config.mail.fromName;

  if (!zeptomailToken || !address) {
    logger.warn({ to, subject }, 'ZeptoMail not configured — skipping email send');
    return false;
  }

  try {
    await axios.post(
      ZEPTOMAIL_URL,
      {
        from: { address, name },
        to: [{ email_address: { address: to, ...(toName && { name: toName }) } }],
        subject,
        htmlbody: html,
        ...(text && { textbody: text }),
      },
      {
        headers: {
          // ZeptoMail's own scheme name, not a bearer token. The configured
          // value usually already carries the "Zoho-enczapikey " prefix, so
          // adding it unconditionally would produce it twice.
          Authorization: zeptomailToken.startsWith('Zoho-enczapikey')
            ? zeptomailToken
            : `Zoho-enczapikey ${zeptomailToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      },
    );
    return true;
  } catch (err) {
    logger.error(
      { err: err.response?.data ?? err.message, to, subject },
      'Failed to send email via ZeptoMail',
    );
    return false;
  }
};

// TEMPORARY — campaign only, remove with src/api/promo/.
//
// Kept as a named wrapper so the promo module can send under its own
// from-address without knowing anything about transports. config.promo.mailFrom
// falls back to MAIL_FROM, so deleting the campaign's env vars with the module
// leaves this harmless even if a caller lingers.
const sendPromoEmail = ({
  to, toName, subject, html, text,
}) => sendMail({
  to,
  toName,
  subject,
  html,
  text,
  from: config.promo.mailFrom,
  fromName: config.promo.mailFromName,
});

/**
 * Welcome email for an account created through POST /users, carrying the
 * sign-in email and the password the admin set, with an instruction to change
 * it straight away.
 *
 * Sending the password is a deliberate product decision: new admins were not
 * getting their passwords out of band, and an account nobody can sign in to is
 * worse than a temporary password in an inbox. The mitigation is in the copy —
 * change it on first sign-in (POST /auth/change-password), or use Forgot
 * password (POST /auth/forgot-password) if this email is lost.
 *
 * Returns sendMail's boolean so the caller can tell the admin whether it went.
 */
const sendUserCreatedEmail = ({
  email, name, roleName, password,
}) => {
  const title = 'Your SuperDash account is ready';

  const html = tpl.shell(title, [
    tpl.paragraph(`Hi ${tpl.esc(name)},`),
    tpl.paragraph('An administrator has created a SuperDash account for you. Here are your sign-in details:'),
    tpl.detailTable([
      tpl.detailRow('Email', email),
      tpl.detailRow('Temporary password', password),
      tpl.detailRow('Role', roleName),
    ]),
    tpl.button('Sign in to SuperDash', config.mail.dashboardUrl),
    tpl.paragraph(`<span style="color:${tpl.MUTED};font-size:13px;">Or open <a href="${tpl.esc(config.mail.dashboardUrl)}" style="color:${tpl.BRAND_GREEN};">${tpl.esc(config.mail.dashboardUrl)}</a> in your browser.</span>`),
    tpl.paragraph('<strong>Please change this password as soon as you sign in</strong> — go to your profile and choose <strong>Change password</strong>. Anyone who sees this email could use it until you do.'),
    tpl.paragraph('If you lose this email or forget your password, use <strong>Forgot password</strong> on the sign-in screen to get a reset code.'),
    tpl.paragraph(`<span style="color:${tpl.MUTED};">If you weren't expecting this, please contact your administrator.</span>`),
  ].join(''));

  const text = `Hi ${name},\n\n`
    + 'An administrator has created a SuperDash account for you. Here are your sign-in details:\n\n'
    + `Email: ${email}\n`
    + `Temporary password: ${password}\n`
    + `Role: ${roleName}\n\n`
    + `Sign in to SuperDash: ${config.mail.dashboardUrl}\n\n`
    + 'Please change this password as soon as you sign in: go to your profile and choose Change password. '
    + 'Anyone who sees this email could use it until you do.\n\n'
    + 'If you lose this email or forget your password, use Forgot password on the sign-in screen to get a reset code.\n\n'
    + "If you weren't expecting this, please contact your administrator.\n";

  return sendMail({
    to: email, toName: name, subject: title, html, text,
  });
};

/**
 * The one-time code for POST /auth/reset-password. Awaited by its caller only
 * to log a failure — the forgot-password response is the same either way, so
 * it never reveals whether the address exists.
 */
const sendPasswordResetCodeEmail = ({ email, name, code, minutes }) => {
  const title = 'Your SuperDash password reset code';

  const html = tpl.shell(title, [
    tpl.paragraph(`Hi ${tpl.esc(name || 'there')},`),
    tpl.paragraph('Use this code to reset your SuperDash password:'),
    tpl.paragraph(`<span style="font-size:28px;font-weight:700;letter-spacing:6px;">${tpl.esc(code)}</span>`),
    tpl.paragraph(`It expires in ${minutes} minutes and can only be used once.`),
    tpl.paragraph(`<span style="color:${tpl.MUTED};">If you didn't ask to reset your password, you can ignore this email — your password hasn't changed.</span>`),
  ].join(''));

  const text = `Hi ${name || 'there'},\n\n`
    + `Your SuperDash password reset code is: ${code}\n\n`
    + `It expires in ${minutes} minutes and can only be used once.\n\n`
    + "If you didn't ask to reset your password, you can ignore this email — your password hasn't changed.\n";

  return sendMail({
    to: email, toName: name, subject: title, html, text,
  });
};

// What a Priority Charge booking event is called in the email subject.
const BOOKING_EVENT_TITLES = {
  'priority_booking.confirmed': 'New priority booking',
  'priority_booking.cancelled': 'Priority booking cancelled',
  'priority_booking.reminder': 'Priority booking coming up',
  'priority_booking.session_complete': 'Priority charge completed',
  'priority_booking.extended': 'Priority booking extended',
  'priority_booking.session_paid': 'Priority session paid',
  'priority_booking.session_refund_due': 'Refund due on a priority booking',
  'priority_booking.late_fee_refund_due': 'Refund due on a priority booking',
};

/**
 * Tells a station's staff about a Priority Charge booking event - one email
 * per recipient, sent alongside the in-app notification (see
 * api/priority-bookings/controller.js receiveEvent). Returns sendMail's
 * boolean.
 */
const sendStationBookingEmail = ({
  to, name, type, message, stationName, bookingRef, customerName, licensePlate, date, slot,
}) => {
  const title = BOOKING_EVENT_TITLES[type] ?? 'Priority booking update';
  const subject = `${title}: ${bookingRef}${stationName ? ` at ${stationName}` : ''}`;
  const rows = [
    ['Booking', bookingRef],
    ['Station', stationName],
    ['Customer', customerName],
    ['Vehicle', licensePlate],
    ['Date', date],
    ['Slot', slot],
  ].filter(([, v]) => v);

  const html = tpl.shell(title, [
    tpl.paragraph(`Hi ${tpl.esc(name || 'there')},`),
    tpl.paragraph(tpl.esc(message)),
    tpl.detailTable(rows.map(([k, v]) => tpl.detailRow(k, v))),
    tpl.button('Open Priority bookings', config.mail.dashboardUrl),
  ].join(''));

  const text = `Hi ${name || 'there'},\n\n${message}\n\n`
    + rows.map(([k, v]) => `${k}: ${v}`).join('\n')
    + `\n\nOpen SuperDash: ${config.mail.dashboardUrl}\n`;

  return sendMail({
    to, toName: name, subject, html, text,
  });
};

module.exports = {
  sendStationBookingEmail,
  sendMail, sendUserCreatedEmail, sendPromoEmail, sendPasswordResetCodeEmail,
};
