'use strict';

const userModel = require('../../models/user');
const { ConflictError, NotFoundError } = require('../../utils/errors');
const { success, created } = require('../../utils/response');
const { Role } = require('../../models/role');

const sanitize = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  role: user.role_id ? { id: user.role_id._id ?? user.role_id, name: user.role_id.name } : null,
  status: user.status,
  createdAt: user.createdAt,
});

const registerUser = async (req, res) => {
  const { email, name, role_id: roleId } = req.body;

  const existing = await userModel.findByEmail(email);
  if (existing) {
    throw new ConflictError('Email is already registered');
  }
  const role = await Role.findById(roleId);
  if (!role) {
    throw new NotFoundError('Role not found');
  }

  const user = await userModel.createPending({ email, name, roleId });
  return created(res, sanitize({ ...user.toObject(), role_id: role }), 'User pre-registered. They can now complete signup.');
};

const listUsers = async (req, res) => {
  const users = await userModel.findAll();
  return success(res, users.map(sanitize));
};

module.exports = { registerUser, listUsers };
