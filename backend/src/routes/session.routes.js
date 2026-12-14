/**
 * Session Info Routes
 * GET /api/session/info — clearance + node + encryption metadata for the
 * authenticated user.
 */

const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { getInfo } = require('../controllers/session.controller');

router.get('/info', auth, getInfo);

module.exports = router;
