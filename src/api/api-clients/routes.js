'use strict';

const { Router } = require('express');
const {
  listScopes, listClients, issueClient, getClient,
  updateClient, rotateClientKey, revokeClient,
} = require('./controller');
const { validate } = require('../../middlewares/validate');
const {
  createApiClientSchema, updateApiClientSchema, revokeApiClientSchema,
} = require('./schema');
const { authenticate, requirePermission } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate, requirePermission('api_clients:manage'));

router.get('/scopes', listScopes);
router.get('/', listClients);
router.post('/', validate(createApiClientSchema), issueClient);
router.get('/:id', getClient);
router.patch('/:id', validate(updateApiClientSchema), updateClient);
router.post('/:id/rotate', rotateClientKey);
router.delete('/:id', validate(revokeApiClientSchema), revokeClient);

module.exports = router;
