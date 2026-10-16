'use strict';

const { success, paginated } = require('../../utils/response');
const { FleetAsset } = require('../../models/fleet');
const { NotFoundError, ConflictError } = require('../../utils/errors');
const { callAggregatorRaw, callAggregator, callAggregatorPost } = require('../../utils/aggregatorClient');

// GET /trackers/summary
// Fleet Assets summary stats — purely tracker-level, no vehicle-type split:
// total tracker count and live status buckets (moving/idle/offline/immobilized).
// immobilized reflects the last engineStop/engineResume command we issued via
// postImmobilize/postResume, not a confirmed physical relay state.
const getTrackerSummary = async (req, res) => {
  const d = await callAggregator('tracker-stats', {});

  return success(res, {
    total_assets: d.total_assets ?? 0,
    moving: d.moving ?? 0,
    idle: d.idle ?? 0,
    offline: d.offline ?? 0,
    immobilized: d.immobilized ?? 0,
  });
};

// Derives a single status label from what we actually have: locked (last
// engineStop/engineResume command issued — see postImmobilize/postResume),
// online/offline/unknown, and motion. No "charging" — that needs a
// tracker<->charge-session link we don't have.
const deriveStatus = (t) => {
  if (t.locked) return 'immobilized';
  if (t.status !== 'online') return 'offline';
  return t.motion ? 'moving' : 'idle';
};

// GET /trackers?search=&status=&fleet_id=
// All Assets table — tracker-level data merged with Fleet Asset Module
// metadata (custom name, driver, vehicle, fleet). asset_type and geofence
// stay null: no data source exists for either.
const listTrackers = async (req, res) => {
  const { search, status: statusFilter, fleet_id: fleetIdFilter } = req.query;

  const d = await callAggregator('trackers', {});
  const rawTrackers = d.trackers ?? [];
  const assetIds = rawTrackers.map((t) => t.device_id).filter(Boolean);

  const metaDocs = await FleetAsset.find({ asset_id: { $in: assetIds } })
    .populate('fleet_id', 'name')
    .lean();
  const metaByAssetId = Object.fromEntries(metaDocs.map((m) => [m.asset_id, m]));

  let trackers = rawTrackers.map((t) => {
    const assetId = t.device_id ?? null;
    const meta = assetId ? metaByAssetId[assetId] : null;
    return {
      asset_id: assetId,
      asset_name: t.device_name ?? null,
      asset_type: null,
      status: deriveStatus(t),
      battery: t.battery_level ?? null,
      location:
        t.latitude != null && t.longitude != null
          ? { latitude: t.latitude, longitude: t.longitude }
          : null,
      last_seen: t.last_seen ?? null,
      geofence: null,
      custom_name: meta?.asset_name ?? null,
      driver: meta?.driver_name ?? null,
      vehicle_name: meta?.vehicle_name ?? null,
      internal_asset_id: meta?.internal_asset_id ?? null,
      fleet_id: meta?.fleet_id?._id?.toString() ?? null,
      fleet_name: meta?.fleet_id?.name ?? null,
      maintenance_flagged: meta?.maintenance_flagged ?? false,
      maintenance_note: meta?.maintenance_note ?? null,
    };
  });

  if (statusFilter) trackers = trackers.filter((t) => t.status === statusFilter);
  if (fleetIdFilter) trackers = trackers.filter((t) => t.fleet_id === fleetIdFilter);
  if (search) {
    const term = search.toLowerCase();
    trackers = trackers.filter((t) => [t.asset_name, t.custom_name, t.driver, t.vehicle_name, t.internal_asset_id]
      .some((f) => f && f.toLowerCase().includes(term)));
  }

  return success(res, { trackers, total: trackers.length });
};

