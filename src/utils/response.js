'use strict';

const { StatusCodes } = require('http-status-codes');

const success = (res, data = null, message = 'Success', statusCode = StatusCodes.OK) => {
  return res.status(statusCode).json({ success: true, message, data });
};

const created = (res, data = null, message = 'Created') => {
  return success(res, data, message, StatusCodes.CREATED);
};

const noContent = (res) => {
  return res.status(StatusCodes.NO_CONTENT).send();
};

const paginated = (res, data, meta, message = 'Success') => {
  return res.status(StatusCodes.OK).json({
    success: true,
    message,
    data,
    meta: {
      page: meta.page,
      limit: meta.limit,
      total: meta.total,
      totalPages: Math.ceil(meta.total / meta.limit),
    },
  });
};

module.exports = { success, created, noContent, paginated };
