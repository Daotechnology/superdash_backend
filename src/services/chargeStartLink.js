'use strict';

const { ChargeStart } = require('../models/chargeStart');
const logger = require('../utils/logger');

// The charger opens the session a few seconds after accepting a remote start;
// this is the widest gap still treated as the same charge.
const LINK_WINDOW_MS = 5 * 60 * 1000;
const OPS_ID_TAG = 'SUPERDASH-OPS';

const isDashboardStart = (s) => s.source === 'superdash' || s.order_no === OPS_ID_TAG;

// Battery level before charging. A DC charger's own reading of the vehicle
// (start_soc, from the aggregator) is preferred when it exists; otherwise the
// figure the operator entered at start.
const batteryLevel = (session, start) => {
  if (start?.charger_type === 'dc' && session.start_soc != null) {
    return { battery_level: session.start_soc, battery_level_source: 'charger' };
  }
  if (start?.battery_level != null) {
    return { battery_level: start.battery_level, battery_level_source: 'manual' };
  }
  if (session.start_soc != null) {
    return { battery_level: session.start_soc, battery_level_source: 'charger' };
  }
  return { battery_level: null, battery_level_source: null };
};

const shapeDetails = (session, start) => ({
  start_request_id: start ? String(start._id) : null,
  fleet_id: start?.fleet_id ? String(start.fleet_id) : null,
  asset_id: start?.asset_id ?? null,
  ...batteryLevel(session, start),
  started_by: start?.started_by?.name || start?.started_by?.email || null,
});

// Adds `start_details` to each charge session: the fleet, tracker and battery
// level recorded when it was started from SuperDash, or null for sessions
// started anywhere else. Never throws — a lookup failure leaves the
// sessions as they were, with start_details null.
const attachStartDetails = async (sessions) => {
  const list = Array.isArray(sessions) ? sessions : [];
  const candidates = list.filter((s) => isDashboardStart(s) && s.started_at && s.chargebox_id);
  const withNull = (s) => ({ ...s, start_details: s.start_details ?? null });
  if (!candidates.length) return list.map(withNull);

  try {
    const times = candidates.map((s) => new Date(s.started_at).getTime());
    const starts = await ChargeStart.find({
      chargebox_id: { $in: [...new Set(candidates.map((s) => s.chargebox_id))] },
      command_status: 'Accepted',
      requested_at: { $gte: new Date(Math.min(...times) - LINK_WINDOW_MS), $lte: new Date(Math.max(...times)) },
    }).sort({ requested_at: -1 }).lean();

    // Latest request on the same box (and connector, when the session knows
    // it) that came before the session opened, within the window. Each
    // request is claimed once, so two quick restarts don't share one.
    const claimed = new Set();
    const linked = new Map();
    const ordered = [...candidates].sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
    for (const s of ordered) {
      const at = new Date(s.started_at).getTime();
      const match = starts.find((r) => !claimed.has(String(r._id))
        && r.chargebox_id === s.chargebox_id
        && (!s.connector_id || r.connector_id === s.connector_id)
        && r.requested_at.getTime() <= at
        && at - r.requested_at.getTime() <= LINK_WINDOW_MS);
      if (match) {
        claimed.add(String(match._id));
        linked.set(s, shapeDetails(s, match));
      }
    }

    return list.map((s) => ({ ...s, start_details: linked.get(s) ?? null }));
  } catch (err) {
    logger.warn({ err }, 'charge start details unavailable');
    return list.map(withNull);
  }
};

module.exports = { attachStartDetails, LINK_WINDOW_MS, OPS_ID_TAG };
