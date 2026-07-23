'use strict';

const mongoose = require('mongoose');

const kingborhBatterySchema = new mongoose.Schema(
  {
    batteryId: { type: String, required: true, unique: true, index: true },
    soc: { type: Number, default: null },
    batteryStatus: { type: Number, default: null }, // 100=ok, 0=fault
    cabinetId: { type: String, default: null },
    slotNo: { type: Number, default: null },
    v: { type: Number, default: null },   // pack voltage (mV × 10)
    i: { type: Number, default: null },   // current (mA)
    cellTemp: { type: Number, default: null },
    shellTemp: { type: Number, default: null },
    cellsV: { type: String, default: '' }, // comma-separated cell voltages
    loopSum: { type: Number, default: 0 }, // cycle count
    powerStatus: { type: Number, default: null }, // 1=charging
    lastUpdate: { type: Date, default: null },
  },
  { timestamps: true, collection: 'kingborhbatteries' },
);

// Minimal schema — we query slots by bid inside arrays
const kingborhHistorySchema = new mongoose.Schema(
  {
    cabinetId: { type: String, index: true },
    slots: { type: mongoose.Schema.Types.Mixed },
    snapshotTime: { type: Date, index: true },
  },
  { timestamps: true, collection: 'kingborhhistories' },
);

const KingborhBattery = mongoose.model('KingborhBattery', kingborhBatterySchema);
const KingborhHistory = mongoose.model('KingborhHistory', kingborhHistorySchema);

module.exports = { KingborhBattery, KingborhHistory };
