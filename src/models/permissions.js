'use strict';

// The permission catalog — every action SuperDash checks, grouped by module.
//
// This is the single source of truth. GET /roles/permissions serves it to the
// role editor, roles may only hold keys from it, and every route names one of
// these keys in requirePermission. A module checkbox in the UI is simply
// "all of that module's keys"; there is no separate module-level permission.
//
// '*' (the seeded Admin role) grants everything, including keys added here
// later, without any role being re-saved.
//
// Adding an action: add it here, guard its route with it, and decide whether
// any LEGACY key below should expand to it (only if that key used to unlock
// the route — never to hand out new access).
const CATALOG = [
  {
    module: 'dashboard',
    label: 'Dashboard',
    permissions: [
      ['dashboard.view', 'View dashboard overview'],
    ],
  },
  {
    module: 'stations',
    label: 'Stations',
    permissions: [
      // Station managers: only the stations assigned to them
      // (POST /stations/:id/admins, middlewares/stationScope.js).
      ['stations.view', 'View assigned stations'],
      // Head office / network managers: every station, no assignment needed,
      // and they act on all of them within their other station permissions.
      // Includes stations.view (see IMPLIES).
      ['stations.view_all', 'View all stations'],
      ['stations.create', 'Create station'],
      ['stations.edit', 'Edit station'],
      ['stations.delete', 'Delete station'],
      ['stations.assign_admins', 'Assign station admins'],
      ['stations.manage_priority', 'Enable or disable priority charging'],
    ],
  },
  {
    module: 'cabinets',
    label: 'Swap Cabinets',
    permissions: [
      ['cabinets.view', 'View cabinets'],
      ['cabinets.create', 'Add cabinet'],
      ['cabinets.edit', 'Edit cabinet'],
      ['cabinets.delete', 'Remove cabinet'],
      ['cabinets.command', 'Send cabinet commands'],
    ],
  },
  {
    module: 'charge_boxes',
    label: 'Charge Boxes',
    permissions: [
      ['charge_boxes.view', 'View charge boxes'],
      ['charge_boxes.create', 'Add charge box'],
      ['charge_boxes.edit', 'Edit charge box'],
      ['charge_boxes.move', 'Move charge box to another station'],
      ['charge_boxes.delete', 'Remove charge box'],
      ['charge_boxes.start_session', 'Start charge session'],
      ['charge_boxes.stop_session', 'Stop charge session'],
      ['charge_boxes.restart', 'Restart charger'],
    ],
  },
  {
    module: 'sessions',
    label: 'Sessions',
    permissions: [
      ['sessions.view', 'View charging and swap sessions'],
    ],
  },
  {
    module: 'fleets',
    label: 'Fleets',
    permissions: [
      ['fleets.view', 'View fleets'],
      ['fleets.create', 'Create fleet'],
      ['fleets.edit', 'Edit fleet'],
      ['fleets.delete', 'Delete fleet'],
      ['fleets.assign_assets', 'Assign and remove fleet assets'],
      ['fleets.view_charge_report', 'View EV charge report'],
    ],
  },
  {
    module: 'trackers',
    label: 'Fleet Assets & Trackers',
    permissions: [
      ['trackers.view', 'View assets, history and trips'],
      ['trackers.edit', 'Edit asset details'],
      ['trackers.immobilize', 'Immobilize and resume engine'],
      ['trackers.output', 'Control tracker outputs'],
      ['trackers.position_request', 'Request position'],
      ['trackers.odometer', 'Set odometer'],
      ['trackers.alarm', 'Arm and disarm alarm'],
      ['trackers.voice_monitoring', 'Start voice monitoring'],
      ['trackers.custom_command', 'Send custom command'],
    ],
  },
  {
    module: 'geofences',
    label: 'Geofences',
    permissions: [
      ['geofences.view', 'View geofences and breaches'],
      ['geofences.create', 'Create geofence'],
      ['geofences.edit', 'Edit geofence'],
      ['geofences.delete', 'Delete geofence'],
      ['geofences.assign_assets', 'Assign and remove geofence assets'],
    ],
  },
  {
    module: 'faults',
    label: 'Faults',
    permissions: [
      ['faults.view', 'View faults'],
    ],
  },
  {
    module: 'maintenance',
    label: 'Maintenance',
    permissions: [
      ['maintenance.view', 'View maintenance tasks'],
      ['maintenance.create', 'Create maintenance task'],
      ['maintenance.edit', 'Update maintenance task'],
      ['maintenance.delete', 'Delete maintenance task'],
    ],
  },
  {
    module: 'batteries',
    label: 'Batteries',
    permissions: [
      ['batteries.view', 'View batteries'],
    ],
  },
  {
    module: 'swap_boxes',
    label: 'Swap Boxes',
    permissions: [
      ['swap_boxes.view', 'View swap boxes'],
    ],
  },
  {
    module: 'ocpp_logs',
    label: 'OCPP Logs',
    permissions: [
      ['ocpp_logs.view', 'View OCPP logs'],
    ],
  },
  {
    module: 'performance',
    label: 'Performance',
    permissions: [
      ['performance.view', 'View performance report'],
    ],
  },
  {
    module: 'reports',
    label: 'Reports',
    permissions: [
      ['reports.view', 'View and export reports'],
    ],
  },
  {
    module: 'notifications',
    label: 'Notifications',
    permissions: [
      ['notifications.view', 'View notifications'],
      ['notifications.mark_read', 'Mark notifications read'],
    ],
  },
  {
    module: 'finance',
    label: 'Finance',
    permissions: [
      ['finance.view_drivers', 'View drivers, wallets and transactions'],
      ['finance.view_sessions', 'View session payments'],
      ['finance.view_loans', 'View loans and repayments'],
      ['finance.view_contributions', 'View contributions'],
    ],
  },
  {
    module: 'priority_bookings',
    label: 'Priority Charge Bookings',
    permissions: [
      ['priority_bookings.view', 'View Priority Charge bay bookings'],
      ['priority_bookings.check_in', 'Check customers in at the bay'],
      ['priority_bookings.complete', 'Mark bookings completed with the energy dispensed'],
      ['priority_bookings.no_show', 'Mark bookings as no-show'],
    ],
  },
  {
    module: 'priority_users',
    label: 'Priority Charge Users',
    permissions: [
      ['priority_users.view', 'View Priority Charge customers, their plans, bookings and usage'],
    ],
  },
  {
    module: 'charger_types',
    label: 'Charger Types',
    permissions: [
      ['charger_types.view', 'View charger types and station assignments'],
      ['charger_types.create', 'Create charger type'],
      ['charger_types.edit', 'Edit charger type'],
      ['charger_types.delete', 'Delete charger type'],
      ['charger_types.assign', 'Assign charger types to stations'],
    ],
  },
  {
    module: 'priority_plans',
    label: 'Priority Charge Plans',
    permissions: [
      ['priority_plans.view', 'View Priority Charge plans'],
      ['priority_plans.create', 'Create Priority Charge plan'],
      ['priority_plans.edit', 'Edit Priority Charge plan'],
      ['priority_plans.delete', 'Delete Priority Charge plan'],
    ],
  },
  {
    module: 'users',
    label: 'Users',
    permissions: [
      ['users.view', 'View users'],
      ['users.create', 'Create user'],
      ['users.edit', 'Edit and suspend user'],
      ['users.delete', 'Delete user'],
      ['users.assign_stations', 'Assign stations to user'],
      ['users.resend_welcome', 'Resend welcome email with a new password'],
    ],
  },
  {
    module: 'roles',
    label: 'Roles & Permissions',
    permissions: [
      ['roles.view', 'View roles'],
      ['roles.create', 'Create role'],
      ['roles.edit', 'Edit role'],
      ['roles.delete', 'Delete role'],
    ],
  },
  {
    module: 'api_clients',
    label: 'Partner API Keys',
    permissions: [
      ['api_clients.view', 'View partner API keys'],
      ['api_clients.create', 'Issue partner API key'],
      ['api_clients.edit', 'Edit partner API key'],
      ['api_clients.rotate', 'Rotate partner API key'],
      ['api_clients.revoke', 'Revoke partner API key'],
    ],
  },
];
// Promo is deliberately absent: it is a temporary campaign and stays under
// dashboard.view (see api/promo/routes.js) so no promo key outlives it in
// saved roles.

