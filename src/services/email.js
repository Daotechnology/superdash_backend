'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('../utils/logger');

const MAILGUN_BASE_URL = 'https://api.mailgun.net/v3';

// Fire-and-forget by design — the same pattern as services/audit.js. A user
// gets created (or any other feature that calls this) regardless of whether
// the email actually goes out; a Mailgun outage must never block or fail
// the request that triggered it. Callers don't await this for that reason.
const sendEmail = async ({ to, subject, text, html }) => {
  const { apiKey, domain, from } = config.mailgun;
  if (!apiKey || !domain || !from) {
    logger.warn({ to, subject }, 'Mailgun not configured — skipping email send');
    return;
  }

  const body = new URLSearchParams({
    from, to, subject, text, ...(html && { html }),
  });

  try {
    await axios.post(`${MAILGUN_BASE_URL}/${domain}/messages`, body, {
      auth: { username: 'api', password: apiKey },
      timeout: 10000,
    });
  } catch (err) {
    logger.error(
      { err: err.response?.data ?? err.message, to, subject },
      'Failed to send email via Mailgun',
    );
  }
};

// TEMPORARY — campaign only, remove with src/api/promo/.
//
// A second transport rather than a replacement for Mailgun above: the campaign
// sends from noreply@qoraymobility.com through ZeptoMail, while the existing
// account emails keep going out on the Mailgun domain they already use. Mixing
// the two would mean re-verifying a sending domain mid-campaign for no gain.
//
// Returns true only on a confirmed send. Unlike sendEmail this reports its
// outcome, because the promo callers record a sent-at timestamp and must not
// mark an email delivered when it was not — that timestamp is what stops the
// reminder job sending twice.
const ZEPTOMAIL_URL = 'https://api.zeptomail.com/v1.1/email';

const sendPromoEmail = async ({ to, toName, subject, html, text }) => {
  const { zeptomailToken, mailFrom, mailFromName } = config.promo;
  if (!zeptomailToken || !mailFrom) {
    logger.warn({ to, subject }, 'ZeptoMail not configured — skipping promo email');
    return false;
  }

  try {
    await axios.post(
      ZEPTOMAIL_URL,
      {
        from: { address: mailFrom, name: mailFromName },
        to: [{ email_address: { address: to, ...(toName && { name: toName }) } }],
        subject,
        htmlbody: html,
        ...(text && { textbody: text }),
      },
      {
        headers: {
          // ZeptoMail's scheme name, not a bearer token — the value already
          // carries its own "Zoho-enczapikey " prefix.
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
      'Failed to send promo email via ZeptoMail',
    );
    return false;
  }
};

// Sent when an admin adds a new user (see api/users/controller.js). Deliberately
// doesn't include the password the admin set — plaintext credentials in an
// email are a real exposure if that inbox is ever compromised or forwarded.
// The admin is expected to share the password with the new user directly,
// out of band.
const sendUserCreatedEmail = ({ email, name, roleName }) => sendEmail({
  to: email,
  subject: 'Your superdash account has been created',
  text: `Hi ${name},\n\n`
    + `An administrator has created a superdash account for you (${email}), with the "${roleName}" role.\n\n`
    + 'Your administrator will share your password with you separately. Once you have it, log in at the superdash dashboard.\n\n'
    + "If you weren't expecting this, contact your administrator.",
  html: `<p>Hi ${name},</p>`
    + `<p>An administrator has created a superdash account for you (<b>${email}</b>), with the "<b>${roleName}</b>" role.</p>`
    + '<p>Your administrator will share your password with you separately. Once you have it, log in at the superdash dashboard.</p>'
    + "<p>If you weren't expecting this, contact your administrator.</p>",
});

module.exports = { sendEmail, sendUserCreatedEmail, sendPromoEmail };
