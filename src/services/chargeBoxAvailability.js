'use strict';

const { getConnectorState, getDeviceLiveness, resolveCharger } = require('../api/public/availability');
const logger = require('../utils/logger');

// Live nozzle (connector) availability for the dashboard's charge-box views.
//
// Reuses the partner API's resolver so the dashboard and partners never
// disagree about whether a charger is free:
//   available      — at least one nozzle is free
//   in_use         — no nozzle is free and at least one is occupied, preparing,
//                    finishing or reserved
//   out_of_service — every nozzle is faulted or unavailable
//   offline        — the charger hasn't been heard from in 15 minutes
//   unknown        — never seen, never reported its nozzles, or the
//                    aggregator couldn't be reached
//
// Unlike the partner API, a box's administrative status (active/inactive/
// maintenance) does not override this: operators see that separately as
// `status`, and need the real state of the nozzles even on a box that is
// withdrawn, which the partner view deliberately hides.
const UNKNOWN = {
  availability: 'unknown',
  connectors: [],
  connectors_total: 0,
  connectors_available: 0,
  online: false,
  last_seen_at: null,
};

const shape = (r) => ({
  availability: r.status,
  connectors: r.connectors,
  connectors_total: r.connectors_total,
  connectors_available: r.connectors_available,
  online: r.online,
  last_seen_at: r.last_seen_at,
});

// Returns a Map of chargebox_id → availability. Never throws: an unreachable
// aggregator yields `unknown` for every box rather than failing the request.
const getChargeBoxAvailability = async (chargeBoxIds) => {
  const out = new Map(chargeBoxIds.map((id) => [id, UNKNOWN]));
  if (!chargeBoxIds.length) return out;

  try {
    const [connectors, liveness] = await Promise.all([
      getConnectorState(chargeBoxIds),
      getDeviceLiveness(),
    ]);
    for (const id of chargeBoxIds) {
      out.set(id, shape(resolveCharger({ status: 'active' }, connectors.get(id), liveness.get(id))));
    }
  } catch (err) {
    logger.warn({ err }, 'charge box availability unavailable');
  }
  return out;
};

module.exports = { getChargeBoxAvailability };
