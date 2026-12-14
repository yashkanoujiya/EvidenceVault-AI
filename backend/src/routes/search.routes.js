/**
 * Search Routes
 * GET /api/search — global cross-entity search behind auth + per-IP rate limit.
 */

const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { searchRateLimit } = require('../middleware/rateLimit.middleware');
const { search } = require('../controllers/search.controller');

router.get('/', searchRateLimit, auth, search);

module.exports = router;
