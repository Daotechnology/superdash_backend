'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

// ─────────────────────────────────────────────────────────────────────────────
// Refresh tokens.
//
// The access token is a stateless JWT: fast to verify, and impossible to
// revoke before it expires. That tradeoff is only acceptable if the access
// token is short-lived, which in turn is only usable if the client can get a
// new one without making the user log in again. This collection is the
// revocable half of that pair.
//
// Three properties make it worth storing rather than issuing a second JWT:
//
//   Revocable  — logout, suspension and password changes can end a session
//                immediately, which no self-contained token allows.
//   Rotating   — every use issues a new token and retires the old one, so a
//                stolen token has a useful life measured in minutes, not days.
//   Detecting  — a retired token presented again means two parties hold the
//                same credential. See reuse detection below.
// ─────────────────────────────────────────────────────────────────────────────

// Prefixed so a leaked value is identifiable on sight — in a log, a paste, a
// bug report — without anyone having to look it up first.
const TOKEN_PREFIX = 'rt_';

// Stored only as a SHA-256 digest, never in the clear. A database dump
// therefore yields nothing presentable back to us. SHA-256 rather than bcrypt
// because the input is 32 bytes of CSPRNG output, not a human-chosen password:
// there is no dictionary for a slow hash to defend against, only the token's
// own entropy, which is already far beyond brute force.
const hashToken = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

const generateToken = () => {
  const raw = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  return { raw, hash: hashToken(raw) };
};

const refreshTokenSchema = new mongoose.Schema(
  {
    token_hash: { type: String, required: true, unique: true, index: true },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },

    // Every token descended from one login shares a family id. Rotation
    // replaces the token but keeps the family, so "end this session" and
    // "something is wrong, end this whole chain" are both expressible.
    family: { type: String, required: true, index: true },

    // active  — usable.
    // rotated — spent normally; its successor is live. Kept, not deleted,
    //           precisely so that presenting it again is detectable.
    // revoked — deliberately killed (logout, suspension, reuse detection).
    status: { type: String, enum: ['active', 'rotated', 'revoked'], default: 'active', index: true },

    // What this token was exchanged for, so a reuse can be traced forward to
    // the sessions that have to die with it.
    replaced_by: { type: String, default: null },

    revoked_reason: {
      type: String,
      enum: ['logout', 'logout_all', 'reuse_detected', 'user_suspended', 'password_changed', 'admin'],
      default: null,
    },
    revoked_at: { type: Date, default: null },

    // Absolute, and NOT extended by rotation — see issue(). A session has a
    // fixed end date set at login, so an attacker who keeps rotating a stolen
    // token cannot hold it open indefinitely.
    expires_at: { type: Date, required: true },

    // Context for the session list and for support conversations. A login from
    // an unfamiliar place is the thing a user can actually recognise.
    user_agent: { type: String, default: null },
    ip: { type: String, default: null },
    last_used_at: { type: Date, default: null },
  },
  { timestamps: true },
);

// Expired rows are swept by Mongo rather than by us. The TTL is on expires_at
// itself, so a token disappears when its session could no longer be refreshed
// anyway; keeping dead rows forever would grow this collection without ever
// answering a question.
//
// A rotated token stays readable until this fires, which is what gives reuse
// detection its window. That window is the full session lifetime, so a token
// stolen on day one and replayed on day twenty is still caught.
refreshTokenSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'ttl_expired_tokens' });

const RefreshToken = mongoose.model('RefreshToken', refreshTokenSchema);

/**
 * Issues a token, either starting a session or continuing one.
 *
 * `family` and `expiresAt` are carried over on rotation: a rotated session
 * inherits the original login's deadline rather than getting a fresh one. The
 * alternative — extending on every refresh — means a session that is used
 * daily never ends, which is exactly the session an attacker wants.
 */
const issue = async ({
  userId, family, expiresAt, userAgent, ip,
}) => {
  const { raw, hash } = generateToken();
  const doc = await RefreshToken.create({
    token_hash: hash,
    user_id: userId,
    family: family ?? crypto.randomUUID(),
    expires_at: expiresAt,
    user_agent: userAgent ?? null,
    ip: ip ?? null,
  });
  return { raw, doc };
};

const findByRaw = (raw) => RefreshToken.findOne({ token_hash: hashToken(raw) });

/**
 * Revokes every token in a family.
 *
 * Used for ordinary logout and for reuse detection alike. The difference is
 * only the reason recorded, which matters when someone later asks why a user
 * was signed out.
 */
const revokeFamily = (family, reason) => RefreshToken.updateMany(
  { family, status: { $ne: 'revoked' } },
  { $set: { status: 'revoked', revoked_reason: reason, revoked_at: new Date() } },
);

/**
 * Revokes every session a user has.
 *
 * Called when an account is suspended or a password changes. Both are moments
 * where the honest assumption is that whoever held a token should no longer
 * hold one — an admin suspending an account expects it to stop working now,
 * not within seven days.
 */
const revokeAllForUser = (userId, reason) => RefreshToken.updateMany(
  { user_id: userId, status: { $ne: 'revoked' } },
  { $set: { status: 'revoked', revoked_reason: reason, revoked_at: new Date() } },
);

/**
 * Live sessions for a user, newest first.
 *
 * Only `active` rows: a rotated token is an artefact of the chain, not a
 * session someone is sitting in, and listing them would show one "session" per
 * refresh the client has ever made.
 */
const listSessions = (userId) => RefreshToken.find({
  user_id: userId,
  status: 'active',
  expires_at: { $gt: new Date() },
}).sort({ createdAt: -1 }).lean();

module.exports = {
  RefreshToken,
  TOKEN_PREFIX,
  hashToken,
  generateToken,
  issue,
  findByRaw,
  revokeFamily,
  revokeAllForUser,
  listSessions,
};
