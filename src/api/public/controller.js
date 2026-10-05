'use strict';

const crypto = require('crypto');
const { Station, Cabinet, ChargeBox } = require('../../models/station');
const { SCOPES } = require('../../models/apiClient');
const { NotFoundError } = require('../../utils/errors');
const serialize = require('./serializers');
const live = require('./availability');

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

// ─────────────────────────────────────────────────────────────────────────────
// Response envelope.
//
// Every response — success or failure — carries the same top-level shape, so a
// partner writes one parser. `meta.generated_at` is the moment we answered, not
// the moment the data was true; per-resource `last_seen_at` carries that, and
// conflating the two would let a partner cache live availability as though it
// were fresh forever.
// ─────────────────────────────────────────────────────────────────────────────
const ok = (req, res, data, meta = {}) => res.json({
  success: true,
  data,
  meta: { request_id: req.requestId, generated_at: new Date().toISOString(), ...meta },
});

/**
 * Paging.
 *
 * Page/limit rather than cursors: the estate is small, the natural orderings
 * are stable, and a cursor scheme no one needs is a cursor scheme everyone has
 * to learn. If a collection here ever grows past the point where offset paging
 * is sound, that is the moment to add cursors — as a new parameter alongside
 * these, not as a breaking replacement.
 */
const paging = (req) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  return { page, limit, skip: (page - 1) * limit };
};

const pageMeta = ({ page, limit }, total) => ({
  page,
  limit,
  total,
  total_pages: Math.ceil(total / limit) || 0,
  has_more: page * limit < total,
});

/**
 * ETag + conditional GET.
 *
 * Partners poll availability. A strong ETag lets them poll as often as they
 * like and transfer nothing when nothing changed, which is cheaper for them
 * and for us than asking them to poll less. Computed over the response body,
 * so it is correct by construction rather than by remembering to update it.
 *
 * Returns true when it has already sent a 304 and the caller should stop.
 */
const withETag = (req, res, body) => {
  const etag = `"${crypto.createHash('sha1').update(JSON.stringify(body)).digest('base64url')}"`;
  res.set('ETag', etag);
  // Short, not zero: availability genuinely changes second to second, but a
  // few seconds of shared caching absorbs a thundering herd without a partner
  // ever seeing state they would act on differently.
  res.set('Cache-Control', 'public, max-age=10');

  if (req.get('if-none-match') === etag) {
    res.status(304).end();
    return true;
  }
  return false;
};

const sendCacheable = (req, res, data, meta) => {
  const body = {
    success: true,
    data,
    meta: { request_id: req.requestId, generated_at: new Date().toISOString(), ...meta },
  };
  // The request id and timestamp change every call and would defeat the ETag,
  // so the digest is taken over the payload that actually carries meaning.
  const etagBody = { data, meta: { ...meta, request_id: undefined, generated_at: undefined } };
  if (withETag(req, res, etagBody)) return undefined;
  return res.json(body);
};

// Only published stations are ever visible here. Applied in one place so no
// future endpoint can forget it and leak a test rig to a partner.
const publicStationFilter = (extra = {}) => ({ published: { $ne: false }, ...extra });

/**
 * Haversine distance in kilometres.
 *
 * Done in Node rather than with a Mongo geo query because `location` is a
 * plain lat/lng subdocument, not a GeoJSON point, and there is no 2dsphere
 * index to use. At eleven stations the difference is unmeasurable. If this
 * estate reaches the hundreds, the right fix is a GeoJSON field and a real
 * index — not a bigger loop.
 */
const distanceKm = (a, b) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.sqrt(h));
};

/**
 * Resolves live availability for a set of stations in bulk.
 *
 * Three upstream reads total regardless of how many stations are involved —
 * the device registry, every charger's connectors, every cabinet's slots —
 * rather than one lookup per station. The alternative degrades quadratically
 * with estate size and would make the list endpoint the first thing to fall
 * over.
 */
const loadAvailability = async (stations) => {
  const stationIds = stations.map((s) => s._id);

  const [chargeBoxes, cabinets] = await Promise.all([
    ChargeBox.find({ station_id: { $in: stationIds } }).lean(),
    Cabinet.find({ station_id: { $in: stationIds } }).lean(),
  ]);

  const [liveness, connectors, slots] = await Promise.all([
    live.getDeviceLiveness(),
    live.getConnectorState(chargeBoxes.map((b) => b.chargebox_id)),
    live.getSwapSlots(cabinets.map((c) => c.cabinet_id)),
  ]);

  const stationById = new Map(stations.map((s) => [String(s._id), s]));

  const chargersByStation = new Map();
  for (const box of chargeBoxes) {
    const key = String(box.station_id);
    const resolved = live.resolveCharger(
      box, connectors.get(box.chargebox_id), liveness.get(box.chargebox_id),
      stationById.get(key)?.status,
    );
    if (!chargersByStation.has(key)) chargersByStation.set(key, []);
    chargersByStation.get(key).push(serialize.charger(box, stationById.get(key), resolved));
  }

  const cabinetsByStation = new Map();
  for (const cab of cabinets) {
    const key = String(cab.station_id);
    const resolved = live.resolveCabinet(
      cab, slots.get(cab.cabinet_id), liveness.get(cab.cabinet_id),
      stationById.get(key)?.status,
    );
    if (!cabinetsByStation.has(key)) cabinetsByStation.set(key, []);
    cabinetsByStation.get(key).push(serialize.cabinet(cab, stationById.get(key), resolved));
  }

  return { chargersByStation, cabinetsByStation };
};

