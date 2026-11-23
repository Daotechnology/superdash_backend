'use strict';

const { callPriorityCharge } = require('../../utils/priorityChargeClient');
const { success, paginated } = require('../../utils/response');

// Priority Charge Users page: the customer accounts of the Priority Charge
// service, which owns them. Read through its /internal API.

// GET /priority-users/summary
const usersSummary = async (req, res) => {
  const body = await callPriorityCharge('users/summary');
  return success(res, body.data);
};

// GET /priority-users?search=&status=&page=&limit=
const listUsers = async (req, res) => {
  const body = await callPriorityCharge('users', req.query);
  return paginated(res, body.data, body.meta);
};

// GET /priority-users/:id
const getUser = async (req, res) => {
  const body = await callPriorityCharge(`users/${encodeURIComponent(req.params.id)}`);
  return success(res, body.data);
};

module.exports = { usersSummary, listUsers, getUser };
