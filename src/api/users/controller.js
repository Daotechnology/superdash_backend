'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const userModel = require('../../models/user');
const { User, ACTIVE_WINDOW_MS } = require('../../models/user');
const { Role } = require('../../models/role');
const { Station } = require('../../models/station');
const { AuditLog } = require('../../models/auditLog');
const {
  AppError, NotFoundError, ConflictError, BadRequestError,
} = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { recordAudit } = require('../../services/audit');
const { sendUserCreatedEmail } = require('../../services/email');
const { revokeAllForUser } = require('../../models/refreshToken');
const logger = require('../../utils/logger');

const SALT_ROUNDS = 12;

// A user is "online" if they've made an authenticated request within
// ACTIVE_WINDOW_MS (see models/user.js) — a request-recency proxy, not a
// live session/socket count. Kept separate from `status` (the account
// lifecycle: active/suspended/pending), which is an admin-controlled fact,
// not a derived one.
const shapeUser = (user) => {
  const role = user.role_id;
  const isOnline = !!user.last_active_at && Date.now() - new Date(user.last_active_at).getTime() < ACTIVE_WINDOW_MS;

  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: role ? { id: role._id, name: role.name } : null,
    regions: user.regions ?? [],
    region_label: user.regions?.length ? user.regions.join(', ') : 'All regions',
    station_ids: user.station_ids ?? [],
    status: user.status,
    presence: user.status === 'active' ? (isOnline ? 'online' : 'offline') : null,
    last_login_at: user.last_login_at,
    created_at: user.createdAt,
  };
};

// GET /users/summary
const getUsersSummary = async (req, res) => {
  const now = new Date();
  const activeSince = new Date(now.getTime() - ACTIVE_WINDOW_MS);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);
  const sixtyDaysAgo = new Date(now.getTime() - 60 * 86400000);

  const [totalUsers, activeNow, rolesCount, auditEvents30d, auditEventsPrev30d] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ status: 'active', last_active_at: { $gte: activeSince } }),
    Role.countDocuments(),
    AuditLog.countDocuments({ createdAt: { $gte: thirtyDaysAgo } }),
    AuditLog.countDocuments({ createdAt: { $gte: sixtyDaysAgo, $lt: thirtyDaysAgo } }),
  ]);

  return success(res, {
    total_users: totalUsers,
    active_now: activeNow,
    roles: rolesCount,
    audit_events_30d: auditEvents30d,
    // null (not 0) when there's nothing in the prior window to compare
    // against — a "+100%" reading off a zero baseline would be fabricated,
    // not computed.
    audit_events_30d_delta_pct: auditEventsPrev30d > 0
      ? Math.round(((auditEvents30d - auditEventsPrev30d) / auditEventsPrev30d) * 100)
      : null,
  });
};

// GET /users
const listUsers = async (req, res) => {
  const users = await userModel.findAll();
  return success(res, users.map(shapeUser));
};

// GET /users/:id
const getUser = async (req, res) => {
  const user = await userModel.findById(req.params.id);
  if (!user) throw new NotFoundError('User not found');
  return success(res, shapeUser(user));
};

// POST /users — sets the initial password directly and activates the
// account immediately (no separate invite/signup step). See models/user.js's
// createActive vs the legacy createPending used by api/admin/controller.js.
const createUser = async (req, res) => {
  const {
    name, email, password, role_id: roleId, regions,
  } = req.body;

  const existing = await userModel.findByEmail(email);
  if (existing) throw new ConflictError('Email is already registered');

  const role = await Role.findById(roleId);
  if (!role) throw new NotFoundError('Role not found');

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const user = await userModel.createActive({
    email, name, roleId, regions, passwordHash,
  });

  recordAudit({
    actor: req.user,
    action: 'user.created',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
    metadata: { role: role.name },
  });

  // Awaited so the admin learns now whether the welcome email went, rather
  // than finding out when the new user says it never arrived. sendMail never
  // throws and times out at 15s, so this cannot fail or hang the creation.
  const emailSent = await sendUserCreatedEmail({
    email: user.email, name: user.name, roleName: role.name, password,
  });
  logger[emailSent ? 'info' : 'warn'](
    { user_id: String(user._id), email_sent: emailSent },
    emailSent ? 'welcome email sent' : 'welcome email NOT sent',
  );

  return created(
    res,
    { ...shapeUser({ ...user.toObject(), role_id: role }), welcome_email_sent: emailSent },
    emailSent ? 'User created' : 'User created, but the welcome email could not be sent',
  );
};

