'use strict';

const mongoose = require('mongoose');

// In-app "notify ops team" feed. Currently only written by the Geofence
// module's breach-check pass (see api/geofences/controller.js's
// checkBreaches), hence the geofence_id/asset_id fields — but this is its
// own module/collection so other features can create notifications here too.
const notificationSchema = new mongoose.Schema(
  {
    type: { type: String, default: 'geofence_breach' },
    message: { type: String, required: true, trim: true },
    asset_id: { type: String, required: true, trim: true },
    geofence_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Geofence', default: null },
    read: { type: Boolean, default: false },
  },
  { timestamps: true },
);

notificationSchema.index({ read: 1, createdAt: -1 });

const Notification = mongoose.model('Notification', notificationSchema);

module.exports = { Notification };
