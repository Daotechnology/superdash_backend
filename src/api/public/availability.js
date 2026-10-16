'use strict';

const { callAggregator } = require('../../utils/aggregatorClient');
const logger = require('../../utils/logger');

// ─────────────────────────────────────────────────────────────────────────────
// Live availability.
//
// Everything a partner actually wants to know — is this charger free right now
// — comes from the aggregator, which is the only thing that talks to the
// hardware. SuperDash owns what a station IS; the aggregator owns what it is
// DOING. This module is the join between them.
// ─────────────────────────────────────────────────────────────────────────────

// How long a device may go silent before we stop claiming to know its state.
//
// This is NOT how long since its status last changed. OCPP StatusNotification
// is sent on change only, so a charger sitting Available all night legitimately
// reports nothing for hours — judging staleness by status age would mark every
// idle charger unknown. The signal is whether the device is still talking to us
// at all, which heartbeats (~60s) answer. Fifteen minutes is wide enough to
// absorb a reconnect or a brief network drop, narrow enough that a partner is
// not routing drivers to a charger that fell off the air.
//
// This matters in production today: LAKJA4001 last spoke in July and still has
// a connector reporting "Finishing". Reporting that verbatim would send someone
// to a charger that has been dead for ten weeks.
const OFFLINE_AFTER_MS = 15 * 60 * 1000;

// A battery below this is not a swap anyone wants. Reported separately from the
// raw full-slot count so a partner can see both.
const READY_SOC_MIN = 80;

// Live state is polled, often by several partners at once, and all of them want
// the same fleet-wide snapshot. A few seconds of cache collapses that into one
// upstream call per interval without anyone noticing staleness at the scale a
// driver cares about.
const CACHE_MS = 10 * 1000;
const cache = new Map();

const cached = async (key, fn) => {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  // In-flight sharing: a burst of concurrent requests must produce one upstream
  // call, not one each. Storing the promise rather than the result is what
  // makes that true.
  const promise = fn().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { value: promise, expires: Date.now() + CACHE_MS });
  return promise;
};

// ── Status vocabulary ────────────────────────────────────────────────────────
//
// Raw OCPP status is an implementation detail of a protocol our partners do
// not speak, and it leaks vendor behaviour: "SuspendedEV" means the car stopped
// drawing, which to a driver looking for a socket is simply "taken". These are
// the words a partner can act on, and they are frozen — adding a value is a
// breaking change for anyone who switched on them, so new states map onto
// existing ones unless there is a real reason to widen the set.
const CONNECTOR_STATUS = {
  AVAILABLE: 'available',             // free, plug in and charge
  OCCUPIED: 'occupied',               // a vehicle is connected and charging
  PREPARING: 'preparing',             // plugged in, session starting — not free
  FINISHING: 'finishing',             // session ending, not yet free
  RESERVED: 'reserved',
  OUT_OF_SERVICE: 'out_of_service',   // faulted or taken out of service
  UNKNOWN: 'unknown',                 // charger offline, or never reported
};

const OCPP_TO_PUBLIC = {
  Available: CONNECTOR_STATUS.AVAILABLE,
  Preparing: CONNECTOR_STATUS.PREPARING,
  Charging: CONNECTOR_STATUS.OCCUPIED,
  SuspendedEV: CONNECTOR_STATUS.OCCUPIED,
  SuspendedEVSE: CONNECTOR_STATUS.OCCUPIED,
  Finishing: CONNECTOR_STATUS.FINISHING,
  Reserved: CONNECTOR_STATUS.RESERVED,
  Unavailable: CONNECTOR_STATUS.OUT_OF_SERVICE,
  Faulted: CONNECTOR_STATUS.OUT_OF_SERVICE,
};

// Charger-level rollup, in precedence order.
const CHARGER_STATUS = {
  AVAILABLE: 'available',
  IN_USE: 'in_use',
  OUT_OF_SERVICE: 'out_of_service',
  OFFLINE: 'offline',
  UNKNOWN: 'unknown',
};

