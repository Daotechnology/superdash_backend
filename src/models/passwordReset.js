'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

// One-time codes for POST /auth/forgot-password → /auth/reset-password.
//
// A six-digit code rather than a link: the API has no idea where the frontend
// is hosted, and a code works the same from any client — the user types it
// into the reset screen with their new password.
//
// Only the hash is stored, so a database read does not hand out working
// codes. Six digits is guessable at scale, which is what MAX_ATTEMPTS and the
// short lifetime are for: five wrong tries burns the code.
const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// A new code is not sent while the last one is this fresh — stops the endpoint
// being used to flood someone's inbox.
const RESEND_AFTER_MS = 60 * 1000;

const hashCode = (userId, code) => crypto
  .createHash('sha256')
  .update(`${userId}:${code}`)
  .digest('hex');

const generateCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

const passwordResetSchema = new mongoose.Schema(
  {
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    code_hash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    used_at: { type: Date, default: null },
    // Mongo's TTL monitor removes the row once it expires.
    expires_at: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true },
);

const PasswordReset = mongoose.model('PasswordReset', passwordResetSchema);

// Issues a fresh code for a user, replacing any outstanding one. Returns the
// plain code (to email) or null if one was sent too recently.
const issueCode = async (userId) => {
  const latest = await PasswordReset.findOne({ user_id: userId, used_at: null })
    .sort({ createdAt: -1 }).lean();
  if (latest && Date.now() - latest.createdAt.getTime() < RESEND_AFTER_MS) return null;

  await PasswordReset.deleteMany({ user_id: userId });
  const code = generateCode();
  await PasswordReset.create({
    user_id: userId,
    code_hash: hashCode(userId, code),
    expires_at: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
};

// Checks a code and spends it on success. Every miss counts against the
// code, whichever code was guessed.
const consumeCode = async (userId, code) => {
  const row = await PasswordReset.findOne({
    user_id: userId, used_at: null, expires_at: { $gt: new Date() },
  }).sort({ createdAt: -1 });
  if (!row || row.attempts >= MAX_ATTEMPTS) return false;

  const a = Buffer.from(row.code_hash, 'hex');
  const b = Buffer.from(hashCode(userId, String(code)), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    row.attempts += 1;
    await row.save();
    return false;
  }

  row.used_at = new Date();
  await row.save();
  return true;
};

module.exports = {
  PasswordReset, issueCode, consumeCode, CODE_TTL_MS, MAX_ATTEMPTS,
};
