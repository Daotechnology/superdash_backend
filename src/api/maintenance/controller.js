'use strict';

const mongoose = require('mongoose');
const { MaintenanceTask } = require('../../models/maintenance');
const { Station, Cabinet, ChargeBox } = require('../../models/station');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const {
  success, created, noContent, paginated,
} = require('../../utils/response');
const { revertAssetStatusIfNoOpenTasks } = require('../../services/maintenanceLink');

// Builds station/cabinet/charge-box name lookups for a batch of tasks —
// shared by every handler that returns one or more shaped tasks.
const buildLookupMaps = async (tasks) => {
  const stationIds = [...new Set(tasks.map((t) => String(t.station_id)).filter(Boolean))];
  const cabinetIds = [...new Set(tasks.map((t) => t.cabinet_id).filter(Boolean).map(String))];
  const chargeBoxIds = [...new Set(tasks.map((t) => t.charge_box_id).filter(Boolean).map(String))];

  const [stations, cabinets, chargeBoxes] = await Promise.all([
    Station.find({ _id: { $in: stationIds } }, { name: 1 }).lean(),
    Cabinet.find({ _id: { $in: cabinetIds } }, { name: 1, cabinet_id: 1 }).lean(),
    ChargeBox.find({ _id: { $in: chargeBoxIds } }, { name: 1, chargebox_id: 1 }).lean(),
  ]);

  return {
    stationById: Object.fromEntries(stations.map((s) => [String(s._id), s.name])),
    cabinetById: Object.fromEntries(cabinets.map((c) => [String(c._id), c])),
    chargeBoxById: Object.fromEntries(chargeBoxes.map((c) => [String(c._id), c])),
  };
};

// Shapes one task doc for the API, resolving station/asset names and
// deriving is_overdue (never stored — see models/maintenance.js).
const shapeTask = (task, maps) => {
  const stationName = maps.stationById[String(task.station_id)] ?? null;
  const cabinet = task.cabinet_id ? maps.cabinetById[String(task.cabinet_id)] : null;
  const chargeBox = task.charge_box_id ? maps.chargeBoxById[String(task.charge_box_id)] : null;
  const assetLabel = cabinet?.cabinet_id ?? chargeBox?.chargebox_id ?? null;

  return {
    id: task._id,
    station_id: task.station_id,
    station_name: stationName,
    cabinet_id: task.cabinet_id ?? null,
    charge_box_id: task.charge_box_id ?? null,
    // Explicit label for what's being worked on, so a form/list doesn't
    // have to infer "charger vs cabinet vs whole station" from which ID
    // field happens to be set.
    target_type: task.charge_box_id ? 'charge_box' : task.cabinet_id ? 'cabinet' : 'station',
    asset_label: assetLabel,
    location_label: assetLabel ? `${stationName ?? '?'} · ${assetLabel}` : stationName,
    title: task.title,
    description: task.description ?? null,
    images: task.images ?? [],
    type: task.type,
    assigned_to: task.assigned_to,
    due_date: task.due_date,
    priority: task.priority,
    status: task.status,
    is_overdue: task.status !== 'completed' && task.due_date < new Date(),
    completed_at: task.completed_at ?? null,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
  };
};

// Confirms cabinet_id/charge_box_id (if given) actually belong to station_id
// — otherwise a task could silently point at mismatched station/asset pairs.
const validateAssetBelongsToStation = async (stationId, cabinetId, chargeBoxId) => {
  if (cabinetId) {
    const cabinet = await Cabinet.findOne({ _id: cabinetId, station_id: stationId });
    if (!cabinet) throw new BadRequestError('cabinet_id does not belong to station_id');
  }
  if (chargeBoxId) {
    const chargeBox = await ChargeBox.findOne({ _id: chargeBoxId, station_id: stationId });
    if (!chargeBox) throw new BadRequestError('charge_box_id does not belong to station_id');
  }
};

// GET /maintenance/summary
const getMaintenanceSummary = async (req, res) => {
  const now = new Date();
  const weekFromNow = new Date(now.getTime() + 7 * 86400000);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);
  const sixtyDaysAgo = new Date(now.getTime() - 60 * 86400000);

  const [overdue, dueThisWeek, inProgress, completed30d, completedPrev30d] = await Promise.all([
    MaintenanceTask.countDocuments({ status: { $ne: 'completed' }, due_date: { $lt: now } }),
    MaintenanceTask.countDocuments({
      status: { $ne: 'completed' },
      due_date: { $gte: now, $lte: weekFromNow },
    }),
    MaintenanceTask.countDocuments({ status: 'in_progress' }),
    MaintenanceTask.countDocuments({ status: 'completed', completed_at: { $gte: thirtyDaysAgo } }),
    MaintenanceTask.countDocuments({
      status: 'completed',
      completed_at: { $gte: sixtyDaysAgo, $lt: thirtyDaysAgo },
    }),
  ]);

  return success(res, {
    overdue,
    due_this_week: dueThisWeek,
    in_progress: inProgress,
    completed_30d: completed30d,
    // overdue/due_this_week/in_progress are point-in-time gauges — there's no
    // stored history of what they were "last week", so a delta for them
    // would be fabricated, not computed. Only completed_30d has a real
    // historical fact (completed_at) to diff against the prior window.
    completed_30d_delta: completed30d - completedPrev30d,
  });
};

