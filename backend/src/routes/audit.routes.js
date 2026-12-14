/**
 * Audit Routes
 *
 * Read-only surface for the immutable audit log. Mounted at `/api/audit`.
 * The `view_audit` permission is granted by the RBAC matrix to the
 * `reviewer` and `admin` roles only; investigators receive HTTP 403.
 *
 *   GET /api/audit                  → listAuditLogs
 *
 * Query params: actionType, userId, resourceType, resourceId,
 *               startDate, endDate, page, pageSize.
 *
 * See `audit.controller#listAuditLogs` for the response envelope.
 */

'use strict';

const express = require('express');
const router = express.Router();

const auth = require('../middleware/auth.middleware');
const rbac = require('../middleware/rbac.middleware');
const auditController = require('../controllers/audit.controller');

router.get(
  '/',
  auth,
  rbac({ permissions: ['view_audit'] }),
  auditController.listAuditLogs
);

module.exports = router;
