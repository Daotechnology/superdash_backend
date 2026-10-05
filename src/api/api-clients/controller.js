'use strict';

const { ApiClient, SCOPES, generateKey } = require('../../models/apiClient');
const { success, created, paginated } = require('../../utils/response');
const { NotFoundError, ConflictError } = require('../../utils/errors');

// ─────────────────────────────────────────────────────────────────────────────
// Partner API key administration.
//
// Internal, staff-only. This is the only place a raw key ever exists, and it
// exists for exactly one response — see issueClient.
// ─────────────────────────────────────────────────────────────────────────────

const listScopes = async (req, res) => success(
  res,
  Object.entries(SCOPES).map(([scope, description]) => ({ scope, description })),
  'Available scopes',
);

const listClients = async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.organization) filter.organization = new RegExp(String(req.query.organization), 'i');

  const [rows, total] = await Promise.all([
    ApiClient.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    ApiClient.countDocuments(filter),
  ]);

  return paginated(res, rows, { page, limit, total });
};

/**
 * POST /api-clients — issue a key.
 *
 * The raw key is in this response and nowhere else. It is not stored, not
 * logged and cannot be recovered: if the partner loses it, we rotate. That is
 * deliberate — a system that can show you a key again is a system that can be
 * made to show it to someone else.
 */
const issueClient = async (req, res) => {
  const {
    name, organization, contact_email: contactEmail,
    scopes, environment, rate_limit_per_minute: rateLimit, notes,
  } = req.body;

  const { raw, hash, last_four: lastFour } = generateKey(environment);

  const client = await ApiClient.create({
    name,
    organization,
    contact_email: contactEmail,
    environment,
    key_hash: hash,
    key_last_four: lastFour,
    ...(scopes ? { scopes } : {}),
    ...(rateLimit ? { rate_limit_per_minute: rateLimit } : {}),
    ...(notes ? { notes } : {}),
  });

  return created(res, {
    client,
    api_key: raw,
    warning: 'This key is shown once and cannot be retrieved again. Send it to the partner over a secure channel and do not store it here.',
  }, 'API client created');
};

const getClient = async (req, res) => {
  const client = await ApiClient.findById(req.params.id);
  if (!client) throw new NotFoundError('API client not found');
  return success(res, client, 'API client');
};

/**
 * PATCH /api-clients/:id — change scopes, rate limit or suspend.
 *
 * Cannot revive a revoked client. Revocation is final by design: if a key was
 * burned, the answer is a new key, not an undo that quietly re-enables a
 * credential someone may still be holding.
 */
const updateClient = async (req, res) => {
  const client = await ApiClient.findById(req.params.id);
  if (!client) throw new NotFoundError('API client not found');
  if (client.status === 'revoked') {
    throw new ConflictError('This client is revoked. Issue a new key instead of re-enabling it.');
  }

  const {
    scopes, status, rate_limit_per_minute: rateLimit, contact_email: contactEmail, name, notes,
  } = req.body;

  if (scopes) client.scopes = scopes;
  if (status) client.status = status;
  if (rateLimit) client.rate_limit_per_minute = rateLimit;
  if (contactEmail) client.contact_email = contactEmail;
  if (name) client.name = name;
  if (notes !== undefined) client.notes = notes;

  await client.save();
  return success(res, client, 'API client updated');
};

/**
 * POST /api-clients/:id/rotate — issue a new key for an existing client.
 *
 * The old key stops working immediately. There is no overlap window: this is
 * the button you press when a key has leaked, and a grace period during which
 * the leaked credential still works defeats the purpose. For a planned,
 * zero-downtime rotation, issue a second client, cut over, then revoke the
 * first.
 */
const rotateClientKey = async (req, res) => {
  const client = await ApiClient.findById(req.params.id);
  if (!client) throw new NotFoundError('API client not found');
  if (client.status === 'revoked') throw new ConflictError('Cannot rotate a revoked client.');

  const { raw, hash, last_four: lastFour } = generateKey(client.environment);
  client.key_hash = hash;
  client.key_last_four = lastFour;
  await client.save();

  return success(res, {
    client,
    api_key: raw,
    warning: 'The previous key stopped working the moment this was issued. This new key is shown once.',
  }, 'API key rotated');
};

/**
 * DELETE /api-clients/:id — revoke.
 *
 * Marks revoked rather than deleting the row: the record of who held access,
 * when, and why it was withdrawn is the part worth keeping. The key itself is
 * already unusable the moment status stops being "active".
 */
const revokeClient = async (req, res) => {
  const client = await ApiClient.findById(req.params.id);
  if (!client) throw new NotFoundError('API client not found');

  client.status = 'revoked';
  client.revoked_at = new Date();
  client.revoked_reason = req.body?.reason ?? null;
  await client.save();

  return success(res, client, 'API client revoked');
};

module.exports = {
  listScopes, listClients, issueClient, getClient, updateClient, rotateClientKey, revokeClient,
};