// GET /maintenance?status=all|overdue|upcoming|completed&type=&priority=&station_id=&assigned_to=&search=&page=&limit=
const listMaintenanceTasks = async (req, res) => {
  const {
    status = 'all',
    type,
    priority,
    station_id: stationId,
    assigned_to: assignedTo,
    search,
    page = 1,
    limit = 20,
  } = req.query;

  const now = new Date();
  const filter = {};

  if (status === 'overdue') {
    filter.status = { $ne: 'completed' };
    filter.due_date = { $lt: now };
  } else if (status === 'upcoming') {
    filter.status = { $ne: 'completed' };
    filter.due_date = { $gte: now };
  } else if (status === 'completed') {
    filter.status = 'completed';
  } else if (status !== 'all') {
    filter.status = status; // explicit scheduled|in_progress|completed
  }

  if (type) filter.type = type;
  if (priority) filter.priority = priority;
  // Aggregate's $match doesn't auto-cast strings against ObjectId paths the
  // way Mongoose's find()/countDocuments() do — cast explicitly, or every
  // station_id filter silently matches nothing despite a correct total
  // count (countDocuments casts fine; the aggregate() list doesn't).
  if (stationId && mongoose.Types.ObjectId.isValid(stationId)) {
    filter.station_id = new mongoose.Types.ObjectId(stationId);
  }
  if (assignedTo) filter.assigned_to = { $regex: assignedTo, $options: 'i' };
  if (search) filter.title = { $regex: search, $options: 'i' };

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 20;

  const [tasks, total] = await Promise.all([
    // "Sorted by urgency": unresolved tasks first (earliest due date —
    // i.e. most overdue — surfaces first), completed tasks trail behind
    // regardless of their due date. Plain .sort() can't express "completed
    // sinks to the bottom" as a rule distinct from due_date, hence the
    // aggregation.
    MaintenanceTask.aggregate([
      { $match: filter },
      { $addFields: { doneRank: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } } },
      { $sort: { doneRank: 1, due_date: 1 } },
      { $skip: (pageNum - 1) * limitNum },
      { $limit: limitNum },
    ]),
    MaintenanceTask.countDocuments(filter),
  ]);

  const maps = await buildLookupMaps(tasks);
  const data = tasks.map((t) => shapeTask(t, maps));

  return paginated(res, data, { page: pageNum, limit: limitNum, total });
};

// POST /maintenance
const createMaintenanceTask = async (req, res) => {
  const { station_id: stationId, cabinet_id: cabinetId, charge_box_id: chargeBoxId } = req.body;

  const station = await Station.findById(stationId);
  if (!station) throw new NotFoundError('Station not found');
  await validateAssetBelongsToStation(stationId, cabinetId, chargeBoxId);

  const task = await MaintenanceTask.create(req.body);
  const maps = await buildLookupMaps([task]);
  return created(res, shapeTask(task.toObject(), maps), 'Maintenance task created');
};

// GET /maintenance/:id
const getMaintenanceTask = async (req, res) => {
  const task = await MaintenanceTask.findById(req.params.id).lean();
  if (!task) throw new NotFoundError('Maintenance task not found');

  const maps = await buildLookupMaps([task]);
  return success(res, shapeTask(task, maps));
};

// PATCH /maintenance/:id
const updateMaintenanceTask = async (req, res) => {
  const existing = await MaintenanceTask.findById(req.params.id);
  if (!existing) throw new NotFoundError('Maintenance task not found');

  const stationId = req.body.station_id ?? existing.station_id;
  const cabinetId = req.body.cabinet_id !== undefined ? req.body.cabinet_id : existing.cabinet_id;
  const chargeBoxId = req.body.charge_box_id !== undefined
    ? req.body.charge_box_id
    : existing.charge_box_id;
  await validateAssetBelongsToStation(stationId, cabinetId, chargeBoxId);

  const updates = { ...req.body };
  // Marking completed stamps completed_at; moving off completed clears it.
  if (updates.status === 'completed') {
    updates.completed_at = new Date();
  } else if (updates.status && updates.status !== 'completed') {
    updates.completed_at = null;
  }

  const task = await MaintenanceTask.findByIdAndUpdate(req.params.id, updates, { new: true }).lean();

  // Completing the last open task on an asset reverts it out of
  // 'maintenance' status — see services/maintenanceLink.
  if (updates.status === 'completed') {
    await revertAssetStatusIfNoOpenTasks(task);
  }

  const maps = await buildLookupMaps([task]);
  return success(res, shapeTask(task, maps), 'Maintenance task updated');
};

// DELETE /maintenance/:id
const deleteMaintenanceTask = async (req, res) => {
  const task = await MaintenanceTask.findByIdAndDelete(req.params.id);
  if (!task) throw new NotFoundError('Maintenance task not found');
  return noContent(res);
};

module.exports = {
  getMaintenanceSummary,
  listMaintenanceTasks,
  createMaintenanceTask,
  getMaintenanceTask,
  updateMaintenanceTask,
  deleteMaintenanceTask,
};
