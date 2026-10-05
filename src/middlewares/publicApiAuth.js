'use strict';

const crypto = require('crypto');
const { ApiClient, hashKey } = require('../models/apiClient');
const { UnauthorizedError, ForbiddenError } = require('../utils/errors');
const logger = require('../utils/logger');

// Accepted credential forms. Authorization: Bearer is the one documented to
// partners; X-Api-Key is accepted because a great many HTTP clients, API
// gateways and no-code tools make a custom header far easier than an auth
// scheme, and refusing it buys security we do not actually gain — the secret
// is identical either way.
const extractKey = (req) => {
  const auth = req.get('authorization');
  if (auth) {
    const [scheme, value] = auth.split(/\s+/);
    if (scheme && /^bearer$/i.test(scheme) && value) return value.trim();
    // A bare Authorization value with no scheme is a common mistake; treating
    // it as the key turns a confusing 401 into a working request.
    if (!value && scheme) return scheme.trim();
  }
  return req.get('x-api-key')?.trim() || null;
};

// Fixed-window counters, keyed by client id. In-process on purpose: SuperDash
// runs as a single instance today, and a Redis dependency introduced solely
// for rate limiting would be a new way for this API to fail rather than a
// safeguard. If this is ever run multi-instance the limit becomes per-instance
// — which is a correctness issue to fix then, not a reason to add the
// dependency now. Entries are evicted as they expire, so this cannot grow
// beyond the number of clients active in any one minute.
const WINDOW_MS = 60 * 1000;
const counters = new Map();

const consumeQuota = (clientId, limit) => {
  const now = Date.now();
  const entry = counters.get(clientId);

  if (!entry || entry.resetAt <= now) {
    const resetAt = now + WINDOW_MS;
    counters.set(clientId, { count: 1, resetAt });
    return { allowed: true, remaining: limit - 1, resetAt };
  }

  entry.count += 1;
  const remaining = limit - entry.count;
  return { allowed: remaining >= 0, remaining: Math.max(remaining, 0), resetAt: entry.resetAt };
};

// Opportunistic eviction. Runs on the request path rather than on a timer so
// there is no interval holding the process open, and only touches the map when
// it has actually grown.
const sweep = () => {
  if (counters.size < 512) return;
  const now = Date.now();
  // eslint-disable-next-line no-restricted-syntax -- iterating a Map in place;
  // building an array of entries first would allocate more than it saves.
  for (const [id, entry] of counters) {
    if (entry.resetAt <= now) counters.delete(id);
  }
};

// Usage is recorded fire-and-forget. A partner's request must not fail, or
// wait, because a bookkeeping write was slow.
const recordUsage = (client, req) => {
  ApiClient.updateOne(
    { _id: client._id },
    {
      $set: { last_used_at: new Date(), last_used_ip: req.ip },
      $inc: { request_count: 1 },
    },
  ).catch((err) => logger.warn({ err, client_id: String(client._id) }, 'api client usage write failed'));
};

/**
 * Authenticates a partner API key.
 *
 * Lookup is by SHA-256 digest, so a stolen database gives an attacker nothing
 * they can present back to us. The digest is computed before the query, which
 * also means an invalid key costs one indexed lookup and nothing more.
 */
const authenticateApiClient = async (req, res, next) => {
  const raw = extractKey(req);
  if (!raw) {
    throw new UnauthorizedError(
      'Missing API key. Send it as "Authorization: Bearer <key>" or "X-Api-Key: <key>".',
    );
  }

  const client = await ApiClient.findOne({ key_hash: hashKey(raw) });

  // One message for "no such key" and "revoked key" alike. Telling a caller
  // which of the two it is confirms that a key exists, which is information
  // worth having only to someone who should not have it.
  if (!client || client.status !== 'active') {
    throw new UnauthorizedError('Invalid or inactive API key.');
  }

  const limit = client.rate_limit_per_minute;
  const quota = consumeQuota(String(client._id), limit);
  sweep();

  // Sent on every response, not only on rejection — a partner should be able
  // to pace themselves from a successful call rather than discovering the
  // ceiling by hitting it.
  res.set('X-RateLimit-Limit', String(limit));
  res.set('X-RateLimit-Remaining', String(quota.remaining));
  res.set('X-RateLimit-Reset', String(Math.ceil(quota.resetAt / 1000)));

  if (!quota.allowed) {
    const retryAfter = Math.max(Math.ceil((quota.resetAt - Date.now()) / 1000), 1);
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({
      success: false,
      message: `Rate limit exceeded. You may make ${limit} requests per minute. Retry in ${retryAfter}s.`,
      data: null,
      error: { code: 'RATE_LIMIT_EXCEEDED', retry_after_seconds: retryAfter },
    });
  }

  req.apiClient = client;
  recordUsage(client, req);
  return next();
};

/**
 * Requires a scope on the authenticated client.
 *
 * 403 and not 404: the caller is known, the resource exists, and they are not
 * entitled to it. Saying so plainly — and naming the scope they would need —
 * is what lets them fix it without opening a support ticket.
 */
const requireScope = (scope) => (req, res, next) => {
  if (!req.apiClient?.scopes?.includes(scope)) {
    throw new ForbiddenError(
      `This API key does not hold the "${scope}" scope. Contact Qoray to have it added.`,
    );
  }
  return next();
};

/**
 * Attaches a correlation id to every response.
 *
 * Partners are asked to quote it when reporting a problem; it is the only
 * thing that reliably ties their failed call to our logs.
 */
const attachRequestId = (req, res, next) => {
  const id = req.get('x-request-id') || crypto.randomUUID();
  req.requestId = id;
  res.set('X-Request-Id', id);
  return next();
};

module.exports = {
  authenticateApiClient, requireScope, attachRequestId, extractKey,
};