// Always-current header for one tracker — status, location, battery,
// last-seen, plus Fleet Asset Module metadata (fleet, driver, vehicle,
// custom name). Merged into getTrackerHistory's response so there's one
// asset-details endpoint instead of a separate detail + history call.
// asset_type, vehicle model, and geofence/zone stay null: no data source
// exists for any of them yet. owner stays null too — there is no
// user/owner-of-asset concept anywhere in the system yet.
const buildAssetDetail = async (deviceId, t) => {
  const assetId = t.device_id ?? deviceId;
  const meta = await FleetAsset.findOne({ asset_id: assetId }).populate('fleet_id', 'name type').lean();
  const fleet = meta?.fleet_id
    ? { id: meta.fleet_id._id.toString(), name: meta.fleet_id.name, type: meta.fleet_id.type }
    : null;

  return {
    asset_id: t.device_id ?? null,
    asset_name: t.device_name ?? null,
    asset_type: null,
    status: deriveStatus(t),
    battery: t.battery_level ?? null,
    location:
      t.latitude != null && t.longitude != null
        ? { latitude: t.latitude, longitude: t.longitude }
        : null,
    last_seen: t.last_seen ?? null,
    geofence: null,
    driver: meta?.driver_name ?? null,
    vehicle_model: null,
    custom_name: meta?.asset_name ?? null,
    vehicle_name: meta?.vehicle_name ?? null,
    internal_asset_id: meta?.internal_asset_id ?? null,
    fleet_id: fleet?.id ?? null,
    fleet_name: fleet?.name ?? null,
    fleet,
    maintenance_flagged: meta?.maintenance_flagged ?? false,
    maintenance_note: meta?.maintenance_note ?? null,
    owner: null,
  };
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /trackers/by-name/:name
// One tracker looked up by name (e.g. EPE-307K) instead of its device id —
// an exact, case-insensitive match against either the tracker-reported name
// or the custom name set in the Fleet Asset module. A tracker belongs to at
// most one fleet (FleetAsset.fleet_id is a single ref), so `fleet` is one
// object or null. A name shared by several trackers is refused with 409
// rather than answered with whichever came first.
const getTrackerByName = async (req, res) => {
  const name = req.params.name.trim();
  const lowered = name.toLowerCase();

  const [d, renamed] = await Promise.all([
    callAggregator('trackers', {}),
    FleetAsset.find({ asset_name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' } })
      .select('asset_id')
      .lean(),
  ]);
  const renamedIds = new Set(renamed.map((m) => m.asset_id));

  const matches = (d.trackers ?? []).filter((t) => t.device_id
    && ((t.device_name ?? '').toLowerCase() === lowered || renamedIds.has(t.device_id)));

  if (!matches.length) throw new NotFoundError(`No tracker named ${name}`);
  if (matches.length > 1) {
    const ids = matches.map((t) => t.device_id).join(', ');
    throw new ConflictError(`${matches.length} trackers are named ${name} (asset ids: ${ids})`);
  }

  return success(res, await buildAssetDetail(matches[0].device_id, matches[0]));
};

// PATCH /trackers/:id
// Edit Asset Details — updates only the Fleet Asset Module's own metadata for
// this asset_id (custom name, driver, vehicle name, internal ID, and the
// "Flag for Maintenance" remote action: maintenance_flagged/maintenance_note
// — app-level bookkeeping, not a device command). The original
// tracker-reported name/data is never touched here; it always comes live from
// the aggregator. Upserts because an asset may not have a FleetAsset doc yet
// (never assigned or edited before).
const updateTrackerAsset = async (req, res) => {
  const updates = {};
  for (const [key, value] of Object.entries(req.body)) {
    updates[key] = value === '' ? null : value;
  }

  const doc = await FleetAsset.findOneAndUpdate(
    { asset_id: req.params.id },
    { $set: updates },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  return success(res, doc, 'Asset details updated');
};

// POST /trackers/:id/immobilize
// Remote Actions: "Immobilize Engine" — sends Traccar's real engineStop
// command (confirmed supported against this fleet's actual devices via
// Traccar's own /api/commands/types, not assumed). The aggregator refuses
// outright (a 409, surfaced by callAggregatorPost as an error) if the asset
// is currently moving, or if it isn't confirmed online right now — the
// latter used to be silently queued and reported as success, which meant an
// engine-stop could sit in Traccar's queue and auto-deliver later with no
// re-check of whether the vehicle was moving by then. It's refused instead
// so "success" here only ever means the command was actually delivered live.
const postImmobilize = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/immobilize`);
  return success(res, r.data ?? r, 'Immobilize command delivered');
};

// POST /trackers/:id/resume
// Reverses postImmobilize via Traccar's engineResume command. Unlike
// immobilize, this isn't motion-guarded (resuming isn't the hazardous
// direction), so it can still legitimately queue if the device isn't
// confirmed online right now — "queued" in the response tells you whether
// that happened, since a queued command hasn't actually reached the vehicle yet.
const postResume = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/resume`);
  const data = r.data ?? r;
  const message = data.queued
    ? 'Resume command queued — device is not currently connected; it will apply once it reconnects'
    : 'Resume command delivered';
  return success(res, data, message);
};

// POST /trackers/:id/output — { state: "on"|"off", index? }
// Remote Actions: "Output Control" — toggles a relay/auxiliary output via
// Traccar's outputControl command. Since we don't know what's physically
// wired to a given output on any given vehicle, the aggregator applies the
// same guards as postImmobilize (refuses if moving or not confirmed online).
const postOutputControl = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/output`, req.body);
  return success(res, r.data ?? r, 'Output control command delivered');
};

// POST /trackers/:id/position-request
// Remote Actions: "Position Request" — forces an immediate position fetch
// (Traccar's positionSingle) instead of waiting for the device's next
// scheduled report.
const postPositionRequest = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/position-request`);
  return success(res, r.data ?? r, 'Position request command sent');
};

