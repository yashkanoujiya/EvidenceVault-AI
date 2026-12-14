/**
 * Express Application Setup
 * Configures middleware, security headers, body parsing, and base routes.
 */

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const dotenv = require('dotenv');
const { v4: uuidv4 } = require('uuid');
const appConfig = require('./config/app.config');

// Load environment variables
dotenv.config();

const app = express();

// Assign a unique request ID to each incoming request
app.use((req, res, next) => {
  req.requestId = uuidv4();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});

// Security middleware
app.use(helmet());

// CORS configuration
app.use(cors({
  origin: appConfig.corsOrigin,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    requestId: req.requestId
  });
});

// Routes
const authRoutes = require('./routes/auth.routes');
const evidenceRoutes = require('./routes/evidence.routes');
const blockchainRoutes = require('./routes/blockchain.routes');
const reportRoutes = require('./routes/report.routes');
const investigationRoutes = require('./routes/investigation.routes');
const usersRoutes = require('./routes/users.routes');
const onboardingRoutes = require('./routes/onboarding.routes');
const analysisRoutes = require('./routes/analysis.routes');
const auditRoutes = require('./routes/audit.routes');
const searchRoutes = require('./routes/search.routes');
const sessionRoutes = require('./routes/session.routes');
const notificationsRoutes = require('./routes/notifications.routes');
app.use('/api/auth', authRoutes);
app.use('/api/evidence', evidenceRoutes);
app.use('/api/blockchain', blockchainRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/investigations', investigationRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/onboarding', onboardingRoutes);
app.use('/api/analysis', analysisRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/session', sessionRoutes);
app.use('/api/notifications', notificationsRoutes);

// Catch-all for unmatched /api/* routes — return JSON instead of HTML
app.use('/api/*', (req, res) => {
  res.status(404).json({
    error: `Cannot ${req.method} ${req.originalUrl}`,
    code: 'NOT_FOUND'
  });
});

// Global error handler (must be registered AFTER all routes)
const errorHandler = require('./middleware/errorHandler.middleware');
app.use(errorHandler);

// Export app for testing and server startup
module.exports = app;
