'use strict';

const axios = require('axios');
const config = require('../../config');
const { success, paginated } = require('../../utils/response');

// Friendly labels for the raw event_type stored by the aggregator. Boot
// notification "registered" vs "online" are kept as one label — both are the
// same OCPP BootNotification message, "registered" just also fires the
// first time a given charge_point_id ever boots (see the aggregator's
// mapBootNotification).
const MESSAGE_TYPE_LABELS = {
  'cabinet.registered': 'BootNotification',
  'cabinet.online': 'BootNotification',
  'cabinet.slot_status_changed': 'StatusNotification',
  'charging.meter_values': 'MeterValues',
  'charging.session_started': 'StartTransaction',
  'charging.session_stopped': 'StopTransaction',
  'swap.card_read': 'Authorize',
  'ocpp.heartbeat': 'Heartbeat',
  'ocpp.connected': 'Connected',
  'ocpp.disconnected': 'Disconnected',
};

const callAggregator = async (path, params) => {
  const { data } = await axios.get(`${config.aggregator.baseUrl}/api/v1/${path}`, {
    params,
    headers: { 'X-Api-Key': config.aggregator.apiKey },
    timeout: 12000,
  });
  return data ?? {};
};

// The aggregator's raw_payload is a []byte field, which Go's JSON encoder
// always renders as a base64 string — never the exact charger JSON directly.
// Decode + parse it back into a plain object for display; never throws —
// falls back to the decoded string, then null, if it isn't valid JSON.
const decodeDetails = (rawPayloadBase64) => {
  if (!rawPayloadBase64) return null;
  let decoded;
  try {
    decoded = Buffer.from(rawPayloadBase64, 'base64').toString('utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(decoded);
  } catch {
    return decoded;
  }
};

const shapeLog = (e) => ({
  id: e.correlation_id,
  time: e.received_at,
  oem: e.oem,
  event_type: e.event_type,
  message_type: MESSAGE_TYPE_LABELS[e.event_type] ?? e.event_type,
  station: e.cabinet_id,
  details: decodeDetails(e.raw_payload),
});

// GET /ocpp-logs?oem=&event_type=&since=&until=&page=&limit=
// oem: bluesky | infypower | kingborh | jinpeng | teltonika — omit for all OEMs
// event_type: one raw event type (e.g. ocpp.heartbeat, cabinet.slot_status_changed) — omit for all
// since/until: RFC3339 timestamps, both optional
const listOcppLogs = async (req, res) => {
  const {
    oem,
    event_type: eventType,
    since,
    until,
    page = 1,
    limit = 50,
  } = req.query;

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 50;
  const offset = (pageNum - 1) * limitNum;

  const d = await callAggregator('events', {
    oem,
    event_type: eventType,
    since,
    until,
    limit: limitNum,
    offset,
  });

  const logs = (d.events ?? []).map(shapeLog);

  return paginated(res, logs, { page: pageNum, limit: limitNum, total: d.total ?? 0 });
};

// GET /ocpp-logs/:id — id is the correlation_id from the list response
const getOcppLog = async (req, res) => {
  const d = await callAggregator(`events/${req.params.id}`, {});
  return success(res, shapeLog(d));
};

module.exports = { listOcppLogs, getOcppLog };
