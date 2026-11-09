'use strict';

const mongoose = require('mongoose');

const locationSchema = new mongoose.Schema(
  {
    address: { type: String, trim: true },
    state: { type: String, trim: true },
    lga: { type: String, trim: true },
    latitude: { type: Number, min: -90, max: 90 },
    longitude: { type: Number, min: -180, max: 180 },
  },
  { _id: false },
);

const stationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    station_id: { type: String, required: true, unique: true, trim: true, uppercase: true },
    type: { type: String, enum: ['swap', 'charge'], required: true },
    status: { type: String, enum: ['active', 'inactive', 'maintenance'], default: 'active' },
    location: { type: locationSchema, default: {} },

    // Whether this station appears in the public partner API (/api/public/v1).
    // Defaults to true: a real station is publishable, and having to opt each
    // one in would mean a new site is invisible to partners until someone
    // remembers a flag. Set false for test rigs and for sites that exist in
    // the dashboard but are not open to the public — a partner's map should
    // never send a driver to a bench in an office.
    //
    // Independent of `status`: an inactive or under-maintenance station is
    // still published, because a driver needs to know it is there and closed.
    // Unpublished means "this is not a real public site at all".
    published: { type: Boolean, default: true, index: true },

    // Whether customers can book this station through Priority Charge. Off
    // by default and switched on per station (PATCH /stations/:id/
    // priority-charging): not every site can run timed bookings, and the
    // Priority Charge service only lists stations with it on
    // (GET /stations/public?priority_charging=true). Charge stations only.
    priority_charging: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

const cabinetSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    cabinet_id: { type: String, required: true, trim: true, uppercase: true },
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', required: true },
    provider: { type: String, enum: ['kingbo', 'jinpeng'], required: true },
    price: { type: Number, default: null },
    box_count: { type: Number, default: 12 },
    status: { type: String, enum: ['active', 'inactive', 'maintenance'], default: 'active' },
  },
  { timestamps: true },
);

const chargeBoxSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // NOT uppercased — must match the aggregator's charge_point_id byte-for-byte,
    // and real OCPP charge point IDs are arbitrary, case-sensitive strings.
    chargebox_id: { type: String, required: true, trim: true },
    station_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Station', required: true },
    provider: { type: String, enum: ['infypower', 'bluesky'], required: true },
    type: { type: String, enum: ['ac', 'dc'], required: true },
    price: { type: Number, default: null },
    status: { type: String, enum: ['active', 'inactive', 'maintenance'], default: 'active' },
  },
  { timestamps: true },
);

// cabinet_id unique within a station
cabinetSchema.index({ station_id: 1, cabinet_id: 1 }, { unique: true });
chargeBoxSchema.index({ station_id: 1, chargebox_id: 1 }, { unique: true });

const Station = mongoose.model('Station', stationSchema);
const Cabinet = mongoose.model('Cabinet', cabinetSchema);
const ChargeBox = mongoose.model('ChargeBox', chargeBoxSchema);

module.exports = { Station, Cabinet, ChargeBox };