// PATCH /users/:id — name, role, regions, and/or status (active <-> suspended).
const updateUser = async (req, res) => {
  const user = await User.findById(req.params.id).populate('role_id');
  if (!user) throw new NotFoundError('User not found');

  const { role_id: roleId, status, ...rest } = req.body;
  const changes = { ...rest };
  const previousRoleName = user.role_id?.name;
  let newRole = null;

  if (roleId) {
    newRole = await Role.findById(roleId);
    if (!newRole) throw new NotFoundError('Role not found');
    changes.role_id = roleId;
  }

  if (status && status !== user.status) {
    if (user.status === 'pending') {
      throw new BadRequestError('User has not completed signup yet');
    }
    changes.status = status;
  }

  Object.assign(user, changes);
  await user.save();
  await user.populate('role_id');

  // Suspension has to end the user's sessions, not just stop future logins.
  // Their access token is a stateless JWT that stays valid until it expires,
  // so revoking the refresh tokens is what actually puts a ceiling on how long
  // a suspended account keeps working — without this, "suspended" means
  // "suspended in up to JWT_EXPIRES_IN".
  if (changes.status === 'suspended') {
    const ended = await revokeAllForUser(user._id, 'user_suspended');
    logger.info(
      { user_id: String(user._id), sessions_ended: ended.modifiedCount ?? 0 },
      'revoked refresh tokens for suspended user',
    );
  }

  const action = changes.status === 'suspended' ? 'user.suspended'
    : changes.status === 'active' ? 'user.reactivated'
    : 'user.updated';
  recordAudit({
    actor: req.user,
    action,
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
    metadata: newRole && newRole.name !== previousRoleName
      ? { from_role: previousRoleName, to_role: newRole.name }
      : {},
  });

  return success(res, shapeUser(user), 'User updated');
};

// DELETE /users/:id
const deleteUser = async (req, res) => {
  if (String(req.params.id) === String(req.user.id)) {
    throw new BadRequestError('You cannot delete your own account');
  }
  const user = await User.findByIdAndDelete(req.params.id);
  if (!user) throw new NotFoundError('User not found');

  // The refresh path would reject these anyway once it fails to load the user,
  // but revoking here means a deleted account's tokens are dead the moment it
  // is deleted rather than the next time someone tries to use one.
  await revokeAllForUser(user._id, 'admin');

  recordAudit({
    actor: req.user,
    action: 'user.deleted',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });
  return noContent(res);
};

// Assignment only restricts users without the '*' wildcard (see
// middlewares/stationScope.js) — `unrestricted` tells the UI that this
// user's role sees every station whatever is assigned.
const shapeUserStations = (user, stations) => ({
  user_id: user._id,
  unrestricted: (user.role_id?.permissions ?? []).includes('*'),
  stations: stations.map((s) => ({
    id: s._id, name: s.name, station_id: s.station_id, type: s.type, status: s.status,
  })),
});

// GET /users/:id/stations
const getUserStations = async (req, res) => {
  const user = await User.findById(req.params.id).select('station_ids role_id').populate('role_id').lean();
  if (!user) throw new NotFoundError('User not found');

  const stations = await Station.find({ _id: { $in: user.station_ids ?? [] } }).sort({ name: 1 }).lean();
  return success(res, shapeUserStations(user, stations));
};

// PUT /users/:id/stations  { station_ids: [...] }
const setUserStations = async (req, res) => {
  const user = await User.findById(req.params.id).populate('role_id');
  if (!user) throw new NotFoundError('User not found');

  const { station_ids: stationIds } = req.body;
  const stations = await Station.find({ _id: { $in: stationIds } }).sort({ name: 1 }).lean();
  if (stations.length !== stationIds.length) {
    const found = new Set(stations.map((s) => String(s._id)));
    throw new NotFoundError(`Station not found: ${stationIds.filter((id) => !found.has(id)).join(', ')}`);
  }

  user.station_ids = stationIds;
  await user.save();

  recordAudit({
    actor: req.user,
    action: 'user.stations_updated',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
    metadata: { stations: stations.map((s) => s.station_id) },
  });

  return success(res, shapeUserStations(user, stations), 'Stations updated');
};

// A temporary password for a resent welcome email: 14 characters from an
// alphabet without look-alikes (no 0/O, 1/l/I), so it can be typed from the
// email without guessing.
const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const tempPassword = () => Array.from(
  { length: 14 },
  () => TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)],
).join('');

// POST /users/:id/resend-welcome
//
// Passwords are stored hashed, so the original can't be sent again. This
// generates a new temporary password, emails it, and only then switches the
// account to it — if the email doesn't go out, nothing changes and the old
// password still works. On success every session the account had is ended,
// since the password they were signed in with no longer exists.
const resendWelcome = async (req, res) => {
  const user = await User.findById(req.params.id).populate('role_id');
  if (!user) throw new NotFoundError('User not found');
  if (user.status !== 'active') {
    throw new BadRequestError(`Can't resend to a ${user.status} account`);
  }

  const password = tempPassword();
  const emailSent = await sendUserCreatedEmail({
    email: user.email, name: user.name, roleName: user.role_id?.name ?? 'No role', password,
  });
  logger[emailSent ? 'info' : 'warn'](
    { user_id: String(user._id), email_sent: emailSent },
    emailSent ? 'welcome email resent' : 'welcome email resend NOT sent',
  );
  if (!emailSent) {
    throw new AppError('The welcome email could not be sent, so the password was left unchanged', 502);
  }

  user.passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  await user.save();
  await revokeAllForUser(user._id, 'welcome_resent');

  recordAudit({
    actor: req.user,
    action: 'user.welcome_resent',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });

  return success(res, { ...shapeUser(user), welcome_email_sent: true }, 'Welcome email sent with a new temporary password');
};

module.exports = {
  resendWelcome,
  getUsersSummary, listUsers, getUser, createUser, updateUser, deleteUser,
  getUserStations, setUserStations,
};
