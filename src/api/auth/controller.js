'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../../config');
const userModel = require('../../models/user');
const refreshTokens = require('../../models/refreshToken');
const { BadRequestError, UnauthorizedError, NotFoundError } = require('../../utils/errors');
const { success, created } = require('../../utils/response');
const { recordAudit } = require('../../services/audit');
const { PERMISSIONS, normalize, withImplied } = require('../../models/permissions');
const logger = require('../../utils/logger');
const { User } = require('../../models/user');
const passwordResets = require('../../models/passwordReset');
const { sendPasswordResetCodeEmail } = require('../../services/email');

const SALT_ROUNDS = 12;

const effectiveKeys = (perms = []) => (perms.includes('*')
  ? [...PERMISSIONS]
  : PERMISSIONS.filter((k) => withImplied(normalize(perms)).has(k)));

const sanitize = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  role: user.role_id ? { id: user.role_id._id, name: user.role_id.name } : null,
  // What this user may do, so the frontend can hide what they can't —
  // per-action keys from GET /roles/permissions. A wildcard role gets every
  // key plus is_super_admin, so the UI never has to special-case '*'.
  permissions: effectiveKeys(user.role_id?.permissions),
  is_super_admin: (user.role_id?.permissions ?? []).includes('*'),
  regions: user.regions ?? [],
  status: user.status,
  createdAt: user.createdAt,
});

// Permissions ride in the JWT itself — see middlewares/auth.js's
// requirePermission — so a role's permission list only takes effect for a
// user on their next login.
//
// With refresh tokens that is no longer a full login: POST /auth/refresh
// re-reads the user and their role, so a permission change now lands on the
// next refresh instead of the next sign-in. Shortening JWT_EXPIRES_IN
// therefore tightens permission propagation as well as token theft.
const signAccessToken = (user) => jwt.sign(
  {
    id: user._id,
    email: user.email,
    name: user.name,
    role_id: user.role_id._id,
    role_name: user.role_id.name,
    permissions: user.role_id.permissions,
  },
  config.jwt.secret,
  { expiresIn: config.jwt.expiresIn },
);

// Seconds until the access token expires, so a client can schedule a refresh
// instead of waiting to be surprised by a 401. Derived from the signed token
// rather than parsed out of the config string — the token is the authority on
// its own lifetime, and "7d" is not something to re-implement a parser for.
const accessTokenTTL = (token) => {
  const { exp } = jwt.decode(token) ?? {};
  return exp ? Math.max(exp - Math.floor(Date.now() / 1000), 0) : null;
};

const sessionContext = (req) => ({
  userAgent: req.get('user-agent')?.slice(0, 400) ?? null,
  ip: req.ip ?? null,
});

const refreshDeadline = () => new Date(
  Date.now() + config.jwt.refreshExpiresInDays * 24 * 60 * 60 * 1000,
);

/**
 * Builds the payload returned by signup, login and refresh alike.
 *
 * One shape for all three so a client writes one handler: whatever got them a
 * token, the response looks the same.
 */
const authPayload = async (user, req, { family, expiresAt } = {}) => {
  const accessToken = signAccessToken(user);
  const { raw } = await refreshTokens.issue({
    userId: user._id,
    family,
    expiresAt: expiresAt ?? refreshDeadline(),
    ...sessionContext(req),
  });

  return {
    // `token` duplicates `access_token`. The dashboard already reads `token`,
    // and renaming it would log every signed-in user out on deploy for no gain
    // — the new name is there so new clients can be written to the clearer one
    // and the old one retired later.
    token: accessToken,
    access_token: accessToken,
    refresh_token: raw,
    token_type: 'Bearer',
    expires_in: accessTokenTTL(accessToken),
    user: sanitize(user),
  };
};

