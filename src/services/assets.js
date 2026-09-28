'use strict';

const { Station } = require('../models/station');
const { Fleet, FleetAsset } = require('../models/fleet');
const { fetchAllTrackers } = require('./trackerFeed');

// Canonical asset types the dashboard understands.
//
//   three_wheeler    real vehicles in a Fleet of type 'tricycle'
//   four_wheeler     real vehicles in a Fleet of type 'four_wheeler'
//   swap_station     the site holding one or more swap cabinets
//   charging_station the site holding one or more chargers
//
// three_wheeler/four_wheeler come from the Fleet Asset module
// (models/fleet.js): a tracker-backed FleetAsset counts as one once it's
// assigned to a fleet of the matching type. Fleet type 'battery', and any
// FleetAsset never assigned to a fleet, are excluded entirely — this
// dashboard only knows a vehicle's class once it's in a mapped fleet, and
// batteries aren't in scope here. Position/status for these two come live
// from the asset's GPS tracker (see loadVehicleAssets/trackerFeed.js), not
// from a station.
//
// swap_station/charging_station are unchanged: they're the site itself,
// keyed off the Station model — a site with eight cabinets is still one
// swap_station record, distinct from (and not double-counting) its devices.
const ASSET_TYPES = [
  'three_wheeler',
  'four_wheeler',
  'swap_station',
  'charging_station',
];

// Canonical status buckets, shared across every asset type even though each
// derives them from completely different signals (see below).
const ASSET_STATUSES = ['active', 'idle', 'offline', 'maintenance'];

// Hardware status, for sites. None of them have a motion concept, so none
// are ever "idle" — mapping inactive to offline keeps one status vocabulary
// across the whole map rather than forcing callers to special-case
// hardware-only values.
const deriveHardwareStatus = (doc) => {
  if (doc.status === 'maintenance') return 'maintenance';
  if (doc.status === 'inactive') return 'offline';
  return 'active';
};

const hasCoordinates = (lat, lon) =>
  typeof lat === 'number' && typeof lon === 'number' && (lat !== 0 || lon !== 0);

// Builds a lookup of station id -> site record, so devices can inherit the
// coordinates and address of the site they're installed at.
const loadStationIndex = async () => {
  const stations = await Station.find({}).lean();
  return new Map(stations.map((s) => [s._id.toString(), s]));
};

// Fleet.type -> dashboard asset_type. No 'battery' entry on purpose:
// battery-fleet assets are excluded from this dashboard entirely (for now).
const FLEET_TYPE_TO_ASSET_TYPE = { tricycle: 'three_wheeler', four_wheeler: 'four_wheeler' };

// Raw tracker status -> dashboard ASSET_STATUSES. No new bucket added:
// immobilized (a remotely locked engine) is the closest existing meaning to
// "maintenance" — a vehicle that isn't in service right now.
const TRACKER_STATUS_TO_ASSET_STATUS = {
  moving: 'active',
  idle: 'idle',
  offline: 'offline',
  immobilized: 'maintenance',
};

