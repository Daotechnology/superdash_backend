'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Resource shapes.
//
// These are the public contract. Every field here is something we have
// committed to keep: fields may be added, but existing ones do not change type
// or disappear inside a version. Internal identifiers (Mongo _id), internal
// status vocabulary and anything about our OEM relationships stay out — a
// partner should not be able to tell from this API which vendor built a
// charger, because that is ours to change without telling anyone.
// ─────────────────────────────────────────────────────────────────────────────

// Connector standards by charger type. The model stores only ac/dc, so this is
// the honest limit of what we know: an AC unit here is Type 2, a DC unit is
// CCS2, across the whole deployed estate. Stated as a mapping rather than
// hard-coded into the serializer so that the day a site deviates, there is one
// obvious place that is now wrong.
const CONNECTOR_STANDARD = { ac: 'Type2', dc: 'CCS2' };

const POWER_KW = { ac: 22, dc: 60 };

/**
 * Coordinates are published only when both halves are present.
 *
 * A partial coordinate is worse than none: a client that reads latitude and
 * defaults longitude to 0 plots the station in the Gulf of Guinea. Omitting
 * the object entirely forces the caller to handle "we don't know", which is
 * the truth.
 */
const toCoordinates = (location) => {
  const lat = location?.latitude;
  const lng = location?.longitude;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  return { latitude: lat, longitude: lng };
};

const toLocation = (location = {}) => ({
  address: location.address ?? null,
  city: location.lga ?? null,
  state: location.state ?? null,
  country: 'NG',
  coordinates: toCoordinates(location),
});

/**
 * Station summary — what a list returns.
 *
 * `status` is our operational state for the site. `availability` is the live
 * rollup across its equipment, present only when the caller asked for it, so a
 * partner drawing a map of 200 sites does not pay for 200 device lookups they
 * will not read.
 */
const station = (doc, { availability = null } = {}) => ({
  id: doc.station_id,
  name: doc.name,
  // swap | charge. A site is one or the other in this estate; partners should
  // branch on it rather than assume every station has chargers.
  type: doc.type,
  status: doc.status,
  location: toLocation(doc.location),
  ...(availability ? { availability } : {}),
  updated_at: doc.updatedAt ?? null,
});

/**
 * Charge point.
 *
 * `id` is the OCPP charge point identity and is case-sensitive — it is the
 * literal string the hardware presents, not something we normalise. Partners
 * must treat it as an opaque, case-sensitive token.
 */
const charger = (doc, stationDoc, live) => ({
  id: doc.chargebox_id,
  name: doc.name,
  station_id: stationDoc?.station_id ?? null,
  station_name: stationDoc?.name ?? null,
  current_type: doc.type, // ac | dc
  connector_standard: CONNECTOR_STANDARD[doc.type] ?? null,
  max_power_kw: POWER_KW[doc.type] ?? null,
  tariff: {
    // Naira per kWh. Null means we have not published a price for this unit,
    // NOT that charging is free — a partner must not render null as ₦0.
    amount_per_kwh: doc.price ?? null,
    currency: 'NGN',
  },
  status: live.status,
  connectors: live.connectors,
  connectors_total: live.connectors_total,
  connectors_available: live.connectors_available,
  last_seen_at: live.last_seen_at,
});

/**
 * Battery-swap cabinet.
 */
const cabinet = (doc, stationDoc, live) => ({
  id: doc.cabinet_id,
  name: doc.name,
  station_id: stationDoc?.station_id ?? null,
  station_name: stationDoc?.name ?? null,
  tariff: {
    amount_per_swap: doc.price ?? null,
    currency: 'NGN',
  },
  status: live.status,
  slots_total: live.slots_total,
  batteries_present: live.batteries_present,
  batteries_available: live.batteries_available,
  empty_slots: live.empty_slots,
  last_seen_at: live.last_seen_at,
});

/**
 * Station-level availability rollup.
 *
 * Both equipment kinds collapse into one shape so a partner can render a map
 * pin without branching on station type first. `can_charge_now` and
 * `can_swap_now` are the two questions a driver is actually asking, answered
 * directly rather than left to be inferred from counts.
 */
const stationAvailability = ({ chargers = [], cabinets = [] }) => {
  const chargersAvailable = chargers.filter((c) => c.status === 'available').length;
  const connectorsAvailable = chargers.reduce((n, c) => n + c.connectors_available, 0);
  const connectorsTotal = chargers.reduce((n, c) => n + c.connectors_total, 0);
  const batteriesAvailable = cabinets.reduce((n, c) => n + (c.batteries_available ?? 0), 0);
  const emptySlots = cabinets.reduce((n, c) => n + (c.empty_slots ?? 0), 0);

  return {
    chargers_total: chargers.length,
    chargers_available: chargersAvailable,
    connectors_total: connectorsTotal,
    connectors_available: connectorsAvailable,
    cabinets_total: cabinets.length,
    batteries_available: batteriesAvailable,
    empty_slots: emptySlots,
    can_charge_now: connectorsAvailable > 0,
    // A swap needs both a charged pack to take and somewhere to put the old
    // one. Reporting it on batteries alone would promise a swap that a full
    // cabinet cannot complete.
    can_swap_now: batteriesAvailable > 0 && emptySlots > 0,
  };
};

module.exports = {
  station, charger, cabinet, stationAvailability, toLocation, CONNECTOR_STANDARD, POWER_KW,
};
