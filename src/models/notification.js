'use strict';

const mongoose = require('mongoose');

// In-app "notify ops team" feed. Written by:
//   - the Geofence module's breach-check pass (api/geofences/controller.js
//     checkBreaches): type geofence_breach, asset_id and geofence_id set;
//   - the Qoray Priority Charge service, about bay bookings
//     (api/priority-bookings, POST /internal/events): type priority_booking.*,
//     station_id and booking_reference set.
// A notification with a station_id is only shown to users who can see that
// station; one without is shown to everyone, as before.
const notificationSchema = new mongoose.Schema(
  {
    type: { type: String, default: 'geofence_breach' },
    message: { type: String, required: true, trim: true },
    asset_id: { type: String, trim: true, default: null },
    geofence_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Geofence', default: null },
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', default: null },
    booking_reference: { type: String, default: null },
    // Event detail for the frontend (fee, held_until, plate, ...).
    data: { type: mongoose.Schema.Types.Mixed, default: null },
    // Stops a retried delivery creating the same notification twice.
    dedupe_key: { type: String, default: undefined },
    read: { type: Boolean, default: false },
  },
  { timestamps: true },
);

notificationSchema.index({ read: 1, createdAt: -1 });
notificationSchema.index({ dedupe_key: 1 }, { unique: true, sparse: true });

const Notification = mongoose.model('Notification', notificationSchema);

module.exports = { Notification };
