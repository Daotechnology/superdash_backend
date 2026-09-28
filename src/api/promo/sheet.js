'use strict';

// TEMPORARY — see src/models/promoSignup.js for the removal note.

const axios = require('axios');
const config = require('../../config');
const logger = require('../../utils/logger');

// Rows are delivered to a Google Apps Script Web App rather than the Sheets
// API. For a campaign measured in weeks that trade is worth making: a Web App
// is one URL in the environment, where the Sheets API would mean a new npm
// dependency, a service-account key to provision and rotate, and IAM to unpick
// again afterwards. The script on the other end does a single appendRow.
//
// To create it: Extensions > Apps Script on the sheet, then
//
//   function doPost(e) {
//     var row = JSON.parse(e.postData.contents);
//     SpreadsheetApp.getActiveSheet().appendRow([
//       row.submitted_at, row.status, row.disqualification_reasons,
//       row.first_name, row.last_name, row.email, row.phone,
//       row.vehicle_type, row.vehicle_registration, row.connector_type,
//       row.vehicle_category, row.preferred_station,
//       row.schedule_date, row.schedule_time,
//     ]);
//     return ContentService.createTextOutput('ok');
//   }
//
// Deploy > New deployment > Web app, execute as yourself, access "Anyone",
// then put the resulting /exec URL in PROMO_SHEET_WEBHOOK_URL.

const TIMEOUT_MS = 8000;

// Flattened deliberately: appendRow wants scalars, and a station manager
// reading the sheet wants the reason spelled out on the row rather than a
// nested object they have to interpret.
const toRow = (doc) => ({
  submitted_at: doc.createdAt ? new Date(doc.createdAt).toISOString() : new Date().toISOString(),
  status: doc.status,
  disqualification_reasons: (doc.disqualification_reasons || []).join(', '),
  first_name: doc.first_name,
  last_name: doc.last_name,
  email: doc.email,
  phone: doc.phone,
  vehicle_type: doc.vehicle_type,
  vehicle_registration: doc.vehicle_registration,
  connector_type: doc.connector_type,
  vehicle_category: doc.vehicle_category,
  preferred_station: doc.preferred_station,
  schedule_date: doc.schedule_date ? new Date(doc.schedule_date).toISOString().slice(0, 10) : '',
  schedule_time: doc.schedule_time,
});

/**
 * Appends one signup to the live sheet.
 *
 * Never throws. A sheet that is unreachable, misconfigured or slow must not
 * cost us the signup — the row is already committed to MongoDB by the time
 * this runs, and POST /promo/resync re-sends anything that did not land.
 *
 * Returns true only on a confirmed 2xx.
 */
const pushToSheet = async (doc) => {
  const url = config.promo.sheetWebhookUrl;
  if (!url) {
    logger.warn(
      { signup_id: String(doc._id) },
      'PROMO_SHEET_WEBHOOK_URL is not set — signup stored but not sent to the sheet',
    );
    return false;
  }

  try {
    // Apps Script answers a POST with a 302 to script.googleusercontent.com
    // and serves the real response from there, so redirects must be followed
    // for the status check below to mean anything.
    const res = await axios.post(url, toRow(doc), {
      timeout: TIMEOUT_MS,
      maxRedirects: 5,
      headers: { 'Content-Type': 'application/json' },
    });
    logger.info({ signup_id: String(doc._id), status: res.status }, 'Promo signup sent to sheet');
    return true;
  } catch (err) {
    logger.error(
      { err, signup_id: String(doc._id) },
      'Promo signup could not be sent to the sheet — stored, will need resync',
    );
    return false;
  }
};

module.exports = { pushToSheet };
