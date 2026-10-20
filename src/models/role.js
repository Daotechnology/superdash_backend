'use strict';

const mongoose = require('mongoose');

// The permission catalog lives in models/permissions.js. Re-exported here
// because existing code imports PERMISSIONS from this module.
const {
  PERMISSIONS, PERMISSION_SET, isLegacy, normalize,
} = require('./permissions');
const logger = require('../utils/logger');

const roleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    description: { type: String, trim: true, default: null },
    permissions: {
      type: [String],
      default: [],
      validate: {
        validator: (perms) => perms.every((p) => p === '*' || PERMISSION_SET.has(p)),
        message: 'permissions must be "*" or one of the known permission strings',
      },
    },
    // Seeded roles (Admin, Operator) can't be deleted and can't be renamed —
    // they're the two roles the "Add User" flow was built around. Their
    // permission list can still be edited.
    is_system: { type: Boolean, default: false },
  },
  { timestamps: true },
);

const Role = mongoose.model('Role', roleSchema);

// Called once at server startup (see server.js) — mirrors the aggregator's
// own seedPrunedge-at-startup pattern. Upsert by name so re-running on every
// boot is a no-op once seeded, and never clobbers permissions an admin has
// since edited on these two roles.
const seedDefaults = async () => {
  await Role.updateOne(
    { name: 'Admin' },
    { $setOnInsert: { name: 'Admin', description: 'Full access to every resource.', permissions: ['*'], is_system: true } },
    { upsert: true },
  );
  await Role.updateOne(
    { name: 'Operator' },
    {
      $setOnInsert: {
        name: 'Operator',
        description: 'Day-to-day fleet and station operations — no user or role management.',
        permissions: normalize([
          'dashboard:view',
          'stations:manage',
          'cabinets:manage',
          'charge_boxes:manage',
          'trackers:view',
          'trackers:command',
          'geofences:manage',
          'faults:manage',
          'maintenance:manage',
          'fleets:manage',
          'notifications:manage',
          'batteries:view',
          'swap_boxes:view',
          'ocpp_logs:view',
          'performance:view',
        ]),
        is_system: true,
      },
    },
    { upsert: true },
  );
};

// Rewrites roles still holding the old coarse permissions (stations:manage,
// …) as the per-action keys each one used to cover — see LEGACY in
// models/permissions.js. Runs at startup after seedDefaults; a no-op once
// every role is converted. updateOne rather than save so the old keys never
// have to pass the new validator.
const convertLegacyRoles = async () => {
  const roles = await Role.find().lean();
  let converted = 0;
  for (const role of roles) {
    const perms = role.permissions ?? [];
    if (!perms.some(isLegacy)) continue;
    // eslint-disable-next-line no-await-in-loop
    await Role.updateOne({ _id: role._id }, { $set: { permissions: normalize(perms) } });
    converted += 1;
    logger.info(
      { role: role.name, from: perms, to: normalize(perms) },
      'converted role to per-action permissions',
    );
  }
  return converted;
};

module.exports = {
  Role, PERMISSIONS, seedDefaults, convertLegacyRoles,
};
