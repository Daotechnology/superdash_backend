'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('./logger');

const GOOGLE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

// Nominatim's usage policy requires a User-Agent that identifies the
// application, and permits at most 1 request per second. Both are conditions
// of use rather than suggestions — ignoring either gets the IP blocked, which
// would take the fallback down silently.
const NOMINATIM_UA = `${config.appName}/station-geocoding`;
const NOMINATIM_MIN_INTERVAL_MS = 1100;

// Both providers are confined to one country. Nigerian place names collide
// with European ones often enough to matter: unrestricted, "Marina, Lagos"
// resolves to Lagos in Portugal (37.11, -8.67) with full confidence and no
// error. A pin in the wrong country is worse than no pin, because nothing
// downstream flags it as suspect.
const COUNTRY = config.maps.countryCode;

// A geocoder answers a vague query with an area centroid — the midpoint of a
// village, city or state polygon — and reports it with the same shape as an
// exact street match. On an ops map that's a pin in roughly the right town and
// definitely the wrong place, which is worse than no pin because nothing
// downstream marks it as approximate. Anything coarser than a street, building
// or named premises is refused instead.
//
// Covers both providers' vocabularies: Nominatim's `addresstype` and Google's
// result `types`.
const COARSE_PLACE_TYPES = new Set([
  'country', 'state', 'region', 'province', 'county', 'state_district',
  'city', 'town', 'village', 'hamlet', 'municipality',
  'suburb', 'city_district', 'district', 'borough',
  'postcode', 'postal_code', 'locality', 'sublocality', 'political',
  'administrative_area_level_1', 'administrative_area_level_2',
  'administrative_area_level_3',
]);

const isCoarse = (types) => types.filter(Boolean).some((t) => COARSE_PLACE_TYPES.has(t));

// Addresses here are hand-entered, and the two ways they break both defeat an
// exact full-string match: a leading venue name the map doesn't carry
// ("CafeOne, Adeola Odeku, Victoria Island"), or a misspelled middle component
// ("Club Road, Nasarawa, Kano" — OSM spells that LGA "Nassarawa"). Both street
// names resolve correctly once the offending part is dropped, so retry without
// the parts most likely to be wrong — most specific first.
//
// Bounded to 3 attempts: each one is a separate rate-limited request, and
// dropping any more context makes a confident wrong-city match likely.
const queryVariants = (address) => {
  const parts = address.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return [address];
  return [...new Set([
    address,
    parts.slice(1).join(', '),
    [parts[0], parts[parts.length - 1]].join(', '),
  ])];
};

const toCoords = (lat, lon) => {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
};

// Neither provider throws: a geocoding failure must never fail the write that
// triggered it (see stations/controller.js withCoordinates). They return null
// and log, so the caller can try the next provider.
const geocodeGoogle = async (address) => {
  try {
    const { data } = await axios.get(GOOGLE_URL, {
      params: {
        address,
        key: config.maps.apiKey,
        components: `country:${COUNTRY.toUpperCase()}`,
      },
      timeout: 5000,
    });

    if (data.status !== 'OK' || !data.results?.length) {
      logger.warn(
        { address, status: data.status, error_message: data.error_message },
        'Google geocoding returned no results',
      );
      return null;
    }

    const match = data.results[0];
    if (isCoarse(match.types ?? [])) {
      logger.warn(
        { address, matched: match.formatted_address, types: match.types },
        'Google geocoding matched only an area, not a street — rejected',
      );
      return null;
    }

    const { lat, lng } = match.geometry.location;
    // Logged so an operator can tell what the address actually matched — a
    // plausible-but-wrong match is otherwise indistinguishable from a correct
    // one once it's just a pin on a map.
    logger.info({ address, matched: match.formatted_address }, 'Geocoded via Google');
    return toCoords(lat, lng);
  } catch (err) {
    logger.error({ err, address }, 'Google geocoding request failed');
    return null;
  }
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Serialises every Nominatim call through one chain, spacing them by at least
// NOMINATIM_MIN_INTERVAL_MS. A single station edit would never breach the rate
// limit on its own, but a backfill over many stations would.
let queue = Promise.resolve();
let lastRequestAt = 0;

const throttled = (fn) => {
  const result = queue.then(async () => {
    const wait = NOMINATIM_MIN_INTERVAL_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    return fn();
  });
  // Keep the chain alive regardless of outcome, so one failure can't wedge
  // every subsequent caller behind a rejected promise.
  queue = result.catch(() => null);
  return result;
};

const nominatimQuery = (query, address) => throttled(async () => {
  try {
    const { data } = await axios.get(NOMINATIM_URL, {
      params: {
        q: query, format: 'json', limit: 1, countrycodes: COUNTRY, addressdetails: 1,
      },
      headers: { 'User-Agent': NOMINATIM_UA },
      timeout: 8000,
    });

    if (!Array.isArray(data) || !data.length) return null;

    const match = data[0];
    if (isCoarse([match.addresstype, match.type])) {
      logger.warn(
        { address, query, matched: match.display_name, addresstype: match.addresstype },
        'Nominatim matched only an area, not a street — rejected',
      );
      return null;
    }

    const coords = toCoords(match.lat, match.lon);
    if (coords) {
      logger.info(
        { address, query, matched: match.display_name },
        'Geocoded via Nominatim fallback',
      );
    }
    return coords;
  } catch (err) {
    logger.error({ err, address, query }, 'Nominatim geocoding request failed');
    return null;
  }
});

const geocodeNominatim = async (address) => {
  for (const query of queryVariants(address)) {
    // Sequential on purpose: each attempt is rate-limited, and the first
    // (most specific) hit should win rather than racing the looser variants.
    // eslint-disable-next-line no-await-in-loop
    const coords = await nominatimQuery(query, address);
    if (coords) return coords;
  }
  logger.warn({ address }, 'Nominatim geocoding returned no usable result');
  return null;
};

/**
 * Resolves an address string to { latitude, longitude }.
 *
 * Tries Google first, then falls back to OpenStreetMap's Nominatim. The
 * fallback exists because Google returns REQUEST_DENIED for every request when
 * the Cloud project has no billing enabled — an account-level failure that
 * looks identical to "address not found" at the call site, and which silently
 * left stations unmappable.
 *
 * Returns null when neither provider resolves the address (non-fatal).
 */
const geocode = async (address) => {
  if (!address || !address.trim()) return null;
  const query = address.trim();

  const fromGoogle = await geocodeGoogle(query);
  return fromGoogle ?? geocodeNominatim(query);
};

module.exports = { geocode };
