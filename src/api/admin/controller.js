'use strict';

const userModel = require('../../models/user');
const { ConflictError } = require('../../utils/errors');
const { success, created } = require('../../utils/response');

const sanitize = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  role: user.role,
  status: user.status,
  createdAt: user.createdAt,
});

const registerUser = async (req, res) => {
  const { email, name, role } = req.body;

  const existing = await userModel.findByEmail(email);
  if (existing) {
    throw new ConflictError('Email is already registered');
  }

  const user = await userModel.create({ email, name, role });
  return created(res, sanitize(user), 'User pre-registered. They can now complete signup.');
};

const listUsers = async (req, res) => {
  const users = await userModel.findAll();
  return success(res, users.map(sanitize));
};

module.exports = { registerUser, listUsers };
