'use strict';

const mongoose = require('mongoose');
const { User } = require('../models/user');
const { seesAllStations } = require('../models/permissions');
const { NotFoundError } = require('../utils/errors');

// Station-level access control for the /stations router.
//
// req.stationScope is null for an unrestricted caller (the '*' wildcard, i.e.
// the seeded Admin role) and otherwise the array of Station _ids assigned to
// them via POST /stations/:id/admins. Unlike permissions, the assignment is
// read from Mongo on every request rather than embedded in the JWT, so
// assigning or unassigning a station takes effect immediately instead of at
// the user's next login.
//
// stations.view_all lifts the restriction the same way: every station, and
// whatever their other station permissions allow on each of them.
const loadStationScope = async (req, res, next) => {
  if (seesAllStations(req.user?.permissions ?? [])) {
    req.stationScope = null;
    return next();
  }

  const user = await User.findById(req.user.id).select('station_ids').lean();
  req.stationScope = user?.station_ids ?? [];
  return next();
};

const canAccessStation = (req, stationId) =>
  req.stationScope === null || req.stationScope.some((id) => String(id) === String(stationId));

// Mongo filter fragment restricting a Station query to the caller's scope.
const stationScopeFilter = (req) => (req.stationScope === null ? {} : { _id: { $in: req.stationScope } });

// router.param handler for ':id' — every /stations/:id/... route passes
// through here. A station outside the caller's scope is reported as not found
// rather than forbidden, so a scoped user can't probe which ids exist.
const guardStationParam = (req, res, next, id) => {
  if (mongoose.Types.ObjectId.isValid(id) && !canAccessStation(req, id)) {
    throw new NotFoundError('Station not found');
  }
  return next();
};

module.exports = { loadStationScope, canAccessStation, stationScopeFilter, guardStationParam };