// POST /trackers/:id/odometer — { value_km }
// Remote Actions: "Set/Reset Odometer" — sends Traccar's setOdometer
// command. Reset is just value_km: 0; there's no separate reset endpoint.
const postOdometer = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/odometer`, req.body);
  return success(res, r.data ?? r, 'Odometer command sent');
};

// POST /trackers/:id/alarm/arm
const postAlarmArm = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/alarm/arm`);
  return success(res, r.data ?? r, 'Alarm arm command sent');
};

// POST /trackers/:id/alarm/disarm
// Also serves "silence" — Traccar has no distinct silence command, disarm
// is the real one.
const postAlarmDisarm = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/alarm/disarm`);
  return success(res, r.data ?? r, 'Alarm disarm command sent');
};

// POST /trackers/:id/voice-monitoring
// Remote Actions: "Voice Monitoring" — Traccar's voiceMonitoring command.
// Unverified against this fleet's actual device models: two-way audio is
// unusual for plain GPS trackers, so expect this to fail on hardware that
// doesn't implement it until a supporting device model is confirmed.
const postVoiceMonitoring = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/voice-monitoring`);
  return success(res, r.data ?? r, 'Voice monitoring command sent');
};

// POST /trackers/:id/commands/custom — { data }
// Remote Actions: "Custom Command" — raw passthrough scoped to Traccar's
// "custom" command type only, not an arbitrary-type passthrough (that would
// expose dangerous types like rebootDevice/powerOff unfiltered).
const postCustomCommand = async (req, res) => {
  const r = await callAggregatorPost(`trackers/${req.params.id}/commands/custom`, req.body);
  return success(res, r.data ?? r, 'Custom command sent');
};

// The always-current asset header (see buildAssetDetail) plus everything the
// period selector affects: distance travelled, trip count, and a position
// trace for the map. No online/offline/alarm log here — that's covered by
// /trackers/:id/timeline. No utilization % or charging-station usage — see
// the aggregator's store.TrackerHistory for why those aren't included.
// trip_count comes from the trips endpoint's pagination total (fetched with
// limit=1 — only the count is needed here, not the trip list itself; use
// /trackers/:id/trips for that). Shared by getTrackerHistory and
// getTrackerReport so the report doesn't duplicate this assembly.
const buildHistoryPayload = async (deviceId, period) => {
  const [t, h, tripsResp] = await Promise.all([
    callAggregator(`trackers/${deviceId}`, {}),
    callAggregator(`trackers/${deviceId}/history`, { period }),
    callAggregatorRaw(`trackers/${deviceId}/trips`, { period, page: 1, limit: 1 }),
  ]);
  const asset = await buildAssetDetail(deviceId, t);

  return {
    ...asset,
    device_id: h.device_id ?? deviceId,
    period,
    since: h.since ?? null,
    until: h.until ?? null,
    distance_km: h.distance_km ?? 0,
    trip_count: tripsResp.meta?.total ?? 0,
    trace: h.trace ?? [],
    trace_truncated: h.trace_truncated ?? false,
  };
};

