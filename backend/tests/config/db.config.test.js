/**
 * Unit tests for db.config.js
 * Tests MongoDB connection configuration, event handlers, and reconnection logic.
 */

let mongoose;
let connectDB, disconnectDB, getConnectionState, dbConfig;

beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers();

  // Set up mongoose mock before requiring db.config
  jest.doMock('mongoose', () => {
    const EventEmitter = require('events');
    const mockConnection = new EventEmitter();
    mockConnection.readyState = 0;

    return {
      connect: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn().mockResolvedValue(undefined),
      connection: mockConnection
    };
  });

  // Now require both - they share the same mock
  mongoose = require('mongoose');
  const dbModule = require('../../src/config/db.config');
  connectDB = dbModule.connectDB;
  disconnectDB = dbModule.disconnectDB;
  getConnectionState = dbModule.getConnectionState;
  dbConfig = dbModule.dbConfig;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('db.config', () => {
  describe('dbConfig object', () => {
    it('should have a default MongoDB URI', () => {
      expect(dbConfig.uri).toBe('mongodb://localhost:27017/evidencevault');
    });

    it('should have connection pool options', () => {
      expect(dbConfig.options.maxPoolSize).toBe(10);
      expect(dbConfig.options.serverSelectionTimeoutMS).toBe(5000);
      expect(dbConfig.options.socketTimeoutMS).toBe(45000);
      expect(dbConfig.options.retryWrites).toBe(true);
      expect(dbConfig.options.w).toBe('majority');
    });

    it('should use environment variables when set', () => {
      jest.resetModules();
      process.env.MONGODB_URI = 'mongodb://custom:27017/testdb';
      process.env.DB_POOL_SIZE = '20';
      process.env.DB_SERVER_SELECTION_TIMEOUT = '10000';
      process.env.DB_SOCKET_TIMEOUT = '60000';

      jest.doMock('mongoose', () => {
        const EventEmitter = require('events');
        const mockConnection = new EventEmitter();
        mockConnection.readyState = 0;
        return {
          connect: jest.fn().mockResolvedValue(undefined),
          disconnect: jest.fn().mockResolvedValue(undefined),
          connection: mockConnection
        };
      });

      const { dbConfig: freshConfig } = require('../../src/config/db.config');
      expect(freshConfig.uri).toBe('mongodb://custom:27017/testdb');
      expect(freshConfig.options.maxPoolSize).toBe(20);
      expect(freshConfig.options.serverSelectionTimeoutMS).toBe(10000);
      expect(freshConfig.options.socketTimeoutMS).toBe(60000);

      delete process.env.MONGODB_URI;
      delete process.env.DB_POOL_SIZE;
      delete process.env.DB_SERVER_SELECTION_TIMEOUT;
      delete process.env.DB_SOCKET_TIMEOUT;
    });
  });

  describe('connectDB', () => {
    it('should call mongoose.connect with correct URI and options', async () => {
      await connectDB();
      expect(mongoose.connect).toHaveBeenCalledWith(dbConfig.uri, dbConfig.options);
    });

    it('should return mongoose instance on successful connection', async () => {
      const result = await connectDB();
      expect(result).toBe(mongoose);
    });

    it('should throw on initial connection failure', async () => {
      mongoose.connect.mockRejectedValueOnce(new Error('Connection refused'));
      await expect(connectDB()).rejects.toThrow('Connection refused');
    });
  });

  describe('disconnectDB', () => {
    it('should call mongoose.disconnect', async () => {
      await disconnectDB();
      expect(mongoose.disconnect).toHaveBeenCalled();
    });
  });

  describe('getConnectionState', () => {
    it('should return disconnected state when readyState is 0', () => {
      mongoose.connection.readyState = 0;
      const state = getConnectionState();
      expect(state.readyState).toBe(0);
      expect(state.stateName).toBe('disconnected');
    });

    it('should return connected state when readyState is 1', () => {
      mongoose.connection.readyState = 1;
      const state = getConnectionState();
      expect(state.readyState).toBe(1);
      expect(state.stateName).toBe('connected');
    });

    it('should return connecting state when readyState is 2', () => {
      mongoose.connection.readyState = 2;
      const state = getConnectionState();
      expect(state.readyState).toBe(2);
      expect(state.stateName).toBe('connecting');
    });

    it('should return disconnecting state when readyState is 3', () => {
      mongoose.connection.readyState = 3;
      const state = getConnectionState();
      expect(state.readyState).toBe(3);
      expect(state.stateName).toBe('disconnecting');
    });
  });

  describe('connection event handlers', () => {
    it('should log on connected event', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      await connectDB();
      mongoose.connection.emit('connected');
      expect(consoleSpy).toHaveBeenCalledWith('[DB] MongoDB connected successfully');
      consoleSpy.mockRestore();
    });

    it('should log on error event', async () => {
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();
      await connectDB();
      mongoose.connection.emit('error', new Error('Something went wrong'));
      expect(consoleSpy).toHaveBeenCalledWith(
        '[DB] MongoDB connection error:',
        'Something went wrong'
      );
      consoleSpy.mockRestore();
    });

    it('should log on disconnected event and schedule reconnect', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();
      jest.spyOn(console, 'log').mockImplementation();
      await connectDB();
      mongoose.connection.emit('disconnected');
      expect(consoleSpy).toHaveBeenCalledWith('[DB] MongoDB disconnected');
      consoleSpy.mockRestore();
      console.log.mockRestore();
    });

    it('should log on reconnected event', async () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation();
      await connectDB();
      mongoose.connection.emit('reconnected');
      expect(consoleSpy).toHaveBeenCalledWith('[DB] MongoDB reconnected successfully');
      consoleSpy.mockRestore();
    });

    it('should attempt reconnection after disconnect event', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      jest.spyOn(console, 'log').mockImplementation();

      await connectDB();
      mongoose.connect.mockClear();
      mongoose.connect.mockResolvedValueOnce(undefined);

      mongoose.connection.emit('disconnected');

      // Advance timer to trigger reconnect
      await jest.advanceTimersByTimeAsync(5000);

      expect(mongoose.connect).toHaveBeenCalledWith(dbConfig.uri, dbConfig.options);

      console.warn.mockRestore();
      console.log.mockRestore();
    });

    it('should stop reconnecting after max attempts', async () => {
      jest.spyOn(console, 'warn').mockImplementation();
      jest.spyOn(console, 'log').mockImplementation();
      jest.spyOn(console, 'error').mockImplementation();

      await connectDB();
      mongoose.connect.mockClear();

      // Fail all reconnection attempts
      mongoose.connect.mockRejectedValue(new Error('Connection refused'));

      mongoose.connection.emit('disconnected');

      // Advance through all 10 reconnection attempts
      for (let i = 0; i < 10; i++) {
        await jest.advanceTimersByTimeAsync(5000);
      }

      // After max attempts, the error message should indicate giving up
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('Max reconnection attempts')
      );

      console.warn.mockRestore();
      console.log.mockRestore();
      console.error.mockRestore();
    });
  });
});
