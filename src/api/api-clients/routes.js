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
const { authenticate, requirePermission: can } = require('../../middlewares/auth');

const router = Router();

router.use(authenticate);

router.get('/scopes', can('api_clients.view'), listScopes);
router.get('/', can('api_clients.view'), listClients);
router.post('/', can('api_clients.create'), validate(createApiClientSchema), issueClient);
router.get('/:id', can('api_clients.view'), getClient);
router.patch('/:id', can('api_clients.edit'), validate(updateApiClientSchema), updateClient);
router.post('/:id/rotate', can('api_clients.rotate'), rotateClientKey);
router.delete('/:id', can('api_clients.revoke'), validate(revokeApiClientSchema), revokeClient);

module.exports = router;
