'use strict';

const axios = require('axios');
const config = require('../config');

// Short-lived cache for slow, read-only aggregator queries (station stats and
// analytics), keyed by path + params.
//
// Several of those queries take seconds on the aggregator's events
// collection, and a station page fires them again on every load and every
// viewer. For thirty seconds the same question gets the same answer, and
// concurrent identical requests share one upstream call instead of stacking
// up behind each other. A failed call is not cached, so the next load retries.
const DEFAULT_TTL_MS = 30 * 1000;
const MAX_ENTRIES = 500;
const cache = new Map();

const keyOf = (path, params) => `${path}?${Object.keys(params ?? {}).sort()
  .map((k) => `${k}=${params[k]}`).join('&')}`;

// Resolves to the aggregator's response body, as axios' `data`.
const cachedAggregatorGet = (path, params = {}, { timeout = 10000, ttlMs = DEFAULT_TTL_MS } = {}) => {
  const key = keyOf(path, params);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.promise;

  const promise = axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout,
  }).then((res) => res.data).catch((err) => {
    cache.delete(key);
    throw err;
  });

  if (cache.size >= MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  }
  cache.set(key, { promise, expires: Date.now() + ttlMs });
  return promise;
};

module.exports = { cachedAggregatorGet };