// GET /trackers/:id/history?period=today|7d|30d
const getTrackerHistory = async (req, res) => {
  const { period = 'today' } = req.query;
  return success(res, await buildHistoryPayload(req.params.id, period));
};

// Shapes one raw aggregator stop (a pause within a trip — motion stopped for
// at least 5 minutes while ignition stayed on) into the API's shape.
const shapeStop = (stop) => ({
  start_time: stop.start_time ?? null,
  end_time: stop.end_time ?? null,
  location: { latitude: stop.latitude, longitude: stop.longitude },
  duration_seconds: stop.duration_seconds ?? 0,
  status: stop.status ?? null, // "completed" | "in_progress"
});

// Shapes one raw aggregator trip into the API's trip shape. No route names
// ("Ojota -> Yaba") — that needs reverse geocoding, a separate integration we
// don't have; callers get raw start/end coordinates instead. No energy/kWh —
// none of these Teltonika units report a fuel-level or CAN/OBD SOC attribute,
// checked against real fleet telemetry.
const shapeTrip = (trip) => ({
  start_time: trip.start_time ?? null,
  end_time: trip.end_time ?? null,
  start_location: { latitude: trip.start_latitude, longitude: trip.start_longitude },
  end_location:
    trip.end_latitude != null && trip.end_longitude != null
      ? { latitude: trip.end_latitude, longitude: trip.end_longitude }
      : null,
  distance_km: trip.distance_km ?? 0,
  duration_seconds: trip.duration_seconds ?? 0,
  status: trip.status ?? null, // "completed" | "in_progress" | "closed_incomplete"
  closed_reason: trip.closed_reason ?? null, // "ignition_off" | "signal_gap"
  possibly_truncated_start: trip.possibly_truncated_start ?? false,
  stops: (trip.stops ?? []).map(shapeStop),
});

// GET /trackers/:id/trips?period=today|7d|30d&page=&limit=
// Derived trips for one tracker — ignition-based segmentation with a grace
// period on ignition-off (a driver killing the engine in traffic isn't a trip
// end) and a signal-gap force-close (a device going dark isn't "still driving").
// Paginated — a 30d window can add up across many trips.
const getTrackerTrips = async (req, res) => {
  const { period = 'today', page, limit } = req.query;
  const r = await callAggregatorRaw(`trackers/${req.params.id}/trips`, { period, page, limit });
  const t = r.data ?? {};

  return paginated(
    res,
    {
      device_id: t.device_id ?? req.params.id,
      period,
      since: t.since ?? null,
      until: t.until ?? null,
      trips: (t.trips ?? []).map(shapeTrip),
    },
    { page: r.meta?.page ?? 1, limit: r.meta?.limit ?? 20, total: r.meta?.total ?? 0 }
  );
};

// GET /trackers/trips?period=today|7d|30d&asset_id=&page=&limit=
// Fleet-wide Trip History — same derivation as getTrackerTrips, merged across
// every tracker and sorted most-recent-first. Each trip is tagged with which
// asset it belongs to. asset_id accepts one or more comma-separated asset IDs
// to restrict the view to a subset of assets — forwarded to the aggregator as
// device_ids so filtering happens before pagination, not after (pagination is
// in-memory over the full result set on the aggregator side).
// Paginated for the same reason as getTrackerTrips.
const getFleetTrips = async (req, res) => {
  const { period = 'today', asset_id: assetId, page, limit } = req.query;
  const r = await callAggregatorRaw('tracker-trips', { period, device_ids: assetId, page, limit });
  const t = r.data ?? {};

  const trips = (t.trips ?? []).map((trip) => ({
    asset_id: trip.device_id ?? null,
    asset_name: trip.device_name ?? null,
    ...shapeTrip(trip),
  }));

  return paginated(
    res,
    { period, since: t.since ?? null, until: t.until ?? null, trips },
    { page: r.meta?.page ?? 1, limit: r.meta?.limit ?? 20, total: r.meta?.total ?? 0 }
  );
};

