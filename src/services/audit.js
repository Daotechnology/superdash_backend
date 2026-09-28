'use strict';

const { AuditLog } = require('../models/auditLog');
const logger = require('../utils/logger');

// Fire-and-forget: an audit-log write failing must never break the request
// that triggered it (a user still gets created even if this insert fails).
const recordAudit = ({ actor, action, targetType, targetId, targetLabel, metadata }) => {
  AuditLog.create({
    actor_id: actor.id,
    actor_name: actor.name,
    actor_email: actor.email,
    action,
    target_type: targetType,
    target_id: targetId,
    target_label: targetLabel,
    metadata: metadata ?? {},
  }).catch((err) => {
    logger.error({ err, action, targetType, targetId }, 'Failed to write audit log entry');
  });
};

module.exports = { recordAudit };
