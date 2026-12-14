/**
 * AI Module Configuration
 * Python FastAPI service connection settings
 */

const aiConfig = {
  serviceUrl: process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000',
  analyzeEndpoint: '/analyze',
  healthEndpoint: '/health',
  timeoutMs: parseInt(process.env.AI_TIMEOUT_MS, 10) || 120000,
  retryAttempts: parseInt(process.env.AI_RETRY_ATTEMPTS, 10) || 1
};

module.exports = aiConfig;
