'use strict';

const config = require('../config');

// Branded shell for transactional account email.
//
// Deliberately a separate file from src/api/promo/emails.js, which carries a
// near-identical shell. That module is temporary and is meant to be deleted
// whole when the campaign ends; sharing a template with it would make account
// mail — which is permanent — a reason not to delete it. A duplicated table
// layout is a cheaper price than a temporary module nobody can remove.
//
// Table-based layout with inline styles throughout, because that is what
// renders predictably in Outlook and Gmail. Nothing here should be "tidied"
// into modern CSS.

const BRAND_GREEN = '#3DBE3D';
const INK = '#111111';
const MUTED = '#555555';

// Brand assets live on a CDN rather than in this repo so marketing can swap
// them without a deploy. Unset is supported: the header degrades to a solid
// black band and the logo to the wordmark as text, both of which still read
// correctly.
const HEADER_IMAGE = process.env.MAIL_HEADER_IMAGE || '';
const LOGO_IMAGE = process.env.MAIL_LOGO_IMAGE || '';
// Shown in every email's footer (MAIL_CONTACT_EMAIL, validated in config).
const CONTACT_EMAIL = config.mail.contactEmail;

// Names and role names reach these templates from the database, where an
// admin typed them. They are interpolated into HTML, so they are escaped — an
// apostrophe in a surname must not be able to break the markup.
const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const header = (title) => `
  <tr>
    <td style="background-color:#000000;${HEADER_IMAGE ? `background-image:url('${HEADER_IMAGE}');background-size:cover;background-position:center;` : ''}padding:34px 32px 30px 32px;">
      <h1 style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:25px;line-height:32px;color:#ffffff;font-weight:bold;">${esc(title)}</h1>
    </td>
  </tr>
  <tr><td style="background-color:#000000;height:14px;line-height:14px;font-size:0;">&nbsp;</td></tr>`;

const footer = () => `
  <tr>
    <td style="padding:28px 32px 36px 32px;border-top:1px solid #eeeeee;">
      <a href="https://www.qoray.co" style="color:${BRAND_GREEN};font-size:14px;text-decoration:none;">www.qoray.co</a>
      <div style="padding-top:10px;">
        ${LOGO_IMAGE
    ? `<img src="${LOGO_IMAGE}" alt="QORAY" width="132" style="display:block;border:0;outline:none;">`
    : `<span style="font-family:Helvetica,Arial,sans-serif;font-size:22px;font-weight:bold;letter-spacing:1px;color:${INK};">QORAY</span>`}
      </div>
      <p style="margin:14px 0 0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:${MUTED};">
        Questions? Contact <a href="mailto:${esc(CONTACT_EMAIL)}" style="color:${BRAND_GREEN};text-decoration:none;">${esc(CONTACT_EMAIL)}</a>.
      </p>
      <p style="margin:6px 0 0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:${MUTED};">
        This is an automated message from SuperDash. Please do not reply to it.
      </p>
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
      <tr><td style="padding:30px 32px 10px 32px;">${body}</td></tr>
      ${footer()}
    </table>
  </td></tr>
</table>
</body></html>`;

const paragraph = (html) => `<p style="margin:0 0 16px;font-size:15px;line-height:23px;color:${INK};">${html}</p>`;

const detailRow = (label, value) => `
  <tr>
    <td style="padding:0 0 12px 0;font-size:15px;line-height:22px;color:${MUTED};width:40%;vertical-align:top;">${esc(label)}</td>
    <td style="padding:0 0 12px 0;font-size:15px;line-height:22px;color:${INK};font-weight:bold;vertical-align:top;">${esc(value)}</td>
  </tr>`;

const detailTable = (rows) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;">
    ${rows.join('')}
  </table>`;

// A call-to-action button. Built from a table with inline styles, not a styled
// <a> alone, because Outlook ignores padding and background on links: this is
// the form that renders as a button in Outlook, Gmail and Apple Mail alike.
const button = (label, href) => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;">
    <tr>
      <td align="center" bgcolor="${BRAND_GREEN}" style="border-radius:6px;background:${BRAND_GREEN};">
        <a href="${esc(href)}" target="_blank"
           style="display:inline-block;padding:12px 26px;font-size:15px;font-weight:bold;line-height:20px;color:#ffffff;text-decoration:none;border-radius:6px;">${esc(label)}</a>
      </td>
    </tr>
  </table>`;

module.exports = {
  shell, paragraph, detailRow, detailTable, button, esc, BRAND_GREEN, INK, MUTED,
};
