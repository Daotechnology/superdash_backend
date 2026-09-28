'use strict';

const mongoose = require('mongoose');

const onBreachSchema = new mongoose.Schema(
  {
    sms_alert: { type: Boolean, default: false },
    in_app_notification: { type: Boolean, default: false },
    auto_immobilize: { type: Boolean, default: false },
  },
  { _id: false },
);

// A zone is a circle: center point + radius. "operational" means assigned
// assets are expected to stay inside it (breach = asset goes outside);
// "restricted" means the opposite (breach = asset goes inside); "both"
// has no inherently "wrong" side — it notifies on every confirmed crossing
// in either direction (entering and leaving both count).
const geofenceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['operational', 'restricted', 'both'], required: true },
    center_lat: { type: Number, required: true, min: -90, max: 90 },
    center_lng: { type: Number, required: true, min: -180, max: 180 },
    radius_km: { type: Number, required: true, min: 0.01 },
    description: { type: String, trim: true, default: null },
    on_breach: { type: onBreachSchema, default: () => ({}) },
  },
  { timestamps: true },
);

// One doc per (geofence, asset) assignment — an asset can be assigned to
// multiple zones at once (unlike Fleet, which is one-fleet-per-asset), so
// this is a plain many-to-many join, not a single fleet_id field.
// last_status/last_checked_at are written by the breach-check pass (see
// checkBreaches in controller.js) so it can detect state *transitions*
// instead of re-logging a breach on every check while an asset stays put.
const geofenceAssetSchema = new mongoose.Schema(
  {
    geofence_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Geofence', required: true },
    asset_id: { type: String, required: true, trim: true },
    last_status: { type: String, enum: ['inside', 'outside', 'unknown'], default: 'unknown' },
    last_checked_at: { type: Date, default: null },
  },
  { timestamps: true },
);

geofenceAssetSchema.index({ geofence_id: 1, asset_id: 1 }, { unique: true });
geofenceAssetSchema.index({ asset_id: 1 });

// One row per breach *transition* (not one per check) — see checkBreaches.
// driver_name is a snapshot at breach time, not a live join, so the log
// reads correctly even if the asset's driver assignment changes later.
const breachEventSchema = new mongoose.Schema(
  {
    geofence_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Geofence', required: true },
    asset_id: { type: String, required: true, trim: true },
    breach_type: {
      type: String,
      enum: [
        'left_operational_zone', 'entered_restricted_zone', 'location_unknown',
        'entered_zone', 'left_zone', // "both"-type zones — either direction counts
      ],
      required: true,
    },
    driver_name: { type: String, trim: true, default: null },
    // What was actually done about it. sms_alert stays false always — no SMS
    // provider is wired up in this codebase yet; the flag is recorded here so
    // the log is honest about what happened rather than implying a text went
    // out. auto_immobilize reflects whether the real Traccar engineStop
    // command (see trackers/controller.js postImmobilize) actually succeeded.
    actions_taken: {
      sms_alert: { type: Boolean, default: false },
      in_app_notification: { type: Boolean, default: false },
      auto_immobilize: { type: Boolean, default: false },
    },
  },
  { timestamps: true },
);

breachEventSchema.index({ createdAt: -1 });
breachEventSchema.index({ geofence_id: 1, createdAt: -1 });

const Geofence = mongoose.model('Geofence', geofenceSchema);
const GeofenceAsset = mongoose.model('GeofenceAsset', geofenceAssetSchema);
const BreachEvent = mongoose.model('BreachEvent', breachEventSchema);

module.exports = {
  Geofence, GeofenceAsset, BreachEvent,
};
