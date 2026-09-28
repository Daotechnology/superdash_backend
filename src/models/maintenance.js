'use strict';

const mongoose = require('mongoose');

// A maintenance task targets a station, and optionally one specific asset
// within it (a battery cabinet or a charge box) — never both. Targeting the
// station alone (both null) covers whole-site work like "Full station
// inspection".
//
// "Overdue" is deliberately not a stored value here — it's derived from
// status + due_date at read time (see the maintenance controller), since a
// task can be simultaneously "in_progress" AND overdue; storing it as its
// own status would need something to actively flip tasks into it as due
// dates pass, rather than it just being true whenever it's true.
const maintenanceTaskSchema = new mongoose.Schema(
  {
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', required: true },
    cabinet_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Cabinet', default: null },
    charge_box_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ChargeBox', default: null },

    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: null },
    // URLs only — superdash never handles the raw upload/storage of these,
    // whatever uploads the photo elsewhere just sends us the resulting URL.
    images: { type: [String], default: [] },
    type: {
      type: String,
      enum: ['inspection', 'hardware', 'repair', 'inventory'],
      required: true,
    },

    assigned_to: { type: String, required: true, trim: true },
    due_date: { type: Date, required: true },
    priority: { type: String, enum: ['normal', 'urgent'], default: 'normal' },
    status: {
      type: String,
      enum: ['scheduled', 'in_progress', 'completed'],
      default: 'scheduled',
    },
    completed_at: { type: Date, default: null },
  },
  { timestamps: true },
);

const MaintenanceTask = mongoose.model('MaintenanceTask', maintenanceTaskSchema);

module.exports = { MaintenanceTask };
