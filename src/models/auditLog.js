'use strict';

const mongoose = require('mongoose');

// Scoped to access-control actions (login, user/role changes) — not a
// generic app-wide audit trail. Instrumenting every controller in superdash
// to log here would be a much larger, separate piece of work; this covers
// exactly what the Access Control page's own "Audit Events" tile needs.
const ACTIONS = [
  'user.login',
  'user.created',
  'user.updated',
  'user.suspended',
  'user.reactivated',
  'user.deleted',
  'user.profile_updated',
  'user.password_changed',
  'user.password_reset',
  'user.welcome_resent',
  'role.created',
  'role.updated',
  'role.deleted',
  'user.stations_updated',
  'station.admins_assigned',
  'station.admin_unassigned',
];

const auditLogSchema = new mongoose.Schema(
  {
    actor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    actor_name: { type: String, required: true },
    actor_email: { type: String, required: true },
    action: { type: String, enum: ACTIONS, required: true },
    target_type: { type: String, enum: ['user', 'role', 'station'], required: true },
    target_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    target_label: { type: String, required: true },
    // Free-form detail per action, e.g. { from_role: 'Operator', to_role: 'Admin' }
    // for user.updated. Never used for anything the summary counts depend
    // on — those only ever count by action/date.
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  // No updatedAt — an audit entry is an immutable fact about a point in time.
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ createdAt: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = { AuditLog, ACTIONS };
