'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

// Scopes a partner key can hold. Deliberately coarse and read-only: this API
// publishes where our chargers are and whether they are free. Anything that
// starts, stops or bills a session is a different trust level and belongs
// behind its own grant, not behind a wider version of these.
const SCOPES = {
  'stations:read': 'List stations and their locations, hours and status.',
  'chargers:read': 'List charge points, their connectors and live availability.',
  'swap:read': 'List battery-swap cabinets and their live battery availability.',
};

const SCOPE_NAMES = Object.keys(SCOPES);

// The prefix is carried in the key itself so a leaked string is identifiable
// on sight — in a log, a paste, a public repo — without anyone having to
// look it up. qk = Qoray key; live/test says which environment it reaches.
const KEY_PREFIXES = { live: 'qk_live_', test: 'qk_test_' };

// Keys are stored only as a SHA-256 digest. We cannot show a partner their
// key again after issue, and that is the intended property: a store that can
// reveal its credentials is a store that can leak them. SHA-256 rather than
// bcrypt because this runs on every request and the input is 32 bytes of
// CSPRNG output, not a human-chosen password — there is no dictionary to slow
// an attacker down with, only the key's own entropy, and that is already far
// past brute force.
const hashKey = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

// Generates a key and returns both halves. The raw value is returned exactly
// once, to the caller that created it, and is never persisted.
const generateKey = (environment = 'live') => {
  const raw = `${KEY_PREFIXES[environment] ?? KEY_PREFIXES.live}${crypto.randomBytes(24).toString('base64url')}`;
  return { raw, hash: hashKey(raw), last_four: raw.slice(-4) };
};

const apiClientSchema = new mongoose.Schema(
  {
    // Who this key belongs to. Shown in logs and on the key list, so it is
    // worth being specific: "Acme Maps (production)" beats "Acme".
    name: { type: String, required: true, trim: true },
    organization: { type: String, required: true, trim: true },
    contact_email: { type: String, required: true, trim: true, lowercase: true },

    environment: { type: String, enum: ['live', 'test'], default: 'live' },

    // The digest is the only copy of the credential. Indexed because it is
    // looked up on every single request to this API.
    key_hash: { type: String, required: true, unique: true, index: true },
    // For display only — "qk_live_…x7Qa" lets a partner tell two of their own
    // keys apart without us being able to reconstruct either.
    key_last_four: { type: String, required: true },

    scopes: {
      type: [String],
      enum: SCOPE_NAMES,
      default: ['stations:read', 'chargers:read'],
      validate: {
        validator: (v) => v.length > 0,
        message: 'A client must hold at least one scope',
      },
    },

    status: { type: String, enum: ['active', 'suspended', 'revoked'], default: 'active' },

    // Requests allowed per minute for this client. Per-key rather than global
    // so one partner polling aggressively cannot degrade everyone else, and so
    // a high-volume integration can be raised without raising the default.
    rate_limit_per_minute: { type: Number, default: 120, min: 1, max: 6000 },

    // Usage, for support conversations and for spotting a key that has stopped
    // being used (or started being used from somewhere unexpected).
    last_used_at: { type: Date, default: null },
    last_used_ip: { type: String, default: null },
    request_count: { type: Number, default: 0 },

    revoked_at: { type: Date, default: null },
    revoked_reason: { type: String, default: null },
    notes: { type: String, default: null },
  },
  { timestamps: true },
);

// Never let a key hash or anything derived from it reach a response body.
apiClientSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.key_hash;
    return ret;
  },
});

apiClientSchema.index({ status: 1 });
apiClientSchema.index({ organization: 1 });

const ApiClient = mongoose.model('ApiClient', apiClientSchema);

module.exports = {
  ApiClient, SCOPES, SCOPE_NAMES, hashKey, generateKey,
};
