'use strict';

const Joi = require('joi');

const { Station } = require('../../models/station');
const { stationIdsWithTypes, typesByStation } = require('../../models/chargerType');
const { toLocation } = require('../public/serializers');
const { success } = require('../../utils/response');
const { StationAvailability, toPlain } = require('../../models/stationAvailability');

// GET /stations/public — no login. Published stations and the charger types
// each one offers, for station finders and the Priority Charge site.
//
// Only published stations (published not false), the same rule as the partner API
// (/api/public/v1): test rigs and sites that are not open to the public never
// appear. Only fields that are safe to show anyone are returned.

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const publicStationsQuery = Joi.object({
  // Charger type ids or names, comma-separated ("CCS2,Type 2"); stations
  // offering ANY of them.
  charger_type: Joi.string().trim().max(500),
  type: Joi.string().valid('swap', 'charge'),
  status: Joi.string().valid('active', 'inactive', 'maintenance'),
  state: Joi.string().trim().max(100),
  search: Joi.string().trim().max(100).allow(''),
  // true: only stations switched on for Priority Charge (what the Priority
  // Charge service asks for); false: only those that aren't.
  priority_charging: Joi.boolean(),
});

const listPublicStations = async (req, res) => {
  const {
    charger_type: chargerType, type, status, state, search,
    priority_charging: priorityCharging,
  } = req.query;

  // $ne: false, not true: stations created before the flag existed have no
  // published field and are public, as in the partner API's
  // publicStationFilter.
  const filter = { published: { $ne: false } };
  if (type) filter.type = type;
  if (status) filter.status = status;
  // Missing field counts as off, as for published above.
  if (priorityCharging === true) filter.priority_charging = true;
  if (priorityCharging === false) filter.priority_charging = { $ne: true };
  if (state) filter['location.state'] = new RegExp(`^${escapeRegex(state)}$`, 'i');
  if (search) {
    const re = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: re }, { 'location.address': re }, { 'location.lga': re }];
  }
  if (chargerType) filter._id = { $in: await stationIdsWithTypes(chargerType) };

  const stations = await Station.find(filter).sort({ name: 1 }).lean();
  const ids = stations.map((s) => s._id);
  const [byStation, hours] = await Promise.all([
    typesByStation(ids),
    StationAvailability.find({ station_id: { $in: ids } }).lean(),
  ]);
  const hoursByStation = Object.fromEntries(hours.map((h) => [String(h.station_id), h]));
  // Exceptions only from today on; past holidays are of no use to a booking.
  const today = new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);
  const availabilityOf = (s) => {
    const a = toPlain(hoursByStation[String(s._id)]);
    // Who last edited the hours is staff information, not for the public.
    delete a.updated_by;
    return { ...a, exceptions: a.exceptions.filter((e) => e.date >= today) };
  };

  return success(
    res,
    stations.map((s) => ({
      _id: s._id,
      station_id: s.station_id,
      name: s.name,
      type: s.type,
      status: s.status,
      priority_charging: s.priority_charging === true,
      location: toLocation(s.location),
      charger_types: byStation[String(s._id)] ?? [],
      // Priority Charge opening hours, slot length and upcoming exceptions.
      availability: availabilityOf(s),
    })),
  );
};

module.exports = { listPublicStations, publicStationsQuery };
