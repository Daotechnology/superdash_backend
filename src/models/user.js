'use strict';

const mongoose = require('mongoose');

// A user counts as "active now" if they've made an authenticated request
// within this window — see middlewares/auth.js (which stamps last_active_at)
// and api/users/controller.js (which reads it back for the summary tile).
// There's no session/socket layer to know "currently logged in" any other
// way, so this is a request-recency proxy, not a live connection count.
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    name: { type: String, trim: true },
    role_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Role', required: true },
    // States/regions this user is scoped to operationally. Empty = every
    // region (shown as "All regions") — not stored as a literal string so
    // filtering "users covering Lagos" stays a real query, not string
    // matching against a display label.
    regions: { type: [String], default: [] },
    // Stations this user may see and manage. Only enforced for users without
    // the '*' wildcard (see middlewares/stationScope.js): a wildcard Admin
    // sees every station whatever is stored here, and anyone else sees only
    // these — an empty list means no stations at all, not all of them.
    station_ids: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Station' }], default: [], index: true },
    status: { type: String, enum: ['pending', 'active', 'suspended'], default: 'pending' },
    last_login_at: { type: Date, default: null },
    last_active_at: { type: Date, default: null },
  },
  { timestamps: true },
);

const User = mongoose.model('User', userSchema);

const findByEmail = (email) => User.findOne({ email: email.toLowerCase() }).populate('role_id');

const findById = (id) => User.findById(id).select('-passwordHash').populate('role_id');

const findAll = () => User.find().select('-passwordHash').populate('role_id').sort({ createdAt: -1 });

// Legacy invite flow (see api/admin/controller.js): pre-registers an email
// with no password; the user sets their own password later via /auth/signup.
const createPending = ({ email, name, roleId }) =>
  User.create({ email, name, role_id: roleId, status: 'pending' });

// Interactive "Add User" flow (see api/users/controller.js): a Super
// Admin/Admin sets the initial password directly, the account is active
// immediately — no separate invite/signup step.
const createActive = ({ email, name, roleId, regions, passwordHash }) =>
  User.create({
    email, name, role_id: roleId, regions: regions ?? [], passwordHash, status: 'active',
  });

const activate = (id, passwordHash, name) =>
  User.findByIdAndUpdate(
    id,
    { passwordHash, status: 'active', ...(name && { name }) },
    { new: true },
  ).select('-passwordHash').populate('role_id');

const recordLogin = (id) =>
  User.updateOne({ _id: id }, { last_login_at: new Date(), last_active_at: new Date() });

// Fire-and-forget presence stamp — see middlewares/auth.js. Throttled to
// avoid a write on literally every authenticated request: only touches the
// field if it's stale (or unset), since presence only needs minute-ish
// granularity, not per-request precision.
const touchActive = (id) =>
  User.updateOne(
    { _id: id, $or: [{ last_active_at: null }, { last_active_at: { $lt: new Date(Date.now() - 60_000) } }] },
    { last_active_at: new Date() },
  );

module.exports = {
  User,
  ACTIVE_WINDOW_MS,
  findByEmail,
  findById,
  findAll,
  createPending,
  createActive,
  activate,
  recordLogin,
  touchActive,
};
