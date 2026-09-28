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

module.exports = { sendEmail, sendUserCreatedEmail };