// ── GET /stations ────────────────────────────────────────────────────────────
const listStations = async (req, res) => {
  const {
    type, status, state, near, radius_km: radiusKm, include,
  } = req.query;
  const { page, limit, skip } = paging(req);
  const wantAvailability = String(include ?? '').split(',').includes('availability');

  const filter = publicStationFilter();
  if (type) filter.type = type;
  if (status) filter.status = status;
  if (state) filter['location.state'] = new RegExp(`^${String(state).trim()}$`, 'i');

  // Proximity search reads the whole (filtered) set, sorts by distance and
  // pages in memory — see distanceKm. Mutually exclusive with offset paging's
  // usual ordering, which is why distance_km is only present on these results.
  if (near) {
    const [lat, lng] = String(near).split(',').map(Number);
    const all = await Station.find(filter).sort({ station_id: 1 }).lean();
    const max = Number(radiusKm) || 50;
    const within = all
      .map((s) => {
        const coords = serialize.toLocation(s.location).coordinates;
        if (!coords) return null;
        return { doc: s, distance_km: Math.round(distanceKm({ latitude: lat, longitude: lng }, coords) * 10) / 10 };
      })
      .filter((x) => x && x.distance_km <= max)
      .sort((a, b) => a.distance_km - b.distance_km);

    const slice = within.slice(skip, skip + limit);
    const docs = slice.map((x) => x.doc);
    const { chargersByStation, cabinetsByStation } = wantAvailability
      ? await loadAvailability(docs)
      : { chargersByStation: new Map(), cabinetsByStation: new Map() };

    const data = slice.map(({ doc, distance_km: d }) => ({
      ...serialize.station(doc, {
        availability: wantAvailability
          ? serialize.stationAvailability({
            chargers: chargersByStation.get(String(doc._id)) ?? [],
            cabinets: cabinetsByStation.get(String(doc._id)) ?? [],
          })
          : null,
      }),
      distance_km: d,
    }));

    return sendCacheable(req, res, data, pageMeta({ page, limit }, within.length));
  }

  const [docs, total] = await Promise.all([
    Station.find(filter).sort({ station_id: 1 }).skip(skip).limit(limit).lean(),
    Station.countDocuments(filter),
  ]);

  const { chargersByStation, cabinetsByStation } = wantAvailability
    ? await loadAvailability(docs)
    : { chargersByStation: new Map(), cabinetsByStation: new Map() };

  const data = docs.map((doc) => serialize.station(doc, {
    availability: wantAvailability
      ? serialize.stationAvailability({
        chargers: chargersByStation.get(String(doc._id)) ?? [],
        cabinets: cabinetsByStation.get(String(doc._id)) ?? [],
      })
      : null,
  }));

  return sendCacheable(req, res, data, pageMeta({ page, limit }, total));
};

