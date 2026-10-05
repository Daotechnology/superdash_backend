'use strict';

const mongoose = require('mongoose');

// The full permission catalog superdash understands today — one entry per
// resource the app actually has a controller for. '*' (wildcard, checked
// separately in middlewares/auth.js) grants everything, including
// permissions added here later, without needing every existing role
// re-saved.
const PERMISSIONS = [
  'dashboard:view',
  'users:manage',
  'roles:manage',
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
  'audit:view',
  'finance:view',
  // Issuing and revoking third-party partner API keys. Its own permission
  // rather than folding into users:manage: these credentials reach our data
  // from outside the organisation entirely, and the set of people who should
  // hand one out is not the set who can add a colleague.
  'api_clients:manage',
];

const roleSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    description: { type: String, trim: true, default: null },
    permissions: {
      type: [String],
      default: [],
      validate: {
        validator: (perms) => perms.every((p) => p === '*' || PERMISSIONS.includes(p)),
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
        permissions: [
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
        ],
        is_system: true,
      },
    },
    { upsert: true },
  );
};

module.exports = { Role, PERMISSIONS, seedDefaults };