const PERMISSIONS = CATALOG.flatMap((m) => m.permissions.map(([key]) => key));
const PERMISSION_SET = new Set(PERMISSIONS);

const moduleKeys = (module) => CATALOG.find((m) => m.module === module).permissions.map(([key]) => key);

// The previous coarse permissions, each mapped to exactly the routes it used
// to unlock — no more. Used three ways: to convert stored roles once at
// startup (convertLegacyRoles in models/role.js), to honour access tokens
// signed before the change (they carry the old keys until they expire), and
// to accept old keys from a role editor that hasn't moved to the new catalog.
//
// Some old keys reached further than their name: stations:manage also
// covered the cabinets and charge boxes nested under /stations/:id, and
// dashboard:view covered the session list (and still covers promo signups,
// which keep using dashboard.view).
const LEGACY = {
  'dashboard:view': ['dashboard.view', 'sessions.view'],
  'users:manage': [
    ...moduleKeys('users').filter((k) => k !== 'users.resend_welcome'),
    'stations.assign_admins',
  ],
  'roles:manage': moduleKeys('roles'),
  'stations:manage': [
    'stations.view', 'stations.create', 'stations.edit', 'stations.delete', 'sessions.view',
    'cabinets.view', 'cabinets.create', 'cabinets.edit', 'cabinets.delete',
    'charge_boxes.view', 'charge_boxes.create', 'charge_boxes.edit', 'charge_boxes.delete',
  ],
  'cabinets:manage': ['cabinets.command'],
  'charge_boxes:manage': [
    'charge_boxes.view', 'charge_boxes.edit', 'charge_boxes.move', 'charge_boxes.delete',
    'charge_boxes.start_session', 'charge_boxes.stop_session', 'charge_boxes.restart', 'sessions.view',
  ],
  'trackers:view': ['trackers.view'],
  'trackers:command': moduleKeys('trackers').filter((k) => k !== 'trackers.view'),
  'geofences:manage': moduleKeys('geofences'),
  'faults:manage': moduleKeys('faults'),
  'maintenance:manage': moduleKeys('maintenance'),
  'fleets:manage': moduleKeys('fleets'),
  'notifications:manage': moduleKeys('notifications'),
  'batteries:view': ['batteries.view'],
  'swap_boxes:view': ['swap_boxes.view'],
  'ocpp_logs:view': ['ocpp_logs.view'],
  'performance:view': ['performance.view'],
  // Defined but never checked by any route, so it unlocked nothing.
  'audit:view': [],
  'finance:view': moduleKeys('finance'),
  'api_clients:manage': moduleKeys('api_clients'),
};

