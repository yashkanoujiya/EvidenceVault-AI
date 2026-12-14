/**
 * Database Configuration
 * MongoDB connection management with Mongoose ODM.
 * Provides connection pooling, reconnection logic, and event handlers.
 */

const mongoose = require('mongoose');

const dbConfig = {
  uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/evidencevault',
  options: {
    maxPoolSize: parseInt(process.env.DB_POOL_SIZE, 10) || 10,
    serverSelectionTimeoutMS: parseInt(process.env.DB_SERVER_SELECTION_TIMEOUT, 10) || 5000,
    socketTimeoutMS: parseInt(process.env.DB_SOCKET_TIMEOUT, 10) || 45000,
    retryWrites: true,
    w: 'majority'
  }
};

/**
 * Reconnection configuration
 */
const RECONNECT_INTERVAL_MS = 5000;
const MAX_RECONNECT_ATTEMPTS = 10;

let reconnectAttempts = 0;
let reconnectTimer = null;

/**
 * Attempt to reconnect to MongoDB with bounded retries.
 * Uses a fixed interval between attempts and stops after MAX_RECONNECT_ATTEMPTS.
 */
function scheduleReconnect() {
  if (reconnectTimer) return;
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    console.error(
      `[DB] Max reconnection attempts (${MAX_RECONNECT_ATTEMPTS}) reached. Giving up.`
    );
    return;
  }

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    reconnectAttempts++;
    console.log(
      `[DB] Reconnection attempt ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS}...`
    );
    try {
      await mongoose.connect(dbConfig.uri, dbConfig.options);
    } catch (err) {
      console.error(`[DB] Reconnection attempt ${reconnectAttempts} failed:`, err.message);
      scheduleReconnect();
    }
  }, RECONNECT_INTERVAL_MS);
}

/**
 * Register Mongoose connection event handlers.
 * Handles error, disconnected, reconnected, and connected states.
 */
function registerConnectionEvents() {
  const connection = mongoose.connection;

  connection.on('connected', () => {
    reconnectAttempts = 0;
    console.log('[DB] MongoDB connected successfully');
  });

  connection.on('error', (err) => {
    console.error('[DB] MongoDB connection error:', err.message);
  });

  connection.on('disconnected', () => {
    console.warn('[DB] MongoDB disconnected');
    scheduleReconnect();
  });

  connection.on('reconnected', () => {
    reconnectAttempts = 0;
    console.log('[DB] MongoDB reconnected successfully');
  });
}

/**
 * Connect to MongoDB using Mongoose.
 * Registers event handlers and establishes the initial connection.
 * @returns {Promise<typeof mongoose>} The Mongoose instance once connected.
 */
async function connectDB() {
  registerConnectionEvents();

  try {
    await mongoose.connect(dbConfig.uri, dbConfig.options);
    return mongoose;
  } catch (err) {
    console.error('[DB] Initial MongoDB connection failed:', err.message);
    scheduleReconnect();
    throw err;
  }
}

/**
 * Disconnect from MongoDB gracefully.
 * Clears any pending reconnection timers.
 * @returns {Promise<void>}
 */
async function disconnectDB() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  await mongoose.disconnect();
  console.log('[DB] MongoDB disconnected gracefully');
}

/**
 * Get the current Mongoose connection state.
 * @returns {{ readyState: number, stateName: string }}
 */
function getConnectionState() {
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting'
  };
  const readyState = mongoose.connection.readyState;
  return {
    readyState,
    stateName: states[readyState] || 'unknown'
  };
}

module.exports = {
  dbConfig,
  connectDB,
  disconnectDB,
  getConnectionState
};
