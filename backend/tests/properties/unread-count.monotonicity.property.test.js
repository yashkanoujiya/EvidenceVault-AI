/**
 * Property 10/11: Unread-count consistency and round-trip
 *
 * Generates sequences of mark-as-read operations and asserts:
 * 1. unreadCount is monotonically non-increasing (it never goes up when
 *    only mark-read operations are applied, with no new notifications created)
 * 2. unreadCount matches the length of the unreadOnly=true list at every step
 *
 * **Validates: Requirements 7.8, 9.1, 9.2**
 */

const fc = require('fast-check');
const mongoose = require('mongoose');

// ─── In-memory notification store simulating the Notification model ───

function createNotificationStore() {
  const notifications = new Map();

  return {
    /** Seed a notification */
    seed({ id, userId, title, body, route, createdAt, readAt }) {
      notifications.set(id, {
        _id: id,
        userId,
        title: title || 'Notification',
        body: body || '',
        route: route || null,
        category: 'system',
        createdAt: createdAt || new Date(),
        readAt: readAt || null
      });
    },

    /** List notifications for a user, optionally unread only */
    list({ userId, unreadOnly = false, limit = 50 }) {
      const results = [];
      for (const doc of notifications.values()) {
        if (doc.userId !== userId) continue;
        if (unreadOnly && doc.readAt !== null) continue;
        results.push(doc);
      }
      // Sort by createdAt descending
      results.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      return results.slice(0, limit);
    },

    /** Count unread notifications for a user */
    unreadCount({ userId }) {
      let count = 0;
      for (const doc of notifications.values()) {
        if (doc.userId === userId && doc.readAt === null) {
          count++;
        }
      }
      return count;
    },

    /** Mark a single notification as read (idempotent) */
    markRead({ userId, id }) {
      const doc = notifications.get(id);
      if (!doc || doc.userId !== userId) {
        const err = new Error('Notification not found');
        err.statusCode = 404;
        err.code = 'NOT_FOUND';
        throw err;
      }

      let transitioned = false;
      if (doc.readAt == null) {
        doc.readAt = new Date();
        transitioned = true;
      }

      return { transitioned };
    },

    /** Mark all unread notifications as read for a user */
    markAllRead({ userId }) {
      let updated = 0;
      const now = new Date();
      for (const doc of notifications.values()) {
        if (doc.userId === userId && doc.readAt === null) {
          doc.readAt = now;
          updated++;
        }
      }
      return { updated };
    },

    /** Get all notification IDs for a user */
    getIdsForUser(userId) {
      const ids = [];
      for (const doc of notifications.values()) {
        if (doc.userId === userId) ids.push(doc._id);
      }
      return ids;
    }
  };
}

// ─── Property Tests ───────────────────────────────────────────────────

