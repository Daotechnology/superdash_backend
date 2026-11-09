'use strict';

const { Notification } = require('../../models/notification');
const { NotFoundError } = require('../../utils/errors');
const { paginated, success } = require('../../utils/response');

// GET /notifications?unread_only=&page=&limit=
const listNotifications = async (req, res) => {
  const unreadOnly = req.query.unread_only === 'true';
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 20;
  const filter = unreadOnly ? { read: false } : {};
  // Station-scoped users only see station notifications for their stations;
  // notifications with no station (geofence breaches) are shown to all.
  if (req.stationScope !== null && req.stationScope !== undefined) {
    filter.$or = [{ station_id: null }, { station_id: { $in: req.stationScope } }];
  }

  const [total, notifications] = await Promise.all([
    Notification.countDocuments(filter),
    Notification.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
  ]);

  return paginated(res, notifications, { page, limit, total });
};

// PATCH /notifications/:id/read
const markNotificationRead = async (req, res) => {
  const notification = await Notification.findByIdAndUpdate(
    req.params.id,
    { read: true },
    { new: true },
  );
  if (!notification) throw new NotFoundError('Notification not found');
  return success(res, notification, 'Notification marked as read');
};

module.exports = { listNotifications, markNotificationRead };
