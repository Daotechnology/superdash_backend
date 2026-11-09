'use strict';

const axios = require('axios');
const { StatusCodes } = require('http-status-codes');
const config = require('../config');
const { AppError, NotFoundError } = require('./errors');

// The Qoray Priority Charge service's /internal API, which only SuperDash
// calls. Authenticated by the same shared key that service uses to read plans
// from us (PRIORITY_CHARGE_SERVICE_KEY), sent the other way.
//
// Its 401/403 means *SuperDash's* key was refused — passing that through would
// read to the frontend as the logged-in user's session being invalid, so it is
// surfaced as a 502 upstream failure instead, as with Qoray Pay.
const rethrow = (err) => {
  const status = err.response?.status;
  if (!status) {
    throw new AppError('Priority Charge service is unreachable', StatusCodes.BAD_GATEWAY);
  }
  const message = err.response?.data?.message ?? err.message;
  if (status === StatusCodes.UNAUTHORIZED || status === StatusCodes.FORBIDDEN) {
    throw new AppError(`Priority Charge rejected SuperDash's service key: ${message}`, StatusCodes.BAD_GATEWAY);
  }
  if (status === StatusCodes.NOT_FOUND) throw new NotFoundError(message);
  throw new AppError(message, status);
};

// GET ${baseUrl}/internal/{path}. Returns the service's full body
// ({ success, message, data, meta? }).
const callPriorityCharge = async (path, params) => {
  if (!config.priorityCharge.serviceKey) {
    throw new AppError('Priority Charge integration is not configured (PRIORITY_CHARGE_SERVICE_KEY unset)', StatusCodes.SERVICE_UNAVAILABLE);
  }
  try {
    const { data } = await axios.get(`${config.priorityCharge.baseUrl}/internal/${path}`, {
      params,
      headers: { 'X-Service-Key': config.priorityCharge.serviceKey },
      timeout: 15000,
    });
    return data;
  } catch (err) {
    return rethrow(err);
  }
};

// POST ${baseUrl}/internal/{path} with a JSON body.
const postPriorityCharge = async (path, body) => {
  if (!config.priorityCharge.serviceKey) {
    throw new AppError('Priority Charge integration is not configured (PRIORITY_CHARGE_SERVICE_KEY unset)', StatusCodes.SERVICE_UNAVAILABLE);
  }
  try {
    const { data } = await axios.post(`${config.priorityCharge.baseUrl}/internal/${path}`, body, {
      headers: { 'X-Service-Key': config.priorityCharge.serviceKey },
      timeout: 15000,
    });
    return data;
  } catch (err) {
    return rethrow(err);
  }
};

module.exports = { callPriorityCharge, postPriorityCharge };
