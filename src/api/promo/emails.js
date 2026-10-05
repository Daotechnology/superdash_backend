'use strict';

// TEMPORARY — Independence Day campaign (October 2026). Remove with the rest
// of src/api/promo/.
//
// Two transactional emails: a confirmation on a qualified signup, and a
// reminder an hour before the session. Both are built as tables with inline
// styles rather than modern CSS — Outlook and Gmail strip <style> blocks and
// ignore flex and grid, and a layout that collapses in a customer's inbox is
// worse than a plain one that holds.

const { sendPromoEmail } = require('../../services/email');
const { stationById } = require('../../models/promoSignup');

// Brand assets live on a CDN rather than in this repo so marketing can swap
// them without a deploy. Unset is a supported state: the header degrades to a
// solid black band and the logo to the wordmark as text, both of which still
// read correctly. Set PROMO_MAIL_HEADER_IMAGE / PROMO_MAIL_LOGO_IMAGE to use
// the designed versions.
const HEADER_IMAGE = process.env.PROMO_MAIL_HEADER_IMAGE || '';
const LOGO_IMAGE = process.env.PROMO_MAIL_LOGO_IMAGE || '';

const BRAND_GREEN = '#3DBE3D';
const INK = '#111111';

// Names and vehicle registrations are free text straight from the form. They
// are interpolated into HTML here, so they are escaped — an apostrophe in a
// surname should not be able to break the markup, and a pasted tag should not
// be able to inject anything into a customer's inbox.
const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "2026-10-01" -> "Thursday, 1 October 2026". Built from the parts rather than
// via Date so the weekday is the one the customer chose in Lagos, with no
// chance of a UTC parse shifting it to the previous day.
const prettyDate = (ymd) => {
  const [y, m, d] = String(ymd).split('-').map(Number);
  if (!y || !m || !d) return esc(ymd);
  const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday}, ${d} ${MONTHS[m - 1]} ${y}`;
};

// "10:00" -> "10:00 - 11:00 (WAT)". The slot length comes from the station
// config so this stays correct if a window is ever re-cut.
const prettyTime = (stationId, start) => {
  const station = stationById(stationId);
  const slot = station?.slots.find((s) => s.start === start);
  const range = slot ? `${slot.start} - ${slot.end}` : start;
  return `${range} (WAT)`;
};

const row = (label, value) => `
  <tr>
    <td style="padding:0 0 14px 0;font-size:15px;line-height:22px;color:${INK};width:45%;vertical-align:top;">${esc(label)}</td>
    <td style="padding:0 0 14px 0;font-size:15px;line-height:22px;color:${INK};font-weight:bold;vertical-align:top;">${value}</td>
  </tr>`;

const header = (title) => `
  <tr>
    <td style="background-color:#000000;${HEADER_IMAGE ? `background-image:url('${HEADER_IMAGE}');background-size:cover;background-position:center;` : ''}padding:34px 32px 30px 32px;">
      <h1 style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:27px;line-height:34px;color:#ffffff;font-weight:bold;">${esc(title)}</h1>
    </td>
  </tr>
  <tr><td style="background-color:#000000;height:14px;line-height:14px;font-size:0;">&nbsp;</td></tr>`;

const footer = () => `
  <tr>
    <td style="padding:28px 32px 36px 32px;">
      <a href="https://www.qoray.co" style="color:${BRAND_GREEN};font-size:14px;text-decoration:none;">www.qoray.co</a>
      <div style="padding-top:10px;">
        ${LOGO_IMAGE
    ? `<img src="${LOGO_IMAGE}" alt="QORAY" width="132" style="display:block;border:0;outline:none;">`
    : `<span style="font-family:Helvetica,Arial,sans-serif;font-size:22px;font-weight:bold;letter-spacing:1px;color:${INK};">QORAY</span>`}
      </div>
    </td>
  </tr>`;

const shell = (title, body) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background-color:#f1f1f1;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1f1f1;">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;background-color:#ffffff;font-family:Helvetica,Arial,sans-serif;">
      ${header(title)}
      <tr><td style="padding:30px 32px 0 32px;">${body}</td></tr>
      ${footer()}
    </table>
  </td></tr>
</table>
</body></html>`;

const CONFIRMATION_TITLE = 'Your Priority Charging Session Is Confirmed';
const REMINDER_TITLE = 'Your Charging Session Starts in 1 Hour';