describe('Property 10/11: Unread-count consistency and monotonicity', () => {
  it('unreadCount is monotonically non-increasing under mark-read sequences', () => {
    fc.assert(
      fc.property(
        // Number of initial unread notifications (1 to 30)
        fc.integer({ min: 1, max: 30 }),
        // Number of mark-read operations to perform (1 to 40)
        fc.integer({ min: 1, max: 40 }),
        // Seed for selecting which notification to mark on each step
        fc.array(fc.integer({ min: 0, max: 999 }), { minLength: 1, maxLength: 40 }),
        (numNotifications, numOps, opSeeds) => {
          const store = createNotificationStore();
          const userId = 'user-monotonic';

          // Seed unread notifications
          const ids = [];
          for (let i = 0; i < numNotifications; i++) {
            const id = new mongoose.Types.ObjectId().toString();
            ids.push(id);
            store.seed({
              id,
              userId,
              title: `Notification ${i}`,
              createdAt: new Date(Date.now() - i * 1000),
              readAt: null
            });
          }

          // Initial unread count should equal the number of notifications seeded
          let previousCount = store.unreadCount({ userId });
          expect(previousCount).toBe(numNotifications);

          // Execute mark-read operations
          const actualOps = Math.min(numOps, opSeeds.length);
          for (let i = 0; i < actualOps; i++) {
            const targetIndex = opSeeds[i] % ids.length;
            const targetId = ids[targetIndex];

            store.markRead({ userId, id: targetId });

            const currentCount = store.unreadCount({ userId });

            // Monotonically non-increasing: currentCount <= previousCount
            expect(currentCount).toBeLessThanOrEqual(previousCount);

            previousCount = currentCount;
          }

          // Final count must be >= 0
          expect(store.unreadCount({ userId })).toBeGreaterThanOrEqual(0);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('unreadCount matches the length of the unreadOnly list at every step', () => {
    fc.assert(
      fc.property(
        // Number of notifications (mix of read and unread)
        fc.integer({ min: 1, max: 20 }),
        // Which notifications start as already-read (boolean per notification)
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        // Sequence of mark-read operation indices
        fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 1, maxLength: 25 }),
        (numNotifications, readStates, opIndices) => {
          const store = createNotificationStore();
          const userId = 'user-consistency';

          // Seed notifications (some may start as already read)
          const ids = [];
          for (let i = 0; i < numNotifications; i++) {
            const id = new mongoose.Types.ObjectId().toString();
            ids.push(id);
            const alreadyRead = i < readStates.length ? readStates[i] : false;
            store.seed({
              id,
              userId,
              title: `Notification ${i}`,
              createdAt: new Date(Date.now() - i * 1000),
              readAt: alreadyRead ? new Date(Date.now() - 86400000) : null
            });
          }

          // Verify consistency before any operations
          let count = store.unreadCount({ userId });
          let unreadList = store.list({ userId, unreadOnly: true, limit: 50 });
          expect(count).toBe(unreadList.length);

          // Execute mark-read operations and verify consistency after each
          for (const opIndex of opIndices) {
            const targetIndex = opIndex % ids.length;
            const targetId = ids[targetIndex];

            store.markRead({ userId, id: targetId });

            // After each mark operation, unreadCount must equal unreadOnly list length
            count = store.unreadCount({ userId });
            unreadList = store.list({ userId, unreadOnly: true, limit: 50 });
            expect(count).toBe(unreadList.length);
          }
        }
      ),
      { numRuns: 100 }
    );
  });

  it('markAllRead sets unreadCount to 0 and unreadOnly list to empty', () => {
    fc.assert(
      fc.property(
        // Number of initial notifications (0 to 30)
        fc.integer({ min: 0, max: 30 }),
        // Fraction that start as unread (0 to 100 percent)
        fc.integer({ min: 0, max: 100 }),
        (numNotifications, unreadPercent) => {
          const store = createNotificationStore();
          const userId = 'user-markall';

          // Seed notifications with varying read states
          for (let i = 0; i < numNotifications; i++) {
            const id = new mongoose.Types.ObjectId().toString();
            const isUnread = (i * 100) / Math.max(numNotifications, 1) < unreadPercent;
            store.seed({
              id,
              userId,
              title: `Notification ${i}`,
              createdAt: new Date(Date.now() - i * 1000),
              readAt: isUnread ? null : new Date()
            });
          }

          // Before markAllRead: verify consistency
          const countBefore = store.unreadCount({ userId });
          const listBefore = store.list({ userId, unreadOnly: true, limit: 50 });
          expect(countBefore).toBe(listBefore.length);

          // Execute markAllRead
          const result = store.markAllRead({ userId });
          expect(result.updated).toBe(countBefore);

          // After markAllRead: count must be 0 and unread list must be empty
          const countAfter = store.unreadCount({ userId });
          const listAfter = store.list({ userId, unreadOnly: true, limit: 50 });
          expect(countAfter).toBe(0);
          expect(listAfter.length).toBe(0);
        }
      ),
      { numRuns: 100 }
    );
  });
});
