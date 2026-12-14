/**
 * Server Entry Point
 * Starts the Express application and listens on the configured port.
 * Separated from app.js to allow importing the app without starting the server (for testing).
 *
 * IMPORTANT: dotenv MUST be loaded before any other require so that
 * `app.config.js` captures the correct values from `.env` at module
 * evaluation time. Loading it later (e.g. inside `app.js`) leaves the
 * config object populated from a still-empty `process.env`, which causes
 * the auth-onboarding-completion startup validators to fail spuriously.
 */
require('dotenv').config();

const app = require('./app');
const appConfig = require('./config/app.config');
const { connectDB, disconnectDB } = require('./config/db.config');
const sessionService = require('./services/session.service');

const PORT = appConfig.port;

async function startServer() {
  // Validate startup-required configuration before binding the HTTP server
  // (auth-onboarding-completion Requirements 1.12, 5.10). On invalid
  // configuration the process exits non-zero and never accepts requests.
  try {
    appConfig.validate();
  } catch (err) {
    console.error('[EvidenceVault AI] Configuration error:', err.message);
    process.exit(1);
  }

  try {
    await connectDB();

    // Start the defensive SessionRevocation prune sweep (Requirement 3.13).
    // The TTL index handles the common case; this interval is a backstop
    // that runs every SESSION_REVOCATION_PRUNE_INTERVAL_HOURS (default 6h).
    // The schedule is torn down in the SIGTERM/SIGINT handlers below.
    sessionService.startPruneSchedule();
    const stopWorker = require('./services/evidence.worker').startWorker();

    const server = app.listen(PORT, () => {
      console.log(`[EvidenceVault AI] Server running on port ${PORT} in ${appConfig.nodeEnv} mode`);
    });

    // Graceful shutdown handling
    const shutdown = async (signal) => {
      console.log(`[EvidenceVault AI] ${signal} received. Shutting down gracefully...`);
      stopWorker();
      sessionService.stopPruneSchedule();
      server.close(async () => {
        await disconnectDB();
        console.log('[EvidenceVault AI] Server closed.');
        process.exit(0);
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    return server;
  } catch (err) {
    console.error('[EvidenceVault AI] Failed to start server:', err.message);
    process.exit(1);
  }
}

const serverPromise = startServer();

module.exports = serverPromise;
