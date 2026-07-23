'use strict';

const axios = require('axios');
const config = require('../config');
const logger = require('./logger');

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

/**
 * Resolves an address string to { latitude, longitude }.
 * Returns null if the address cannot be geocoded (non-fatal).
 */
const geocode = async (address) => {
  if (!address || !address.trim()) return null;

  try {
    const { data } = await axios.get(GEOCODE_URL, {
      params: { address: address.trim(), key: config.maps.apiKey },
      timeout: 5000,
    });

    if (data.status !== 'OK' || !data.results.length) {
      logger.warn({ address, status: data.status }, 'Geocoding returned no results');
      return null;
    }

    const { lat, lng } = data.results[0].geometry.location;
    return { latitude: lat, longitude: lng };
  } catch (err) {
    logger.error({ err, address }, 'Geocoding request failed');
    return null;
  }
};

module.exports = { geocode };
