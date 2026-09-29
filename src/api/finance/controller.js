'use strict';

const { StatusCodes } = require('http-status-codes');
const { success } = require('../../utils/response');
const { callQorayPay } = require('../../utils/qorayPayClient');

// Thin read-only proxies over Qoray Pay's /superdash/ API (see
// SUPERDASH_INTEGRATION_RESPONSE, 29 Sep 2026). Qoray Pay is the system of
// record for all of this, so nothing is cached or reshaped beyond fitting
// superdash's envelope — and last_synced_at is always carried through, since
// the Finance Module must show data freshness on every view (LN04/AC05).

// superdash's page/limit -> DRF's page/page_size. Every other query param is
// a Qoray Pay filter (updated_since, group, status, created_at_after, ...)
// and is forwarded untouched.
const toUpstreamParams = ({ page, limit, ...filters }) => ({
  ...filters,
  ...(page !== undefined && { page }),
  ...(limit !== undefined && { page_size: limit }),
});

// Path params go into the upstream URL, so they're encoded even though the
// routes already restrict them to UUIDs.
const buildPath = (template, params) =>
  template.replace(/:(\w+)/g, (_, key) => encodeURIComponent(params[key]));

// DRF list -> superdash's paginated envelope. Qoray Pay's own `links` are
// dropped deliberately: they point at Qoray Pay (and currently use http://),
// so a client following them would be calling Qoray Pay directly, without its
// key. Clients page with ?page= against superdash instead.
// The /groups/ endpoints return {results, total} unpaginated, hence the
// fallbacks.
const sendList = (res, body) => {
  const results = body.results ?? [];
  const total = body.total ?? results.length;
  const limit = body.page_size ?? results.length;
  return res.status(StatusCodes.OK).json({
    success: true,
    message: 'Success',
    data: results,
    meta: {
      page: body.current_page ?? 1,
      limit,
      total,
      totalPages: body.total_pages ?? (limit ? Math.ceil(total / limit) : 0),
      last_synced_at: body.last_synced_at ?? null,
    },
  });
};

const proxyList = (template) => async (req, res) =>
  sendList(res, await callQorayPay(buildPath(template, req.params), toUpstreamParams(req.query)));

const proxyObject = (template) => async (req, res) =>
  success(res, await callQorayPay(buildPath(template, req.params), req.query));

module.exports = { proxyList, proxyObject, toUpstreamParams, buildPath };
