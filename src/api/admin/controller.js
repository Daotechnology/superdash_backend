'use strict';

const userModel = require('../../models/user');
const { success, created } = require('../../utils/response');
const { createAccount, ADMIN_KEY_ACTOR } = require('../../services/accountProvisioning');

const sanitize = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  role: user.role_id ? { id: user.role_id._id ?? user.role_id, name: user.role_id.name } : null,
  status: user.status,
  createdAt: user.createdAt,
});

// POST /admin/users — admin-key account creation. Same as POST /users: an
// active account and a welcome email with its sign-in details. password is
// optional; without one a temporary password is generated and only ever
// exists in that email. (This route used to create a password-less pending
// account and send nothing, so its invitees never heard from SuperDash.)
const registerUser = async (req, res) => {
  const {
    email, name, role_id: roleId, password, regions,
  } = req.body;

  const { user, role, emailSent } = await createAccount({
    name, email, roleId, regions, password, actor: ADMIN_KEY_ACTOR,
  });

  return created(
    res,
    { ...sanitize({ ...user.toObject(), role_id: role }), welcome_email_sent: emailSent },
    emailSent ? 'User created and welcome email sent' : 'User created, but the welcome email could not be sent',
  );
};

const listUsers = async (req, res) => {
  const users = await userModel.findAll();
  return success(res, users.map(sanitize));
};

module.exports = { registerUser, listUsers };
