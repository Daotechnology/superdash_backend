'use strict';

const axios = require('axios');
const config = require('../config');
const { AppError } = require('./errors');

// axios throws on any non-2xx with a generic message ("Request failed with
// status code 502"), which errorHandler then flattens to a bare 500 — the
// aggregator's real status and reason (e.g. "charge point LAAAA01002 not
// connected") would otherwise never reach the caller. Rethrows as an
// AppError carrying the aggregator's actual status/message through.
const rethrowAggregatorError = (err) => {
  const status = err.response?.status;
  const message = err.response?.data?.error?.message ?? err.response?.data?.message ?? err.message;
  if (status) throw new AppError(message, status);
  throw err;
};

const callAggregatorRaw = async (path, params) => {
  try {
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
      params,
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout: 12000,
    });
    return data ?? {};
  } catch (err) {
    return rethrowAggregatorError(err);
  }
};

const callAggregator = async (path, params) => (await callAggregatorRaw(path, params)).data ?? {};

const callAggregatorPost = async (path, body = null) => {
  try {
    const { data } = await axios.post(`${config.aggregator.baseUrl}/api/v1/${path}`, body, {
      headers: { 'X-Api-Key': config.aggregator.apiKey, 'Content-Type': 'application/json' },
      timeout: 15000,
    });
    return data ?? {};
  } catch (err) {
    return rethrowAggregatorError(err);
  }
};

module.exports = { rethrowAggregatorError, callAggregatorRaw, callAggregator, callAggregatorPost };
