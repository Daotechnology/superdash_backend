'use strict';

const crypto = require('crypto');
const axios = require('axios');
const { StatusCodes } = require('http-status-codes');
const config = require('../config');
const { AppError, NotFoundError } = require('./errors');

// Qoray Pay's SuperDash auth: a static key plus a signature that rotates
// daily — hex sha256 of "Superdash" + today's date. Computed per request so a
// long-running process never carries yesterday's signature past midnight.
// Date is taken in UTC; Qoray Pay hasn't said which timezone it checks
// against, and the two only disagree between 00:00 and 01:00 Lagos time.
const signature = () => {
  const today = new Date().toISOString().slice(0, 10);
  return crypto.createHash('sha256').update(`Superdash${today}`).digest('hex');
};

// Qoray Pay is Django REST Framework, so errors come back as {detail}. Its
// 401/403 means *superdash's* credentials were refused — passing that status
// straight through would read to the frontend as the logged-in user's
// session being invalid, so it's surfaced as a 502 upstream failure instead.
const rethrowQorayPayError = (err) => {
  const status = err.response?.status;
  if (!status) throw err;
  const message = err.response?.data?.detail ?? err.message;
  if (status === StatusCodes.UNAUTHORIZED || status === StatusCodes.FORBIDDEN) {
    throw new AppError(`Qoray Pay rejected SuperDash credentials: ${message}`, StatusCodes.BAD_GATEWAY);
  }
  if (status === StatusCodes.NOT_FOUND) throw new NotFoundError(message);
  throw new AppError(message, status);
};

// GET ${baseUrl}/superdash/{path}. Returns Qoray Pay's body unwrapped — its
// responses carry no envelope, only the payload plus last_synced_at.
const callQorayPay = async (path, params) => {
  if (!config.qorayPay.apiKey) {
    throw new AppError('Qoray Pay integration is not configured (QORAY_PAY_API_KEY unset)', StatusCodes.SERVICE_UNAVAILABLE);
  }
  try {
    const { data } = await axios.get(`${config.qorayPay.baseUrl}/superdash/${path}`, {
      params,
      headers: { 'X-Api-Key': config.qorayPay.apiKey, 'X-Signature': signature() },
      timeout: 15000,
    });
    return data ?? {};
  } catch (err) {
    return rethrowQorayPayError(err);
  }
};

module.exports = { callQorayPay, signature };
