'use strict';

const { MaintenanceTask } = require('../models/maintenance');
const { Station, Cabinet, ChargeBox } = require('../models/station');

// Called whenever a station/cabinet/charge-box's status transitions INTO
// 'maintenance'. Creates a placeholder task for ops to flesh out (assign,
// retitle, set a real due date) — skips creating a duplicate if an open
// (non-completed) task already exists for this exact asset, e.g. from
// flipping the status back and forth.
const ensureMaintenanceTask = async ({
  assetLabel, stationId, cabinetId = null, chargeBoxId = null,
}) => {
  const filter = {
    station_id: stationId,
    cabinet_id: cabinetId,
    charge_box_id: chargeBoxId,
    status: { $ne: 'completed' },
  };
  const existingOpen = await MaintenanceTask.findOne(filter);
  if (existingOpen) return existingOpen;

  return MaintenanceTask.create({
    station_id: stationId,
    cabinet_id: cabinetId,
    charge_box_id: chargeBoxId,
    title: `${assetLabel} flagged for maintenance`,
    type: 'inspection',
    assigned_to: 'Unassigned',
    due_date: new Date(),
    priority: 'normal',
  });
};

// Called whenever a maintenance task transitions to completed. If no other
// open task still targets the same asset, reverts that asset's status from
// 'maintenance' back to 'active'. Only ever touches an asset currently at
// 'maintenance' — an asset manually set to 'inactive' or anything else in
// the meantime is left alone.
const revertAssetStatusIfNoOpenTasks = async (task) => {
  const stillOpen = await MaintenanceTask.exists({
    station_id: task.station_id,
    cabinet_id: task.cabinet_id ?? null,
    charge_box_id: task.charge_box_id ?? null,
    status: { $ne: 'completed' },
    _id: { $ne: task._id ?? task.id },
  });
  if (stillOpen) return;

  if (task.charge_box_id) {
    await ChargeBox.updateOne({ _id: task.charge_box_id, status: 'maintenance' }, { status: 'active' });
  } else if (task.cabinet_id) {
    await Cabinet.updateOne({ _id: task.cabinet_id, status: 'maintenance' }, { status: 'active' });
  } else {
    await Station.updateOne({ _id: task.station_id, status: 'maintenance' }, { status: 'active' });
  }
};

module.exports = { ensureMaintenanceTask, revertAssetStatusIfNoOpenTasks };