/**
 * Fleet-wide device liveness, keyed by device id.
 *
 * Read from the aggregator's cabinet registry, which records every device that
 * has ever connected and when it was last heard from. Chargers and swap
 * cabinets share it.
 */
//
// Paged, because the aggregator caps every page at 100 rows whatever limit is
// asked for. Reading one page of "500" silently dropped every device past the
// hundredth — 81 trackers sort ahead of the chargers, so LAEKY02001 was never
// seen at all and always reported unknown.
const LIVENESS_PAGE = 100;
const LIVENESS_MAX_PAGES = 20;

const getDeviceLiveness = () => cached('liveness', async () => {
  const map = new Map();
  for (let page = 1; page <= LIVENESS_MAX_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await callAggregator('cabinets', { limit: LIVENESS_PAGE, page });
    const rows = Array.isArray(res) ? res : (res?.data ?? []);
    for (const row of rows) {
      map.set(row.cabinet_id, {
        last_seen: row.last_seen ?? null,
        first_seen: row.first_seen ?? null,
        oem: row.oem ?? null,
      });
    }
    if (rows.length < LIVENESS_PAGE) break;
  }
  return map;
});

/**
 * Live connector state for the given charge points.
 *
 * Returns a Map keyed by chargebox_id. A charge point the aggregator has never
 * seen is simply absent, which the caller renders as unknown rather than
 * inventing connectors for it.
 */
const getConnectorState = (chargeBoxIds) => {
  if (!chargeBoxIds.length) return Promise.resolve(new Map());
  // Sorted so the same set of ids produces the same cache key regardless of
  // the order the caller assembled them in.
  const key = `connectors:${[...chargeBoxIds].sort().join(',')}`;
  return cached(key, async () => {
    const res = await callAggregator('chargebox-connectors', { chargebox_ids: chargeBoxIds.join(',') });
    const map = new Map();
    for (const box of res?.chargeboxes ?? []) map.set(box.chargebox_id, box);
    return map;
  });
};

/**
 * Live slot state for swap cabinets.
 *
 * The aggregator exposes slots one cabinet at a time, so this fans out. The
 * fleet is small enough that the fan-out is cheap; if it stops being, this is
 * the place to add a batch endpoint upstream rather than to start trimming
 * what partners can see.
 *
 * A cabinet that errors resolves to null rather than failing the whole
 * request — one unreachable cabinet must not blank out every station.
 */
const getSwapSlots = (cabinetIds) => {
  if (!cabinetIds.length) return Promise.resolve(new Map());
  const key = `slots:${[...cabinetIds].sort().join(',')}`;
  return cached(key, async () => {
    const results = await Promise.all(cabinetIds.map(async (id) => {
      try {
        const res = await callAggregator('cabinet-slots', { cabinet_id: id });
        return [id, res?.slots ?? []];
      } catch (err) {
        logger.warn({ err, cabinet_id: id }, 'public api: cabinet slots unavailable');
        return [id, null];
      }
    }));
    return new Map(results);
  });
};

const isOnline = (lastSeen) => {
  if (!lastSeen) return false;
  return Date.now() - new Date(lastSeen).getTime() < OFFLINE_AFTER_MS;
};

/**
 * Resolves one charge point's public availability.
 *
 * `record` is the SuperDash registration, `live` the aggregator's connector
 * snapshot, `liveness` its registry entry.
 *
 * Administrative status wins over live state, and the STATION's status wins
 * over the charger's. A charger withdrawn for maintenance may still be
 * powered, connected and reporting Available — and a partner must not send a
 * driver to it. Nor may they be sent to a working charger inside a site that
 * is closed: whoever is driving there cannot reach the unit, whatever the unit
 * thinks of itself.
 */
