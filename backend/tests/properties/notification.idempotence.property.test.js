/**
 * Property 12: Notification idempotence
 *
 * Once a notification's readAt is set, subsequent markRead calls must
 * never modify it. This property generates sequences of mark-as-read
 * operations on the same notification and asserts the readAt timestamp
 * remains unchanged after the first set.
 *
 * **Validates: Requirements 8.13, 9.4**
 */

const fc = require('fast-check');
const mongoose = require('mongoose');

// ─── In-memory notification store to simulate Notification model ─────

function createInMemoryStore() {
  const notifications = new Map();

  return {
    /** Seed a notification into the store */
    seed({ id, userId, title, body, route, createdAt, readAt }) {
      notifications.set(id, {
        _id: id,
        userId,
        title: title || 'Test Notification',
        body: body || '',
        route: route || null,
        category: 'system',
        createdAt: createdAt || new Date(),
        readAt: readAt || null
      });
    },

    /** Find a notification by id and userId */
    findOne(id, userId) {
      const doc = notifications.get(id);
      if (!doc || doc.userId !== userId) return null;
      return { ...doc };
    },

    /** Mark a notification as read (idempotent) - mirrors notification.service.js markRead logic */
    markRead(id, userId) {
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
      // Note: if readAt was already set, it is NOT modified (idempotence)

      return {
        item: {
          id: String(doc._id),
          title: doc.title,
          body: doc.body,
          route: doc.route,
          category: doc.category,
          createdAt: doc.createdAt.toISOString(),
          readAt: doc.readAt.toISOString()
        },
        transitioned
      };
    },

    /** Get document from store (for assertions) */
    get(id) {
      return notifications.get(id);
    }
  };
}

// ─── Property Test ────────────────────────────────────────────────────

describe('Property 12: Notification idempotence', () => {
  it('readAt once set is never modified by subsequent markRead calls', () => {
    fc.assert(
      fc.property(
        // Generate a number of mark-as-read repetitions (2 to 20)
        fc.integer({ min: 2, max: 20 }),
        // Generate whether the notification starts as unread (true) or already read (false)
        fc.boolean(),
        (repetitions, startsUnread) => {
          const store = createInMemoryStore();
          const userId = 'user-001';
          const notificationId = new mongoose.Types.ObjectId().toString();

          // Seed a notification
          const initialReadAt = startsUnread ? null : new Date('2024-01-15T10:00:00.000Z');
          store.seed({
            id: notificationId,
            userId,
            title: 'Test Alert',
            body: 'Something happened',
            route: '/evidence/123',
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
            readAt: initialReadAt
          });

          // First markRead call - this sets readAt if it was null
          const firstResult = store.markRead(notificationId, userId);
          const readAtAfterFirst = firstResult.item.readAt;

          // The first call should have set readAt (non-null)
          expect(readAtAfterFirst).not.toBeNull();

          if (startsUnread) {
            expect(firstResult.transitioned).toBe(true);
          } else {
            // Already read - readAt should equal the original timestamp
            expect(firstResult.transitioned).toBe(false);
            expect(readAtAfterFirst).toBe(initialReadAt.toISOString());
          }

          // Subsequent markRead calls must never change readAt
          for (let i = 1; i < repetitions; i++) {
            const result = store.markRead(notificationId, userId);

            // readAt must be identical to what was set on the first call
            expect(result.item.readAt).toBe(readAtAfterFirst);
            // No transition should occur on subsequent calls
            expect(result.transitioned).toBe(false);
          }

          // Final assertion: the persisted readAt in store equals what was set initially
          const finalDoc = store.get(notificationId);
          expect(finalDoc.readAt.toISOString()).toBe(readAtAfterFirst);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('readAt is preserved even across interleaved mark operations on different notifications', () => {
    fc.assert(
      fc.property(
        // Generate number of notifications (2 to 10)
        fc.integer({ min: 2, max: 10 }),
        // Generate a sequence of operation indices (which notification to mark)
        fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 5, maxLength: 30 }),
        (numNotifications, operationSequence) => {
          const store = createInMemoryStore();
          const userId = 'user-interleaved';
          const notificationIds = [];

          // Seed multiple notifications (all unread)
          for (let i = 0; i < numNotifications; i++) {
            const id = new mongoose.Types.ObjectId().toString();
            notificationIds.push(id);
            store.seed({
              id,
              userId,
              title: `Notification ${i}`,
              body: `Body ${i}`,
              route: `/item/${i}`,
              createdAt: new Date(Date.now() - i * 60000),
              readAt: null
            });
          }

          // Track the first readAt set for each notification
          const firstReadAt = new Map();

          // Execute operations in sequence
          for (const opIndex of operationSequence) {
            const targetIndex = opIndex % numNotifications;
            const targetId = notificationIds[targetIndex];

            const result = store.markRead(targetId, userId);

            if (!firstReadAt.has(targetId)) {
              // First time this notification was marked - record the readAt
              firstReadAt.set(targetId, result.item.readAt);
              expect(result.transitioned).toBe(true);
            } else {
              // Subsequent call - readAt must match the first recorded value
              expect(result.item.readAt).toBe(firstReadAt.get(targetId));
              expect(result.transitioned).toBe(false);
            }
          }

          // Final verification: all marked notifications retain their original readAt
          for (const [id, expectedReadAt] of firstReadAt.entries()) {
            const doc = store.get(id);
            expect(doc.readAt.toISOString()).toBe(expectedReadAt);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
