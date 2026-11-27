'use strict';

const { Router } = require('express');
const Joi = require('joi');
const charging = require('./chargingOperations');
const swap = require('./swapOperations');
const batteryHealth = require('./batteryHealth');
const { validate } = require('../../middlewares/validate');
const { authenticate, requirePermission: can } = require('../../middlewares/auth');
const { loadStationScope } = require('../../middlewares/stationScope');
const { success } = require('../../utils/response');

const router = Router();

router.use(authenticate, can('reports.view'), loadStationScope);

const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/)
  .messages({ 'string.pattern.base': '{#label} must be YYYY-MM-DD' });

const reportQuery = Joi.object({
  period: Joi.string().valid('today', 'week', 'month', 'custom').default('today'),
  from: date.when('period', { is: 'custom', then: Joi.required() }),
  to: date.when('period', { is: 'custom', then: Joi.required() }),
  format: Joi.string().valid('json', 'csv').default('json'),
});

// ?period=today|week|month|custom&from=&to=&format=json|csv
const serve = (name, build, toCsv) => async (req, res) => {
  const report = await build(req);
  if (req.query.format === 'csv') {
    const day = (d) => d.toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}-${day(report.from)}-to-${day(report.to)}.csv"`);
    return res.send(toCsv(report));
  }
  return success(res, report);
};

router.get(
  '/charging-operations',
  validate(reportQuery, 'query'),
  serve('charging-operations', charging.buildChargingOperationsReport, charging.toCsv),
);
router.get(
  '/swap-operations',
  validate(reportQuery, 'query'),
  serve('swap-operations', swap.buildSwapOperationsReport, swap.toCsv),
);

router.get(
  '/battery-health',
  validate(reportQuery, 'query'),
  serve('battery-health', batteryHealth.buildBatteryHealthReport, batteryHealth.toCsv),
);

module.exports = router;
