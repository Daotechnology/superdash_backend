'use strict';

const { Role } = require('../../models/role');
const { PERMISSIONS, catalog, normalize } = require('../../models/permissions');
const { User } = require('../../models/user');
const { NotFoundError, ConflictError } = require('../../utils/errors');
const { success, created, noContent } = require('../../utils/response');
const { recordAudit } = require('../../services/audit');
const logger = require('../../utils/logger');

const shapeRole = (role, userCount) => ({
  id: role._id,
  name: role.name,
  description: role.description,
  permissions: role.permissions,
  is_system: role.is_system,
  user_count: userCount ?? 0,
  created_at: role.createdAt,
  updated_at: role.updatedAt,
});

// GET /roles/permissions — the full permission catalog, grouped by module,
// so the role editor builds its checkboxes from this instead of hardcoding
// them. `permissions` is the same set as a flat list of keys.
const getPermissionCatalog = async (req, res) => success(res, {
  modules: catalog(),
  permissions: PERMISSIONS,
});

// GET /roles
const listRoles = async (req, res) => {
  const roles = await Role.find().sort({ createdAt: 1 }).lean();
  const counts = await User.aggregate([
    { $group: { _id: '$role_id', count: { $sum: 1 } } },
  ]);
  const countByRole = Object.fromEntries(counts.map((c) => [String(c._id), c.count]));

  return success(res, roles.map((r) => shapeRole(r, countByRole[String(r._id)])));
};

// GET /roles/:id — the role detail panel: the role, whether it is full
// access, and every user assigned to it.
const getRole = async (req, res) => {
  const role = await Role.findById(req.params.id).lean();
  if (!role) throw new NotFoundError('Role not found');

  const users = await User.find({ role_id: role._id })
    .select('name email status')
    .sort({ name: 1, email: 1 })
    .lean();

  return success(res, {
    ...shapeRole(role, users.length),
    full_access: (role.permissions ?? []).includes('*'),
    users: users.map((u) => ({
      id: u._id, name: u.name ?? null, email: u.email, status: u.status,
    })),
  });
};

// POST /roles
const createRole = async (req, res) => {
  const existing = await Role.findOne({ name: req.body.name });
  if (existing) throw new ConflictError('A role with this name already exists');

  const role = await Role.create({ ...req.body, permissions: normalize(req.body.permissions) });
  recordAudit({
    actor: req.user,
    action: 'role.created',
    targetType: 'role',
    targetId: role._id,
    targetLabel: role.name,
  });
  return created(res, shapeRole(role, 0), 'Role created');
};

// PATCH /roles/:id
const updateRole = async (req, res) => {
  const role = await Role.findById(req.params.id);
  if (!role) throw new NotFoundError('Role not found');
  if (role.is_system && req.body.name && req.body.name !== role.name) {
    throw new ConflictError('System Admin and Operator are system roles and can\'t be renamed');
  }
  if (req.body.name && req.body.name !== role.name) {
    const clash = await Role.findOne({ name: req.body.name, _id: { $ne: role._id } });
    if (clash) throw new ConflictError('A role with this name already exists');
  }

  Object.assign(role, req.body);
  if (req.body.permissions) role.permissions = normalize(req.body.permissions);
  await role.save();

  const userCount = await User.countDocuments({ role_id: role._id });
  recordAudit({
    actor: req.user,
    action: 'role.updated',
    targetType: 'role',
    targetId: role._id,
    targetLabel: role.name,
    metadata: { changes: req.body },
  });
  const ignored = req.ignoredFields ?? [];
  if (ignored.length) {
    logger.warn({ role_id: String(role._id), ignored_fields: ignored }, 'role update: ignored unknown fields');
  }
  return success(
    res,
    { ...shapeRole(role, userCount), ...(ignored.length && { ignored_fields: ignored }) },
    ignored.length ? `Role updated; ignored unknown fields: ${ignored.join(', ')}` : 'Role updated',
  );
};

// DELETE /roles/:id
const deleteRole = async (req, res) => {
  const role = await Role.findById(req.params.id);
  if (!role) throw new NotFoundError('Role not found');
  if (role.is_system) {
    throw new ConflictError('System Admin and Operator are system roles and can\'t be deleted');
  }
  const userCount = await User.countDocuments({ role_id: role._id });
  if (userCount > 0) {
    throw new ConflictError(`Cannot delete a role with ${userCount} user(s) assigned to it`);
  }

  await role.deleteOne();
  recordAudit({
    actor: req.user,
    action: 'role.deleted',
    targetType: 'role',
    targetId: role._id,
    targetLabel: role.name,
  });
  return noContent(res);
};

module.exports = {
  getPermissionCatalog, listRoles, getRole, createRole, updateRole, deleteRole,
};
