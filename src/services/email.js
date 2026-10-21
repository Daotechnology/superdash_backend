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
 * Sent when an admin adds a new user (see api/users/controller.js).
 *
 * Deliberately does not include the password the admin set — plaintext
 * credentials in an email are a real exposure if that inbox is ever
 * compromised or forwarded. The admin shares the password out of band.
 *
 * Not awaited by its caller: a user gets created whether or not the email goes
 * out, and a ZeptoMail outage must never fail the request that created them.
 */
const sendUserCreatedEmail = ({ email, name, roleName }) => {
  const title = 'Your SuperDash account is ready';

  const html = tpl.shell(title, [
    tpl.paragraph(`Hi ${tpl.esc(name)},`),
    tpl.paragraph('An administrator has created a SuperDash account for you.'),
    tpl.detailTable([
      tpl.detailRow('Email', email),
      tpl.detailRow('Role', roleName),
    ]),
    tpl.paragraph('Your administrator will share your password with you separately. Once you have it, you can sign in to the SuperDash dashboard.'),
    tpl.paragraph(`<span style="color:${tpl.MUTED};">If you weren't expecting this, please contact your administrator.</span>`),
  ].join(''));

  const text = `Hi ${name},\n\n`
    + 'An administrator has created a SuperDash account for you.\n\n'
    + `Email: ${email}\n`
    + `Role: ${roleName}\n\n`
    + 'Your administrator will share your password with you separately. '
    + 'Once you have it, you can sign in to the SuperDash dashboard.\n\n'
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

module.exports = {
  sendMail, sendUserCreatedEmail, sendPromoEmail, sendPasswordResetCodeEmail,
};
