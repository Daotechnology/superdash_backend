'use strict';

require('dotenv').config();

const Joi = require('joi');

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().integer().min(1).max(65535).default(3000),
  APP_NAME: Joi.string().default('superdash'),

  CORS_ORIGIN: Joi.string().default('*'),
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: Joi.number().integer().default(100),

  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace')
    .default('info'),

  DATABASE_URL: Joi.string().required(),

  JWT_SECRET: Joi.string().min(32).required(),
  JWT_EXPIRES_IN: Joi.string().default('7d'),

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

  // Optional — email sending is a best-effort side effect (see
  // services/email.js), never a startup requirement. Unset means emails are
  // skipped with a warning log instead of failing the request that
  // triggered them.
  MAILGUN_API_KEY: Joi.string().allow('').default(''),
  MAILGUN_DOMAIN_NAME: Joi.string().allow('').default(''),
  MAILGUN_FROM: Joi.string().allow('').default(''),

  // TEMPORARY — Independence Day campaign (October 2026). Google Apps Script
  // Web App /exec URL that appends each signup to the live sheet the station
  // managers read; see src/api/promo/sheet.js for the script itself.
  //
  // Optional on purpose: an unset URL must not stop the service booting, and
  // signups are still stored and recoverable via POST /promo/resync once it is
  // configured. Remove this along with src/api/promo/ after the campaign.
  PROMO_SHEET_WEBHOOK_URL: Joi.string().uri().allow('').default(''),

  // TEMPORARY — campaign only. ZeptoMail sends the signup confirmation and the
  // one-hour reminder. Optional for the same reason as the sheet webhook: an
  // unset token must not stop the service booting. Unset means the emails are
  // skipped with a warning and the signup itself still succeeds.
  ZEPTOMAIL_TOKEN: Joi.string().allow('').default(''),
  PROMO_MAIL_FROM: Joi.string().email().allow('').default(''),
  PROMO_MAIL_FROM_NAME: Joi.string().allow('').default('QORAY'),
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

  mailgun: {
    apiKey: env.MAILGUN_API_KEY,
    domain: env.MAILGUN_DOMAIN_NAME,
    from: env.MAILGUN_FROM,
  },

  // TEMPORARY — campaign only, remove with src/api/promo/.
  promo: {
    sheetWebhookUrl: env.PROMO_SHEET_WEBHOOK_URL,
    zeptomailToken: env.ZEPTOMAIL_TOKEN,
    mailFrom: env.PROMO_MAIL_FROM,
    mailFromName: env.PROMO_MAIL_FROM_NAME,
  },
};