const signup = async (req, res) => {
  const { email, password, name } = req.body;

  const user = await userModel.findByEmail(email);
  if (!user) {
    throw new NotFoundError('Email not pre-registered. Contact your administrator.');
  }
  if (user.status !== 'pending') {
    throw new BadRequestError('Account is already active. Please log in.');
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const activated = await userModel.activate(user._id, passwordHash, name);

  return created(res, await authPayload(activated, req), 'Account activated successfully');
};

const login = async (req, res) => {
  const { email, password } = req.body;

  // must select passwordHash explicitly since model excludes it by default
  const user = await userModel.findByEmail(email);
  if (!user || user.status !== 'active') {
    throw new UnauthorizedError('Invalid email or password');
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  await userModel.recordLogin(user._id);
  recordAudit({
    actor: { id: user._id, name: user.name, email: user.email },
    action: 'user.login',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });

  return success(res, await authPayload(user, req), 'Login successful');
};

/**
 * POST /auth/refresh — exchange a refresh token for a new pair.
 *
 * Unauthenticated: the whole point is to be callable once the access token has
 * expired, so requiring one would make the endpoint useless exactly when it is
 * needed.
 *
 * Rotation is unconditional. The presented token is spent whether or not the
 * caller ever receives the response — a network failure mid-refresh costs the
 * user one re-login, which is a far better outcome than leaving a token that
 * can be replayed.
 *
 * ── Reuse detection ──────────────────────────────────────────────────────
 * A token already marked `rotated` being presented again means two parties
 * hold the same credential: the legitimate client, and whoever copied it.
 * There is no way to tell which one is calling, so the entire family is
 * revoked and both are forced to log in again. Signing the real user out is
 * the cost of not leaving an attacker signed in — and it is the signal that
 * tells us a theft happened at all, which is logged.
 */
const refresh = async (req, res) => {
  const presented = req.body.refresh_token;
  const stored = await refreshTokens.findByRaw(presented);

  if (!stored) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  if (stored.status === 'rotated') {
    await refreshTokens.revokeFamily(stored.family, 'reuse_detected');
    logger.warn(
      {
        user_id: String(stored.user_id),
        family: stored.family,
        presented_ip: req.ip,
        issued_ip: stored.ip,
        rotated_at: stored.updatedAt,
      },
      'refresh token reuse detected — all sessions in this family revoked',
    );
    recordAudit({
      actor: { id: stored.user_id },
      action: 'auth.refresh_reuse_detected',
      targetType: 'user',
      targetId: stored.user_id,
      targetLabel: `family ${stored.family}`,
    });
    throw new UnauthorizedError(
      'This refresh token has already been used. For your security, all sessions have been signed out. Please log in again.',
    );
  }

  if (stored.status === 'revoked') {
    throw new UnauthorizedError('This session has been signed out. Please log in again.');
  }

  if (stored.expires_at <= new Date()) {
    throw new UnauthorizedError('Refresh token expired. Please log in again.');
  }

  // Re-read the user every refresh. A suspended account, a changed role or a
  // deleted user must not keep minting access tokens off a credential issued
  // when they were still in good standing.
  const user = await userModel.findById(stored.user_id);
  if (!user || user.status !== 'active') {
    await refreshTokens.revokeAllForUser(stored.user_id, 'user_suspended');
    throw new UnauthorizedError('This account is no longer active.');
  }

  const payload = await authPayload(user, req, {
    family: stored.family,
    // The original login's deadline, not a fresh one — a session has a fixed
    // end date and rotation does not extend it.
    expiresAt: stored.expires_at,
  });

  stored.status = 'rotated';
  stored.replaced_by = refreshTokens.hashToken(payload.refresh_token);
  stored.last_used_at = new Date();
  await stored.save();

  return success(res, payload, 'Token refreshed');
};

const me = async (req, res) => {
  const user = await userModel.findById(req.user.id);
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return success(res, sanitize(user));
};

/**
 * POST /auth/logout — end this session.
 *
 * Previously a no-op that returned 200 and left the token working until it
 * expired, because there was nothing to revoke. It now kills the presented
 * refresh token's family.
 *
 * The access token still survives until it expires — that is inherent to a
 * stateless JWT, and the reason to keep JWT_EXPIRES_IN short. Logout without a
 * refresh token still succeeds rather than erroring: a client that has already
 * discarded it is in exactly the state logout was asked to produce, and
 * failing would only encourage clients to ignore the call.
 */
const logout = async (req, res) => {
  const presented = req.body?.refresh_token;
  if (!presented) {
    return success(res, { sessions_ended: 0 }, 'Logged out successfully');
  }

  const stored = await refreshTokens.findByRaw(presented);
  if (!stored) {
    return success(res, { sessions_ended: 0 }, 'Logged out successfully');
  }

  // Scoped to the token's own owner, so a stolen token cannot be used to sign
  // somebody else out.
  if (req.user?.id && String(stored.user_id) !== String(req.user.id)) {
    throw new UnauthorizedError('Refresh token does not belong to the authenticated user');
  }

  const result = await refreshTokens.revokeFamily(stored.family, 'logout');
  return success(res, { sessions_ended: result.modifiedCount ?? 0 }, 'Logged out successfully');
};

/**
 * POST /auth/logout-all — end every session for the signed-in user.
 *
 * What you reach for when a laptop goes missing, and the reason the session
 * list below is worth having at all.
 */
const logoutAll = async (req, res) => {
  const result = await refreshTokens.revokeAllForUser(req.user.id, 'logout_all');
  recordAudit({
    actor: { id: req.user.id, name: req.user.name, email: req.user.email },
    action: 'auth.logout_all',
    targetType: 'user',
    targetId: req.user.id,
    targetLabel: req.user.email,
  });
  return success(res, { sessions_ended: result.modifiedCount ?? 0 }, 'All sessions signed out');
};

/**
 * GET /auth/sessions — the signed-in user's live sessions.
 *
 * Never returns a token or a hash. The point is recognition — "that Chrome on
 * a Lagos IP from Tuesday is me, that other one is not" — which needs context,
 * not credentials.
 */
const listSessions = async (req, res) => {
  const sessions = await refreshTokens.listSessions(req.user.id);
  return success(res, sessions.map((s) => ({
    id: s.family,
    user_agent: s.user_agent,
    ip: s.ip,
    created_at: s.createdAt,
    last_used_at: s.last_used_at,
    expires_at: s.expires_at,
  })), 'Active sessions');
};

/**
 * DELETE /auth/sessions/:family — end one named session.
 *
 * Scoped to the caller's own sessions: the family id is a UUID a user can only
 * have learned from their own session list, but relying on that would make
 * guessing one enough to sign a stranger out.
 */
const revokeSession = async (req, res) => {
  const owned = await refreshTokens.RefreshToken.findOne({
    family: req.params.family,
    user_id: req.user.id,
  }).lean();
  if (!owned) throw new NotFoundError('Session not found');

  const result = await refreshTokens.revokeFamily(req.params.family, 'logout');
  return success(res, { sessions_ended: result.modifiedCount ?? 0 }, 'Session signed out');
};

// ── Password and profile ─────────────────────────────────────────────────────

/**
 * POST /auth/forgot-password { email }
 *
 * Emails a six-digit code (models/passwordReset.js). Always answers the same
 * way, so the endpoint can't be used to find out which addresses have
 * accounts. Only active accounts get a code: a pending one hasn't set a
 * password yet, and a suspended one must not be able to sign itself back in.
 */
const forgotPassword = async (req, res) => {
  const user = await userModel.findByEmail(req.body.email);
  if (user && user.status === 'active') {
    const code = await passwordResets.issueCode(user._id);
    if (code) {
      sendPasswordResetCodeEmail({
        email: user.email,
        name: user.name,
        code,
        minutes: passwordResets.CODE_TTL_MS / 60000,
      }).catch((err) => logger.error({ err, user_id: String(user._id) }, 'failed to send password reset code'));
    }
  }
  return success(res, null, 'If that email has an account, a reset code has been sent to it');
};

/**
 * POST /auth/reset-password { email, code, new_password }
 *
 * Sets the new password and ends every session the account has — whoever
 * forgot the password may not be the only one holding a token. The user then
 * signs in with the new password.
 */
const resetPassword = async (req, res) => {
  const { email, code, new_password: newPassword } = req.body;
  const user = await userModel.findByEmail(email);
  const ok = user && user.status === 'active' && await passwordResets.consumeCode(user._id, code);
  if (!ok) throw new BadRequestError('Invalid or expired reset code');

  await User.updateOne({ _id: user._id }, { passwordHash: await bcrypt.hash(newPassword, SALT_ROUNDS) });
  await refreshTokens.revokeAllForUser(user._id, 'password_reset');

  recordAudit({
    actor: { id: user._id, name: user.name, email: user.email },
    action: 'user.password_reset',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });
  return success(res, null, 'Password reset. Sign in with your new password.');
};

/**
 * PATCH /auth/me { name } — the caller's own profile.
 */
const updateProfile = async (req, res) => {
  const user = await User.findByIdAndUpdate(req.user.id, { name: req.body.name }, { new: true })
    .select('-passwordHash').populate('role_id');
  if (!user) throw new NotFoundError('User not found');

  recordAudit({
    actor: req.user,
    action: 'user.profile_updated',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });
  return success(res, sanitize(user), 'Profile updated');
};

/**
 * POST /auth/change-password { current_password, new_password }
 *
 * Ends every other session the account has, then returns a fresh token pair
 * so the caller stays signed in on the device they changed it from.
 */
const changePassword = async (req, res) => {
  const user = await User.findById(req.user.id).populate('role_id');
  if (!user || user.status !== 'active') throw new UnauthorizedError('Account is not active');

  const valid = await bcrypt.compare(req.body.current_password, user.passwordHash ?? '');
  if (!valid) throw new BadRequestError('Current password is incorrect');

  user.passwordHash = await bcrypt.hash(req.body.new_password, SALT_ROUNDS);
  await user.save();
  await refreshTokens.revokeAllForUser(user._id, 'password_changed');

  recordAudit({
    actor: req.user,
    action: 'user.password_changed',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });
  return success(res, await authPayload(user, req), 'Password changed');
};

module.exports = {
  forgotPassword, resetPassword, updateProfile, changePassword,
  signup, login, refresh, me, logout, logoutAll, listSessions, revokeSession,
};
