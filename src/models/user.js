'use strict';

const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, default: null },
    name: { type: String, trim: true },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    status: { type: String, enum: ['pending', 'active'], default: 'pending' },
  },
  { timestamps: true },
);

const User = mongoose.model('User', userSchema);

const findByEmail = (email) => User.findOne({ email: email.toLowerCase() });

const findById = (id) => User.findById(id).select('-passwordHash');

const create = ({ email, name, role = 'user' }) =>
  User.create({ email, name, role, status: 'pending' });

const activate = (id, passwordHash, name) =>
  User.findByIdAndUpdate(
    id,
    { passwordHash, status: 'active', ...(name && { name }) },
    { new: true },
  ).select('-passwordHash');

const findAll = () => User.find().select('-passwordHash').sort({ createdAt: -1 });

module.exports = { findByEmail, findById, create, activate, findAll };
