'use strict';

const mongoose = require('mongoose');

const fleetSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['tricycle', 'four_wheeler', 'battery'], required: true },
  },
  { timestamps: true },
);

// One doc per tracker asset_id that has ever been touched by the Fleet Asset
// module — either assigned to a fleet or given custom metadata. Assets with
// no doc here are simply unassigned/unedited; they still come from the
// tracker/aggregator, this just layers superdash-specific info on top.
const fleetAssetSchema = new mongoose.Schema(
  {
    asset_id: { type: String, required: true, unique: true, trim: true },
    fleet_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Fleet', default: null },
    // Custom, editable metadata — the original tracker-reported name is never
    // stored here; it always comes live from the tracker/aggregator.
    asset_name: { type: String, trim: true, default: null },
    driver_name: { type: String, trim: true, default: null },
    vehicle_name: { type: String, trim: true, default: null },
    internal_asset_id: { type: String, trim: true, default: null },
    // Remote Actions: "Flag for Maintenance" — app-level bookkeeping only,
    // not a device command. Surfaced in the asset detail response.
    maintenance_flagged: { type: Boolean, default: false },
    maintenance_note: { type: String, trim: true, default: null },
  },
  { timestamps: true },
);

fleetAssetSchema.index({ fleet_id: 1 });

const Fleet = mongoose.model('Fleet', fleetSchema);
const FleetAsset = mongoose.model('FleetAsset', fleetAssetSchema);

module.exports = { Fleet, FleetAsset };
