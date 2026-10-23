'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const userModel = require('../models/user');
const { Role } = require('../models/role');
const { revokeAllForUser } = require('../models/refreshToken');
const { ConflictError, NotFoundError } = require('../utils/errors');
const { recordAudit } = require('./audit');
const { sendUserCreatedEmail } = require('./email');
const logger = require('../utils/logger');

// Creating an account and telling its owner how to sign in, shared by
// POST /users (dashboard) and POST /admin/users (admin key) so the two can
// never again disagree about whether a new admin gets an email — the admin
// route used to create a password-less pending account and send nothing.

const SALT_ROUNDS = 12;

// 14 characters from an alphabet without look-alikes (no 0/O, 1/l/I), so it
// can be typed from the email without guessing.
const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const tempPassword = () => Array.from(
  { length: 14 },
  () => TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)],
).join('');

// The audit actor for actions taken with the admin API key, which has no user
// behind it.
const ADMIN_KEY_ACTOR = {
  id: new mongoose.Types.ObjectId('000000000000000000000000'),
  name: 'Admin API key',
  email: 'admin-api-key@superdash',
};

const welcome = async (user, roleName, password, logMsg) => {
  const sent = await sendUserCreatedEmail({
    email: user.email, name: user.name, roleName, password,
  });
  logger[sent ? 'info' : 'warn'](
    { user_id: String(user._id), email_sent: sent },
    sent ? `${logMsg} sent` : `${logMsg} NOT sent`,
  );
  return sent;
};

/**
 * Creates an active account and emails its sign-in details.
 *
 * `password` is optional: without one a temporary password is generated —
 * it only ever exists in the email. Waits for the email so the caller can say
 * whether it went; sendMail never throws and times out at 15s, so a mail
 * outage can't fail or hang the creation.
 */
const createAccount = async ({
  name, email, roleId, regions, password, actor,
}) => {
  if (await userModel.findByEmail(email)) throw new ConflictError('Email is already registered');
  const role = await Role.findById(roleId);
  if (!role) throw new NotFoundError('Role not found');

  const plain = password || tempPassword();
  const user = await userModel.createActive({
    email, name, roleId, regions, passwordHash: await bcrypt.hash(plain, SALT_ROUNDS),
  });

  recordAudit({
    actor,
    action: 'user.created',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
    metadata: { role: role.name, password: password ? 'set by admin' : 'generated' },
  });

  const emailSent = await welcome(user, role.name, plain, 'welcome email');
  return { user, role, emailSent };
};

/**
 * Emails a new temporary password to an existing account and only then
 * switches the account to it. Returns false — and changes nothing — if the
 * email doesn't go out.
 *
 * A pending account (pre-registered through the old /admin/users flow, never
 * given a password) is activated by this, which is how anyone invited before
 * that route sent email gets in.
 */
const resendWelcome = async (user, actor) => {
  const plain = tempPassword();
  const emailSent = await welcome(user, user.role_id?.name ?? 'No role', plain, 'welcome email resend');
  if (!emailSent) return false;

  user.passwordHash = await bcrypt.hash(plain, SALT_ROUNDS);
  if (user.status === 'pending') user.status = 'active';
  await user.save();
  await revokeAllForUser(user._id, 'welcome_resent');

  recordAudit({
    actor,
    action: 'user.welcome_resent',
    targetType: 'user',
    targetId: user._id,
    targetLabel: user.email,
  });
  return true;
};

module.exports = {
  createAccount, resendWelcome, tempPassword, ADMIN_KEY_ACTOR,
};