const isLegacy = (key) => Object.prototype.hasOwnProperty.call(LEGACY, key);

// Old keys replaced by what they cover, new keys kept, unknown keys dropped,
// duplicates removed, catalog order. '*' stays as itself.
const normalize = (keys = []) => {
  if (keys.includes('*')) return ['*'];
  const out = new Set();
  for (const k of keys) {
    if (isLegacy(k)) LEGACY[k].forEach((x) => out.add(x));
    else if (PERMISSION_SET.has(k)) out.add(k);
  }
  return PERMISSIONS.filter((k) => out.has(k));
};

// The catalog as the role editor wants it.
const catalog = () => CATALOG.map((m) => ({
  module: m.module,
  label: m.label,
  permissions: m.permissions.map(([key, label]) => ({ key, label })),
}));

// Permissions that include others. Applied when access is checked, not
// stored on roles, so a role keeps exactly the boxes that were ticked:
// someone given only "View all stations" must still get through the station
// routes, which require stations.view.
const IMPLIES = {
  'stations.view_all': ['stations.view'],
};

const withImplied = (keys) => {
  const out = new Set(keys);
  for (const k of keys) (IMPLIES[k] ?? []).forEach((x) => out.add(x));
  return out;
};

// Whether a permission list sees every station rather than only assigned
// ones: the wildcard, or stations.view_all.
const seesAllStations = (perms = []) => perms.includes('*') || normalize(perms).includes('stations.view_all');

module.exports = {
  PERMISSIONS, PERMISSION_SET, LEGACY, isLegacy, normalize, catalog, withImplied, seesAllStations,
};
