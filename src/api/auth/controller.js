'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../../config');
const userModel = require('../../models/user');
const { BadRequestError, UnauthorizedError, NotFoundError } = require('../../utils/errors');
const { success, created } = require('../../utils/response');

const SALT_ROUNDS = 12;

const sanitize = (user) => ({
  id: user._id,
  email: user.email,
  name: user.name,
  role: user.role,
  status: user.status,
  createdAt: user.createdAt,
});

const signToken = (user) =>
  jwt.sign({ id: user._id, email: user.email, role: user.role }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
  });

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

  const token = signToken(activated);
  return created(res, { token, user: sanitize(activated) }, 'Account activated successfully');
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

  const token = signToken(user);
  return success(res, { token, user: sanitize(user) }, 'Login successful');
};

const me = async (req, res) => {
  const user = await userModel.findById(req.user.id);
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return success(res, sanitize(user));
};

const logout = async (req, res) => {
  return success(res, null, 'Logged out successfully');
};

module.exports = { signup, login, me, logout };
