'use strict';

require('dotenv').config();

const Joi = require('joi');

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().integer().min(1).max(65535).default(3000),
  APP_NAME: Joi.string().default('superdash'),

  CORS_ORIGIN: Joi.string().default('*'),
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().default(15 * 60 * 1000),
  // Per client address, every route. A dashboard page makes ~10 requests and
  // live views poll, so this is set to stop floods, not people.
  RATE_LIMIT_MAX: Joi.number().integer().default(5000),

  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace')
    .default('info'),

  DATABASE_URL: Joi.string().required(),

  JWT_SECRET: Joi.string().min(32).required(),

  // Access token lifetime. Still 7d so that adding refresh tokens did not sign
  // everyone out — nothing breaks for a client that has not learned to refresh
  // yet. Drop this to 15m once the frontend handles a 401 by calling
  // POST /auth/refresh and retrying; that is the point at which refresh tokens
  // start paying for themselves, because until then a stolen access token is
  // still good for a week and no amount of revocation on our side touches it.
  JWT_EXPIRES_IN: Joi.string().default('7d'),

  // Refresh token lifetime, and therefore the maximum length of one login
  // session — it is an absolute deadline set at login and deliberately NOT
  // extended by rotation (see models/refreshToken.js issue()). A user active
  // every day signs in again every 30 days.
  REFRESH_TOKEN_EXPIRES_IN_DAYS: Joi.number().integer().min(1).max(365).default(30),

  ADMIN_API_KEY: Joi.string().min(16).required(),

  MAPS_API_KEY: Joi.string().required(),
  // ISO 3166-1 alpha-2 country to confine geocoding to. Without it, place
  // names that exist in more than one country resolve to the wrong one —
  // "Marina, Lagos" returns Lagos, Portugal rather than Lagos, Nigeria.
  MAPS_COUNTRY_CODE: Joi.string().lowercase().length(2).default('ng'),

  AGGREGATOR_BASE_URL: Joi.string().uri().required(),
  AGGREGATOR_API_KEY: Joi.string().min(16).required(),

  // Qoray Pay's /superdash/ API — the Finance Module's system of record for
  // drivers, wallets, loans, contributions and session payments. Optional so
  // an unconfigured deployment still boots; the /finance routes answer 503
  // until the key is set.
  QORAY_PAY_BASE_URL: Joi.string().uri().default('https://payment-admin-api.qoraymobility.com/api/v1'),
  QORAY_PAY_API_KEY: Joi.string().allow('').default(''),

  // Shared secret the Qoray Priority Charge service sends as X-Service-Key to
  // read plans from GET /priority-plans/internal. Optional so SuperDash still
  // boots without it; that one route answers 503 until it is set.
  PRIORITY_CHARGE_SERVICE_KEY: Joi.string().min(32).allow('').default(''),
  // Where SuperDash reaches that service to read its bookings — over the
  // shared Docker network by default, never through the public site.
  PRIORITY_CHARGE_BASE_URL: Joi.string().uri().default('http://priority-charge:3100/api/v1'),

  // Transactional email, sent through ZeptoMail (Zoho).
  //
  // Optional — email sending is a best-effort side effect (see
  // services/email.js), never a startup requirement. Unset means emails are
  // skipped with a warning log instead of failing the request that
  // triggered them.
  //
  // Replaced Mailgun on 2026-10-06. Account mail used to go out from the
  // Mailgun gabbihealth.com domain, which is not a domain Qoray staff
  // recognise as their own employer's — a new colleague's first message from
  // us arrived from a company they had never heard of.
  MAIL_FROM: Joi.string().email().allow('').default(''),
  MAIL_FROM_NAME: Joi.string().allow('').default('Qoray Mobility'),
  // Where account emails send people to sign in (the invitation button).
  DASHBOARD_URL: Joi.string().uri({ scheme: ['https', 'http'] }).default('https://superdash.qoray.co'),
  // The contact address in the footer of every SuperDash email.
  MAIL_CONTACT_EMAIL: Joi.string().email().default('info@qoraymobility.com'),

  // TEMPORARY — Independence Day campaign (October 2026). Google Apps Script
  // Web App /exec URL that appends each signup to the live sheet the station
  // managers read; see src/api/promo/sheet.js for the script itself.
  //
  // Optional on purpose: an unset URL must not stop the service booting, and
  // signups are still stored and recoverable via POST /promo/resync once it is
  // configured. Remove this along with src/api/promo/ after the campaign.
  PROMO_SHEET_WEBHOOK_URL: Joi.string().uri().allow('').default(''),

  // The ZeptoMail credential, shared by account mail and the campaign. Not
  // promo-specific despite where it was introduced — it is the transport for
  // everything this service sends. Optional for the same reason as the sheet
  // webhook: an unset token must not stop the service booting.
  ZEPTOMAIL_TOKEN: Joi.string().allow('').default(''),

  // TEMPORARY — campaign only. Let the campaign send under its own
  // from-address and display name; both fall back to MAIL_FROM /
  // MAIL_FROM_NAME when unset, so deleting them with the promo module leaves
  // account mail working.
  PROMO_MAIL_FROM: Joi.string().email().allow('').default(''),
  PROMO_MAIL_FROM_NAME: Joi.string().allow('').default(''),
}).unknown(true);

const { error, value: env } = schema.validate(process.env);

if (error) {
  throw new Error(`Config validation error: ${error.message}`);
}

module.exports = {
  env: env.NODE_ENV,
  port: env.PORT,
  appName: env.APP_NAME,
  isDev: env.NODE_ENV === 'development',
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',

  cors: {
    origin: env.CORS_ORIGIN,
  },

  rateLimit: {
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
  },

  log: {
    level: env.LOG_LEVEL,
  },

  db: {
    url: env.DATABASE_URL,
  },

  jwt: {
    secret: env.JWT_SECRET,
    expiresIn: env.JWT_EXPIRES_IN,
    refreshExpiresInDays: env.REFRESH_TOKEN_EXPIRES_IN_DAYS,
  },

  admin: {
    apiKey: env.ADMIN_API_KEY,
  },

  maps: {
    apiKey: env.MAPS_API_KEY,
    countryCode: env.MAPS_COUNTRY_CODE,
  },

  aggregator: {
    baseUrl: env.AGGREGATOR_BASE_URL,
    apiKey: env.AGGREGATOR_API_KEY,
  },

  qorayPay: {
    baseUrl: env.QORAY_PAY_BASE_URL,
    apiKey: env.QORAY_PAY_API_KEY,
  },

  priorityCharge: {
    serviceKey: env.PRIORITY_CHARGE_SERVICE_KEY,
    baseUrl: env.PRIORITY_CHARGE_BASE_URL,
  },

  mail: {
    zeptomailToken: env.ZEPTOMAIL_TOKEN,
    from: env.MAIL_FROM,
    fromName: env.MAIL_FROM_NAME,
    // Trailing slash dropped so links can be built by appending a path.
    dashboardUrl: env.DASHBOARD_URL.replace(/\/+$/, ''),
    contactEmail: env.MAIL_CONTACT_EMAIL,
  },

  // TEMPORARY — campaign only, remove with src/api/promo/.
  promo: {
    sheetWebhookUrl: env.PROMO_SHEET_WEBHOOK_URL,
    // Falls back to the service-wide sender, so the campaign needs its own
    // identity configured only if it actually wants a different one.
    mailFrom: env.PROMO_MAIL_FROM || env.MAIL_FROM,
    mailFromName: env.PROMO_MAIL_FROM_NAME || env.MAIL_FROM_NAME,
  },
};
