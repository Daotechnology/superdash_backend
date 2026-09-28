'use strict';

const { Cabinet } = require('../../models/station');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const { success } = require('../../utils/response');
const { callAggregator, callAggregatorPost } = require('../../utils/aggregatorClient');

// Resolve a cabinet by either its MongoDB _id or its cabinet_id string.
// Not station-scoped — cabinet_id is unique enough in practice for command
// dispatch, and callers of this endpoint don't have a station id to hand.
const resolveCabinet = (cid) => {
  const mongoose = require('mongoose');
  const filter = mongoose.Types.ObjectId.isValid(cid) && cid.length === 24
    ? { _id: cid }
    : { cabinet_id: cid };
  return Cabinet.findOne(filter).lean();
};

// The aggregator's OEM adapter name doesn't match Superdash's own `provider`
// enum for kingbo cabinets ("kingborh" vs "kingbo") — jinpeng matches as-is.
const OEM_TO_PROVIDER = { kingborh: 'kingbo', jinpeng: 'jinpeng' };

// Falls back to asking the aggregator which OEM has actually sent traffic
// for this cabinet_id, when Superdash has no local Cabinet doc for it (i.e.
// it's never been added to a station). This is what lets commands work
// against any real device the aggregator has seen, regardless of Superdash's
// own station-assignment bookkeeping — a cabinet_id genuinely unknown to
// both still 404s exactly as before.
const resolveProviderFromAggregator = async (cid) => {
  let data;
  try {
    data = await callAggregator(`cabinets/${cid}/oem`, {});
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw err;
  }
  return OEM_TO_PROVIDER[data.oem] ?? null;
};

// POST /cabinets/:cid/commands/:cmd
const cabinetCommand = async (req, res) => {
  const { cid, cmd } = req.params;
  const cabinet = await resolveCabinet(cid);
  const cabinetId = cabinet?.cabinet_id ?? cid;
  const provider = cabinet?.provider ?? await resolveProviderFromAggregator(cid);

  if (!provider) throw new NotFoundError('Cabinet not found');

  if (provider === 'kingbo') {
    const body = { cabinet_id: cabinetId, ...req.body };
    // sel_type:1 is always required for reset — default it so callers don't have to
    if (cmd === 'reset') body.sel_type = body.sel_type ?? 1;

    const data = await callAggregatorPost(`kingbo/commands/${cmd}`, body);
    return success(res, data);
  }

  if (provider === 'jinpeng') {
    // dev_id, not cabinet_id — matches the Jinpeng integration guide's field
    // naming, which the aggregator's jinpengCmd handler expects verbatim.
    // The frontend sends the same body shape for every provider (slot_no,
    // battery_id, ...) — Jinpeng's handler instead expects door_id, so map
    // it here rather than asking the frontend to special-case this OEM.
    const { slot_no, ...rest } = req.body;
    const body = { dev_id: cabinetId, ...rest };
    if (slot_no !== undefined && body.door_id === undefined) body.door_id = slot_no;

    const data = await callAggregatorPost(`jinpeng/commands/${cmd}`, body);
    return success(res, data);
  }

  throw new BadRequestError(`Commands not supported for provider: ${provider}`);
};

module.exports = { cabinetCommand };
