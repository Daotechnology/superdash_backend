'use strict';

const { Router } = require('express');
const { proxyList, proxyObject } = require('./controller');
const {
  listQuerySchema,
  userIdParamSchema,
  loanIdParamSchema,
  scheduledDebitsQuerySchema,
} = require('./schema');
const { authenticate, requirePermission } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');

const router = Router();

// Driver PII, wallet balances and loan books — gated on its own permission
// rather than dashboard:view, so granting fleet visibility never grants
// access to drivers' money.
router.use(authenticate);

// One permission per area of the finance module (models/permissions.js).
// Every route below sits under exactly one of these prefixes.
router.use('/drivers', requirePermission('finance.view_drivers'));
router.use(['/swaps', '/charge-sessions', '/session-payments'], requirePermission('finance.view_sessions'));
router.use('/loans', requirePermission('finance.view_loans'));
router.use('/contributions', requirePermission('finance.view_contributions'));

const list = validate(listQuerySchema, 'query');
const byUser = validate(userIdParamSchema, 'params');

// Drivers (doc section 2). updated_since is the incremental-sync cursor.
router.get('/drivers', list, proxyList('drivers/'));
router.get('/drivers/:userId', byUser, proxyObject('drivers/:userId/'));
router.get('/drivers/:userId/wallet', byUser, proxyObject('drivers/:userId/wallet/'));
router.get('/drivers/:userId/transactions', byUser, list, proxyList('drivers/:userId/transactions/'));
router.get('/drivers/:userId/failed-debits', byUser, list, proxyList('drivers/:userId/failed-debits/'));

// Session registers with price/payment fields (section 3) and the payment
// confirmation feed (section 6). session_reference == aggregator order_no.
router.get('/swaps', list, proxyList('swaps/'));
router.get('/charge-sessions', list, proxyList('charge-sessions/'));
router.get('/session-payments', list, proxyList('session-payments/'));

// Loans (section 4). Static paths before /:loanId.
router.get('/loans', list, proxyList('loans/'));
router.get('/loans/summary', proxyObject('loans/summary/'));
router.get('/loans/repayments', list, proxyList('loans/repayments/'));
router.get('/loans/groups', list, proxyList('loans/groups/'));
router.get('/loans/scheduled-debits', validate(scheduledDebitsQuerySchema, 'query'), proxyObject('loans/scheduled-debits/'));
router.get('/loans/failed-debits', list, proxyList('loans/failed-debits/'));
router.get('/loans/:loanId', validate(loanIdParamSchema, 'params'), proxyObject('loans/:loanId/'));

// Contributions (section 5).
router.get('/contributions', list, proxyList('contributions/'));
router.get('/contributions/summary', proxyObject('contributions/summary/'));
router.get('/contributions/ledger', list, proxyList('contributions/ledger/'));
router.get('/contributions/groups', list, proxyList('contributions/groups/'));
router.get('/contributions/members/:userId', byUser, proxyObject('contributions/members/:userId/'));
router.get('/contributions/failed-debits', list, proxyList('contributions/failed-debits/'));

module.exports = router;