// Station lookup is case-insensitive and exact. Partners store our ids and
// will inevitably send them lowercased by some intermediate system; refusing
// those is pedantry, not correctness, because station_id is uppercase by
// definition in this model.
const findStation = async (id) => {
  const doc = await Station.findOne(publicStationFilter({
    station_id: new RegExp(`^${String(id).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
  })).lean();
  if (!doc) throw new NotFoundError(`No station with id "${id}".`);
  return doc;
};

// ── GET /stations/:id ────────────────────────────────────────────────────────
const getStation = async (req, res) => {
  const doc = await findStation(req.params.id);
  const { chargersByStation, cabinetsByStation } = await loadAvailability([doc]);
  const key = String(doc._id);
  const chargers = chargersByStation.get(key) ?? [];
  const cabinets = cabinetsByStation.get(key) ?? [];

  return sendCacheable(req, res, {
    ...serialize.station(doc, { availability: serialize.stationAvailability({ chargers, cabinets }) }),
    chargers,
    cabinets,
  });
};

// ── GET /stations/:id/chargers ───────────────────────────────────────────────
const listStationChargers = async (req, res) => {
  const doc = await findStation(req.params.id);
  const { chargersByStation } = await loadAvailability([doc]);
  const chargers = chargersByStation.get(String(doc._id)) ?? [];
  return sendCacheable(req, res, chargers, { station_id: doc.station_id, total: chargers.length });
};

// ── GET /stations/:id/cabinets ───────────────────────────────────────────────
const listStationCabinets = async (req, res) => {
  const doc = await findStation(req.params.id);
  const { cabinetsByStation } = await loadAvailability([doc]);
  const cabinets = cabinetsByStation.get(String(doc._id)) ?? [];
  return sendCacheable(req, res, cabinets, { station_id: doc.station_id, total: cabinets.length });
};

// ── GET /chargers ────────────────────────────────────────────────────────────
const listChargers = async (req, res) => {
  const { station_id: stationId, status, current_type: currentType } = req.query;
  const { page, limit, skip } = paging(req);

  const stationFilter = publicStationFilter();
  if (stationId) {
    stationFilter.station_id = new RegExp(`^${String(stationId).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  }
  const stations = await Station.find(stationFilter).lean();

  const boxFilter = { station_id: { $in: stations.map((s) => s._id) } };
  if (currentType) boxFilter.type = currentType;

  const boxes = await ChargeBox.find(boxFilter).sort({ chargebox_id: 1 }).lean();
  const stationById = new Map(stations.map((s) => [String(s._id), s]));

  const [liveness, connectors] = await Promise.all([
    live.getDeviceLiveness(),
    live.getConnectorState(boxes.map((b) => b.chargebox_id)),
  ]);

  let rows = boxes.map((box) => serialize.charger(
    box,
    stationById.get(String(box.station_id)),
    live.resolveCharger(
      box, connectors.get(box.chargebox_id), liveness.get(box.chargebox_id),
      stationById.get(String(box.station_id))?.status,
    ),
  ));

  // Status is a derived value, so it cannot be a database filter — it is
  // applied after resolution, which is also why `total` below counts the
  // filtered set rather than the raw collection.
  if (status) rows = rows.filter((r) => r.status === status);

  const total = rows.length;
  return sendCacheable(req, res, rows.slice(skip, skip + limit), pageMeta({ page, limit }, total));
};

// ── GET /chargers/:id ────────────────────────────────────────────────────────
//
// Looked up case-sensitively: chargebox_id is an OCPP charge point identity,
// an arbitrary string the hardware chooses, and two charge points differing
// only in case are two different charge points. This is the one identifier in
// this API where case matters, and it is documented as such.
const getCharger = async (req, res) => {
  const box = await ChargeBox.findOne({ chargebox_id: req.params.id }).lean();
  if (!box) throw new NotFoundError(`No charger with id "${req.params.id}".`);

  const station = await Station.findOne(publicStationFilter({ _id: box.station_id })).lean();
  if (!station) throw new NotFoundError(`No charger with id "${req.params.id}".`);

  const [liveness, connectors] = await Promise.all([
    live.getDeviceLiveness(),
    live.getConnectorState([box.chargebox_id]),
  ]);

  return sendCacheable(req, res, serialize.charger(
    box,
    station,
    live.resolveCharger(box, connectors.get(box.chargebox_id), liveness.get(box.chargebox_id), station.status),
  ));
};

// ── GET /availability ────────────────────────────────────────────────────────
//
// One compact call giving every station's live rollup. Exists because the
// obvious alternative — a partner's map polling /stations/{id} once per site
// every few seconds — is the pattern that takes an API down, and the fix is to
// make the efficient thing the easy thing rather than to rate-limit them for
// doing the only thing available.
const getAvailability = async (req, res) => {
  const stations = await Station.find(publicStationFilter()).sort({ station_id: 1 }).lean();
  const { chargersByStation, cabinetsByStation } = await loadAvailability(stations);

  const data = stations.map((doc) => {
    const key = String(doc._id);
    return {
      station_id: doc.station_id,
      name: doc.name,
      type: doc.type,
      status: doc.status,
      availability: serialize.stationAvailability({
        chargers: chargersByStation.get(key) ?? [],
        cabinets: cabinetsByStation.get(key) ?? [],
      }),
    };
  });

  return sendCacheable(req, res, data, { total: data.length });
};

// ── GET /me ──────────────────────────────────────────────────────────────────
//
// Lets a partner confirm which key they are using, what it can reach and what
// their ceiling is — without asking us. The first thing anyone integrating
// calls, and the fastest way to settle "is my key working" during support.
const getMe = async (req, res) => {
  const c = req.apiClient;
  return ok(req, res, {
    client: {
      name: c.name,
      organization: c.organization,
      environment: c.environment,
      key_last_four: c.key_last_four,
      status: c.status,
    },
    scopes: c.scopes.map((s) => ({ scope: s, description: SCOPES[s] ?? null })),
    rate_limit: { requests_per_minute: c.rate_limit_per_minute },
  });
};

// ── GET /health ──────────────────────────────────────────────────────────────
//
// Reports whether live availability is actually reachable, not merely whether
// this process is up. An endpoint that returns 200 while every status it
// serves is stale is worse than no health check at all.
const getHealth = async (req, res) => {
  let upstream = 'ok';
  try {
    await live.getDeviceLiveness();
  } catch (err) {
    upstream = 'degraded';
  }
  return ok(req, res, {
    status: upstream === 'ok' ? 'ok' : 'degraded',
    live_data: upstream,
    // Named so a partner diagnosing stale data knows the rule we apply rather
    // than having to infer it.
    device_offline_after_seconds: live.OFFLINE_AFTER_MS / 1000,
  });
};

module.exports = {
  listStations,
  getStation,
  listStationChargers,
  listStationCabinets,
  listChargers,
  getCharger,
  getAvailability,
  getMe,
  getHealth,
};
