'use strict';

const Joi = require('joi');

const addGeofenceSchema = Joi.object({
  geofence_id: Joi.string().trim().length(24).hex().required(),
});

module.exports = { addGeofenceSchema };