const confirmationHtml = (s) => shell(CONFIRMATION_TITLE, `
  <p style="margin:0 0 20px 0;font-size:16px;line-height:24px;color:${INK};">Dear ${esc(s.first_name)}</p>
  <p style="margin:0 0 20px 0;font-size:15px;line-height:24px;color:${INK};">Great news! Your Priority Charging Session has been successfully confirmed.</p>
  <p style="margin:0 0 26px 0;font-size:15px;line-height:24px;color:${INK};">As part of your registration, you qualify for a free charging session at your selected station.</p>

  <p style="margin:0 0 10px 0;font-size:15px;line-height:22px;color:${INK};font-weight:bold;">Your Booking Details</p>
  <hr style="border:0;border-top:1px solid #d9d9d9;margin:0 0 20px 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    ${row('Name', esc(`${s.first_name} ${s.last_name}`))}
    ${row('Vehicle Type', esc(s.vehicle_type))}
    ${row('Vehicle Registration No.', esc(s.vehicle_registration))}
    ${row('Connector Type', esc(s.connector_type))}
    ${row('Charging Station', esc(s.preferred_station))}
    ${row('Date', prettyDate(s.schedule_date))}
    ${row('Time', prettyTime(s.station_id, s.schedule_time))}
  </table>

  <p style="margin:18px 0 10px 0;font-size:15px;line-height:22px;color:${INK};font-weight:bold;">What to do next:</p>
  <p style="margin:0 0 6px 0;font-size:15px;line-height:24px;color:${INK};">Simply arrive at your selected charging station on your scheduled date and time. Your booking details will be available to our team for verification.</p>
  <p style="margin:0 0 20px 0;font-size:15px;line-height:24px;color:${INK};">If you have any questions or need assistance with your booking, please contact us before your scheduled session.</p>
  <p style="margin:0 0 4px 0;font-size:15px;line-height:24px;color:${INK};">We look forward to powering your journey.</p>
`);

const reminderHtml = (s) => shell(REMINDER_TITLE, `
  <p style="margin:0 0 20px 0;font-size:16px;line-height:24px;color:${INK};">Dear ${esc(s.first_name)}</p>
  <p style="margin:0 0 26px 0;font-size:15px;line-height:24px;color:${INK};">Just a quick reminder that your Priority Charging Session is happening in 1 hour.</p>

  <p style="margin:0 0 10px 0;font-size:15px;line-height:22px;color:${INK};font-weight:bold;">Here are your session details:</p>
  <hr style="border:0;border-top:1px solid #d9d9d9;margin:0 0 20px 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    ${row('Charging Station', esc(s.preferred_station))}
    ${row('Date', prettyDate(s.schedule_date))}
    ${row('Time', prettyTime(s.station_id, s.schedule_time))}
    ${row('Vehicle Type', esc(s.vehicle_type))}
    ${row('Connector Type', esc(s.connector_type))}
  </table>

  <p style="margin:18px 0 20px 0;font-size:15px;line-height:24px;color:${INK};">Please plan to arrive at the charging station on time so you can enjoy your priority charging session.</p>
  <p style="margin:0 0 4px 0;font-size:15px;line-height:24px;color:${INK};">We look forward to seeing you soon and powering your journey.</p>
`);

// Plain-text alternatives. Not optional politeness: a transactional email with
// no text part scores worse with spam filters, and this one has to land.
const confirmationText = (s) => `Dear ${s.first_name}

Great news! Your Priority Charging Session has been successfully confirmed.

As part of your registration, you qualify for a free charging session at your selected station.

YOUR BOOKING DETAILS
Name: ${s.first_name} ${s.last_name}
Vehicle Type: ${s.vehicle_type}
Vehicle Registration No.: ${s.vehicle_registration}
Connector Type: ${s.connector_type}
Charging Station: ${s.preferred_station}
Date: ${prettyDate(s.schedule_date)}
Time: ${prettyTime(s.station_id, s.schedule_time)}

WHAT TO DO NEXT
Simply arrive at your selected charging station on your scheduled date and time. Your booking details will be available to our team for verification.

If you have any questions or need assistance with your booking, please contact us before your scheduled session.

We look forward to powering your journey.

www.qoray.co`;

const reminderText = (s) => `Dear ${s.first_name}

Just a quick reminder that your Priority Charging Session is happening in 1 hour.

YOUR SESSION DETAILS
Charging Station: ${s.preferred_station}
Date: ${prettyDate(s.schedule_date)}
Time: ${prettyTime(s.station_id, s.schedule_time)}
Vehicle Type: ${s.vehicle_type}
Connector Type: ${s.connector_type}

Please plan to arrive at the charging station on time so you can enjoy your priority charging session.

We look forward to seeing you soon and powering your journey.

www.qoray.co`;

const sendConfirmation = (signup) => sendPromoEmail({
  to: signup.email,
  toName: `${signup.first_name} ${signup.last_name}`.trim(),
  subject: CONFIRMATION_TITLE,
  html: confirmationHtml(signup),
  text: confirmationText(signup),
});

const sendReminder = (signup) => sendPromoEmail({
  to: signup.email,
  toName: `${signup.first_name} ${signup.last_name}`.trim(),
  subject: REMINDER_TITLE,
  html: reminderHtml(signup),
  text: reminderText(signup),
});

module.exports = {
  sendConfirmation,
  sendReminder,
  confirmationHtml,
  reminderHtml,
  prettyDate,
  prettyTime,
};