// loadVehicleAssets returns real vehicles — three_wheelers (tricycle-fleet
// assets) and four_wheelers (four_wheeler-fleet assets) — replacing the old
// swap-cabinet/charger hardware counts under the same asset_type labels.
//
// A FleetAsset only becomes a dashboard vehicle once it's in a mapped fleet:
// fleet_id === null (never assigned) and fleet_id pointing at a 'battery'
// fleet are both excluded.
//
// Position and live status come from the asset's GPS tracker, not a
// station. One Fleet.find, one FleetAsset.find and one fetchAllTrackers()
// call are made regardless of fleet size, then joined in memory — avoids
// N+1 queries and N aggregator calls.
const loadVehicleAssets = async () => {
  const [fleets, fleetAssets, trackers] = await Promise.all([
    Fleet.find({}).lean(),
    FleetAsset.find({ fleet_id: { $ne: null } }).lean(),
    // A down aggregator shouldn't 500 the whole dashboard — vehicles just
    // fall back to no live position/status, same as loadRecentAlerts'
    // degrade-to-empty pattern in dashboard/controller.js.
    fetchAllTrackers().catch(() => []),
  ]);

  const fleetById = new Map(fleets.map((f) => [f._id.toString(), f]));
  const trackerByAssetId = new Map(
    trackers.filter((t) => t.asset_id).map((t) => [t.asset_id, t]));

  const out = [];
  for (const fa of fleetAssets) {
    const fleet = fleetById.get(fa.fleet_id.toString());
    const assetType = fleet && FLEET_TYPE_TO_ASSET_TYPE[fleet.type];
    if (!assetType) continue; // battery fleet, or a dangling fleet ref

    const tracker = trackerByAssetId.get(fa.asset_id);
    // No tracker match (never reported, or the aggregator call failed)
    // behaves like a cabinet/charger without a station used to: no
    // position, and "offline" is the only honest status with no live signal.
    const status = tracker
      ? (TRACKER_STATUS_TO_ASSET_STATUS[tracker.status] ?? 'offline')
      : 'offline';

    out.push({
      asset_id: fa.asset_id,
      asset_type: assetType,
      // Prefer the fleet-set custom name; fall back to the tracker's own name.
      name: fa.asset_name ?? tracker?.asset_name ?? null,
      status,
      latitude: tracker?.location?.latitude ?? null,
      longitude: tracker?.location?.longitude ?? null,
      has_position: hasCoordinates(tracker?.location?.latitude, tracker?.location?.longitude),
      last_seen: tracker?.last_seen ?? null,
      fleet_id: fleet._id.toString(),
      fleet_name: fleet.name,
      driver_name: fa.driver_name ?? null,
      vehicle_name: fa.vehicle_name ?? null,
      battery: tracker?.battery ?? null,
    });
  }
  return out;
};

// loadSites returns the physical locations themselves, split by what they
// host. Distinct records from the devices above, so counting both is not
// double counting.
const loadSites = (stationIndex) =>
  [...stationIndex.values()].map((s) => ({
    asset_id: s.station_id,
    asset_type: s.type === 'charge' ? 'charging_station' : 'swap_station',
    name: s.name,
    status: deriveHardwareStatus(s),
    latitude: s.location?.latitude ?? null,
    longitude: s.location?.longitude ?? null,
    has_position: hasCoordinates(s.location?.latitude, s.location?.longitude),
    last_seen: s.updatedAt ?? null,
    address: s.location?.address ?? null,
    state: s.location?.state ?? null,
    lga: s.location?.lga ?? null,
  }));

// loadAllAssets returns every asset type as one uniform list: real vehicles
// (three_wheeler/four_wheeler, from the Fleet Asset module) plus sites
// (swap_station/charging_station, from Station).
const loadAllAssets = async () => {
  const [vehicles, stationIndex] = await Promise.all([
    loadVehicleAssets(),
    loadStationIndex(),
  ]);

  return [...vehicles, ...loadSites(stationIndex)];
};

// applyFilters narrows a loaded asset list. Every filter is optional and
// they compose.
//
// Null means "filter absent"; an empty array means "filter supplied but no
// value in it was recognised" and correctly matches nothing. Testing
// `.length` here instead would collapse the second case into the first and
// silently return the whole fleet for a typo'd filter.
const applyFilters = (assets, { assetTypes, statuses, search }) => {
  let out = assets;

  if (assetTypes !== null && assetTypes !== undefined) {
    const wanted = new Set(assetTypes);
    out = out.filter((a) => wanted.has(a.asset_type));
  }

  if (statuses !== null && statuses !== undefined) {
    const wanted = new Set(statuses);
    out = out.filter((a) => wanted.has(a.status));
  }

  if (search) {
    const q = search.trim().toLowerCase();
    if (q) {
      out = out.filter((a) =>
        [a.asset_id, a.name, a.station_name, a.address, a.state]
          .some((v) => typeof v === 'string' && v.toLowerCase().includes(q)));
    }
  }

  return out;
};

// countBy tallies a list into a fixed set of keys, so a bucket with no
// members reports 0 rather than being absent from the response.
const countBy = (assets, field, keys) => {
  const counts = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const a of assets) {
    if (a[field] in counts) counts[a[field]] += 1;
  }
  return counts;
};

// withPercentages turns a counts object into the shape the donut charts
// need. Percentages are of the supplied total, rounded to one decimal.
const withPercentages = (counts, total) =>
  Object.entries(counts).map(([key, count]) => ({
    key,
    count,
    percentage: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
  }));

module.exports = {
  ASSET_TYPES,
  ASSET_STATUSES,
  loadAllAssets,
  applyFilters,
  countBy,
  withPercentages,
};
