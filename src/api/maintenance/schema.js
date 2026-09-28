'use strict';

const Joi = require('joi');

const objectId = Joi.string().trim().length(24).hex();

// URLs only, up to 10 — see models/maintenance.js's images field comment.
const images = Joi.array().items(Joi.string().trim().uri().max(2000)).max(10);

const createTaskSchema = Joi.object({
  station_id: objectId.required(),
  cabinet_id: objectId.allow(null),
  charge_box_id: objectId.allow(null),
  title: Joi.string().trim().min(1).max(200).required(),
  description: Joi.string().trim().max(1000).allow('', null),
  images,
  type: Joi.string().valid('inspection', 'hardware', 'repair', 'inventory').required(),
  assigned_to: Joi.string().trim().min(1).max(100).required(),
  due_date: Joi.date().iso().required(),
  priority: Joi.string().valid('normal', 'urgent'),
})
  // A task targets the station alone, or one specific asset within it —
  // never a cabinet AND a charge box at once.
  .custom((value, helpers) => {
    if (value.cabinet_id && value.charge_box_id) {
      return helpers.message('cabinet_id and charge_box_id cannot both be set');
    }
    return value;
  });

const updateTaskSchema = Joi.object({
  station_id: objectId,
  cabinet_id: objectId.allow(null),
  charge_box_id: objectId.allow(null),
  title: Joi.string().trim().min(1).max(200),
  description: Joi.string().trim().max(1000).allow('', null),
  images,
  type: Joi.string().valid('inspection', 'hardware', 'repair', 'inventory'),
  assigned_to: Joi.string().trim().min(1).max(100),
  due_date: Joi.date().iso(),
  priority: Joi.string().valid('normal', 'urgent'),
  status: Joi.string().valid('scheduled', 'in_progress', 'completed'),
}).custom((value, helpers) => {
  if (value.cabinet_id && value.charge_box_id) {
    return helpers.message('cabinet_id and charge_box_id cannot both be set');
  }
  return value;
});

module.exports = { createTaskSchema, updateTaskSchema };
