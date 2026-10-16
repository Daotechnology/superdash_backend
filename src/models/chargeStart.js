'use strict';

const mongoose = require('mongoose');

// One row per charge started from SuperDash (POST /charge-boxes/:cbid/
// commands/start), holding what the operator said about it: which vehicle
// (tracker asset), which fleet, and the battery level before charging.
//
// Written here rather than in the aggregator because a remote start has no
// transaction id yet — the charger assigns one when it opens the session a
// few seconds later. Every SuperDash start uses the reserved SUPERDASH-OPS
// tag, so services/chargeStartLink.js pairs a row with its session by charge
// box, connector and time instead.
const chargeStartSchema = new mongoose.Schema(
  {
    chargebox_id: { type: String, required: true, trim: true },
    charge_box_ref: { type: mongoose.Schema.Types.ObjectId, ref: 'ChargeBox', required: true },
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', default: null },
    connector_id: { type: Number, required: true },
    // ac | dc, copied from the charge box at start time. A DC charger can
    // report the vehicle's own state of charge, which is preferred over the
    // operator's figure when it does — see chargeStartLink.
    charger_type: { type: String, enum: ['ac', 'dc'], required: true },

    fleet_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Fleet', default: null },
    // Tracker device id — the same asset_id the Fleet Asset module uses.
    asset_id: { type: String, trim: true, default: null },
    battery_level: { type: Number, min: 0, max: 100, default: null },

    // The charger's answer to RemoteStartTransaction (Accepted | Rejected).
    // Only Accepted rows can have produced a session.
    command_status: { type: String, default: null },
    started_by: {
      id: { type: String, default: null },
      name: { type: String, default: null },
      email: { type: String, default: null },
    },
    requested_at: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);

chargeStartSchema.index({ chargebox_id: 1, requested_at: -1 });
chargeStartSchema.index({ asset_id: 1, requested_at: -1 });
chargeStartSchema.index({ fleet_id: 1, requested_at: -1 });

const ChargeStart = mongoose.model('ChargeStart', chargeStartSchema);

module.exports = { ChargeStart };
