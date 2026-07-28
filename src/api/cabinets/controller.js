'use strict';

const { Cabinet } = require('../../models/station');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const { success } = require('../../utils/response');
const { callAggregatorPost } = require('../../utils/aggregatorClient');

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

// POST /cabinets/:cid/commands/:cmd
const cabinetCommand = async (req, res) => {
  const cabinet = await resolveCabinet(req.params.cid);
  if (!cabinet) throw new NotFoundError('Cabinet not found');

  const { cmd } = req.params;
  const provider = cabinet.provider;

  if (provider === 'kingbo') {
    const body = { cabinet_id: cabinet.cabinet_id, ...req.body };
    // sel_type:1 is always required for reset — default it so callers don't have to
    if (cmd === 'reset') body.sel_type = body.sel_type ?? 1;

    const data = await callAggregatorPost(`kingbo/commands/${cmd}`, body);
    return success(res, data);
  }

  if (provider === 'jinpeng') {
    // dev_id, not cabinet_id — matches the Jinpeng integration guide's field
    // naming, which the aggregator's jinpengCmd handler expects verbatim.
    const body = { dev_id: cabinet.cabinet_id, ...req.body };
    const data = await callAggregatorPost(`jinpeng/commands/${cmd}`, body);
    return success(res, data);
  }

  throw new BadRequestError(`Commands not supported for provider: ${provider}`);
};

module.exports = { cabinetCommand };