const resolveCharger = (record, live, liveness, stationStatus = 'active') => {
  const online = isOnline(liveness?.last_seen);
  const administrativelyOff = record.status !== 'active' || stationStatus !== 'active';

  const connectors = (live?.connectors ?? []).map((c) => ({
    connector_id: c.connector_id,
    status: (() => {
      if (administrativelyOff) return CONNECTOR_STATUS.OUT_OF_SERVICE;
      if (!online) return CONNECTOR_STATUS.UNKNOWN;
      return OCPP_TO_PUBLIC[c.status] ?? CONNECTOR_STATUS.UNKNOWN;
    })(),
    // The protocol-level value, for partners who do speak OCPP and want the
    // detail. Documented as informational and explicitly not stable.
    ocpp_status: c.status ?? null,
    error_code: c.error_code && c.error_code !== 'NoError' ? c.error_code : null,
    updated_at: c.updated_at ?? null,
  }));

  const counts = connectors.reduce((acc, c) => {
    acc[c.status] = (acc[c.status] ?? 0) + 1;
    return acc;
  }, {});

  const status = (() => {
    if (administrativelyOff) return CHARGER_STATUS.OUT_OF_SERVICE;
    if (!liveness) return CHARGER_STATUS.UNKNOWN;
    if (!online) return CHARGER_STATUS.OFFLINE;
    if (!connectors.length) return CHARGER_STATUS.UNKNOWN;
    if (counts[CONNECTOR_STATUS.AVAILABLE]) return CHARGER_STATUS.AVAILABLE;
    if (
      counts[CONNECTOR_STATUS.OCCUPIED]
      || counts[CONNECTOR_STATUS.PREPARING]
      || counts[CONNECTOR_STATUS.FINISHING]
      || counts[CONNECTOR_STATUS.RESERVED]
    ) return CHARGER_STATUS.IN_USE;
    return CHARGER_STATUS.OUT_OF_SERVICE;
  })();

  return {
    status,
    connectors,
    connectors_total: connectors.length,
    connectors_available: counts[CONNECTOR_STATUS.AVAILABLE] ?? 0,
    online,
    last_seen_at: liveness?.last_seen ?? null,
  };
};

/**
 * Resolves one swap cabinet's public availability.
 *
 * "Available" for a swap is a charged battery ready to take, which is why both
 * counts are published: `batteries_available` is what a rider can actually
 * swap into now, while `batteries_present` includes packs still charging. A
 * cabinet reporting six batteries, all at 20%, has nothing to offer — one
 * number alone would hide that.
 */
const resolveCabinet = (record, slots, liveness, stationStatus = 'active') => {
  const online = isOnline(liveness?.last_seen);
  // Same precedence as resolveCharger: a closed site closes its equipment.
  const administrativelyOff = record.status !== 'active' || stationStatus !== 'active';

  if (administrativelyOff || !online || slots == null) {
    return {
      status: administrativelyOff
        ? CHARGER_STATUS.OUT_OF_SERVICE
        : (liveness ? CHARGER_STATUS.OFFLINE : CHARGER_STATUS.UNKNOWN),
      slots_total: record.box_count ?? null,
      batteries_present: null,
      batteries_available: null,
      empty_slots: null,
      online,
      last_seen_at: liveness?.last_seen ?? null,
    };
  }

  const present = slots.filter((s) => s.status === 'full');
  const ready = present.filter((s) => (s.soc ?? 0) >= READY_SOC_MIN);
  const empty = slots.filter((s) => s.status === 'empty');

  return {
    status: ready.length ? CHARGER_STATUS.AVAILABLE : CHARGER_STATUS.IN_USE,
    slots_total: slots.length || (record.box_count ?? null),
    batteries_present: present.length,
    batteries_available: ready.length,
    // A rider must also be able to RETURN a pack, so a cabinet with batteries
    // but no empty slot is only half usable. Partners asked about availability
    // mean both halves.
    empty_slots: empty.length,
    online,
    last_seen_at: liveness?.last_seen ?? null,
  };
};

module.exports = {
  getDeviceLiveness,
  getConnectorState,
  getSwapSlots,
  resolveCharger,
  resolveCabinet,
  isOnline,
  CONNECTOR_STATUS,
  CHARGER_STATUS,
  OFFLINE_AFTER_MS,
  READY_SOC_MIN,
};