// Shapes one raw aggregator timeline entry. Shared by getTrackerTimeline and
// getTrackerReport.
const shapeTimelineEntry = (e) => ({
  type: e.type ?? null, // "trip_started" | "stop_started" | "stop_ended" | "trip_completed" | "online" | "offline" | "alarm"
  timestamp: e.timestamp ?? null,
  message: e.message ?? null,
  location:
    e.latitude != null && e.longitude != null
      ? { latitude: e.latitude, longitude: e.longitude }
      : null,
  distance_km: e.distance_km ?? null, // trip_started (0) and trip_completed only
  duration_seconds: e.duration_seconds ?? null, // trip_started/stop_started (0), stop_ended, trip_completed
  status: e.status ?? null, // trip_started/stop_started: "in_progress"; stop_ended/trip_completed: "completed" | "in_progress" | "closed_incomplete"
});

// GET /trackers/:id/timeline?period=today|7d|30d&page=&limit=
// Merged activity feed for one tracker — trip start/end markers interleaved
// with online/offline/alarm events, newest first. No "shift" start/end, no
// swap stops, no driver names, no named locations — none of that data exists
// anywhere in the system. See the aggregator's store.GetTrackerTimeline for
// the full breakdown of what's real vs not.
const getTrackerTimeline = async (req, res) => {
  const { period = 'today', page, limit } = req.query;
  const r = await callAggregatorRaw(`trackers/${req.params.id}/timeline`, { period, page, limit });
  const t = r.data ?? {};

  return paginated(
    res,
    {
      device_id: t.device_id ?? req.params.id,
      period,
      since: t.since ?? null,
      until: t.until ?? null,
      entries: (t.entries ?? []).map(shapeTimelineEntry),
    },
    { page: r.meta?.page ?? 1, limit: r.meta?.limit ?? 20, total: r.meta?.total ?? 0 }
  );
};

// A report is a complete period export, not paginated browsing — but still
// capped so a pathological period (e.g. a device stuck cycling trips) can't
// return an unbounded payload. *_truncated below says so explicitly rather
// than silently dropping data.
const REPORT_MAX_ITEMS = 1000;

// GET /trackers/:id/report?period=today|7d|30d
// Remote Actions: "Download Full Report" — one consolidated export: the asset
// header + period stats (buildHistoryPayload), the full trip list, and the
// full activity timeline for the period, instead of three separate paginated
// calls. Building the file itself (PDF/CSV) is left to the frontend; this
// just assembles the real data behind it.
const getTrackerReport = async (req, res) => {
  const { period = 'today' } = req.query;
  const deviceId = req.params.id;

  const [history, tripsR, timelineR] = await Promise.all([
    buildHistoryPayload(deviceId, period),
    callAggregatorRaw(`trackers/${deviceId}/trips`, { period, page: 1, limit: REPORT_MAX_ITEMS }),
    callAggregatorRaw(`trackers/${deviceId}/timeline`, { period, page: 1, limit: REPORT_MAX_ITEMS }),
  ]);
  const trips = (tripsR.data?.trips ?? []).map(shapeTrip);
  const timeline = (timelineR.data?.entries ?? []).map(shapeTimelineEntry);

  return success(res, {
    ...history,
    trips,
    trips_truncated: (tripsR.meta?.total ?? 0) > trips.length,
    timeline,
    timeline_truncated: (timelineR.meta?.total ?? 0) > timeline.length,
  });
};

module.exports = {
  getTrackerSummary,
  listTrackers,
  getTrackerByName,
  updateTrackerAsset,
  postImmobilize,
  postResume,
  postOutputControl,
  postPositionRequest,
  postOdometer,
  postAlarmArm,
  postAlarmDisarm,
  postVoiceMonitoring,
  postCustomCommand,
  getTrackerHistory,
  getTrackerReport,
  getTrackerTrips,
  getFleetTrips,
  getTrackerTimeline,
};
