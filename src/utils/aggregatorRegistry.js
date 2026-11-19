'use strict';

const axios = require('axios');
const config = require('../config');

// The aggregator's device registry (GET /api/v1/cabinets): swap cabinets,
// chargers and GPS trackers in one list.
//
// Two traps this exists to avoid. The aggregator caps every page at 100 rows
// whatever limit is asked for, and trackers sort ahead of everything else -
// so "one page of 200" quietly became "the first 100 trackers" once the fleet
// passed 100 trackers (2026-11), and every caller filtering that page for
// cabinets got nothing: /swap-boxes/providers came back empty. So: always ask
// for one OEM at a time, and always read every page.

const PAGE = 100; // the aggregator's own cap
const MAX_PAGES = 20;

const SWAP_OEMS = ['kingborh', 'jinpeng'];

// Every registry row for one OEM.
const listDevices = async (oem, { timeout = 10000 } = {}) => {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/cabinets`, {
      params: { oem, limit: PAGE, page },
      headers: { 'X-Api-Key': config.aggregator.apiKey },
      timeout,
    });
    const rows = Array.isArray(data?.data) ? data.data : [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
};

// Every swap cabinet (Kingbo and Jinpeng), or one OEM's when given.
const listSwapCabinets = async (oem = null, opts) => {
  const oems = oem ? [oem] : SWAP_OEMS;
  return (await Promise.all(oems.map((o) => listDevices(o, opts)))).flat();
};

module.exports = { listDevices, listSwapCabinets, SWAP_OEMS };
