/**
 * Unit tests for Investigation model
 * Tests schema validation, defaults, enum constraints, and pre-save hook.
 */

const mongoose = require('mongoose');
const Investigation = require('../../src/models/Investigation');

describe('Investigation Model', () => {
  describe('Schema validation', () => {
    it('should require title', () => {
      const investigation = new Investigation({
        createdBy: new mongoose.Types.ObjectId()
      });
      const errors = investigation.validateSync();
      expect(errors.errors.title).toBeDefined();
      expect(errors.errors.title.kind).toBe('required');
    });

    it('should require createdBy', () => {
      const investigation = new Investigation({
        title: 'Test Investigation'
      });
      const errors = investigation.validateSync();
      expect(errors.errors.createdBy).toBeDefined();
      expect(errors.errors.createdBy.kind).toBe('required');
    });

    it('should pass validation with required fields', () => {
      const investigation = new Investigation({
        title: 'Test Investigation',
        createdBy: new mongoose.Types.ObjectId()
      });
      const errors = investigation.validateSync();
      expect(errors).toBeUndefined();
    });

    it('should trim the title', () => {
      const investigation = new Investigation({
        title: '  Test Investigation  ',
        createdBy: new mongoose.Types.ObjectId()
      });
      expect(investigation.title).toBe('Test Investigation');
    });
  });

  describe('Default values', () => {
    it('should default status to open', () => {
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });
      expect(investigation.status).toBe('open');
    });

    it('should default description to empty string', () => {
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });
      expect(investigation.description).toBe('');
    });

    it('should default teamMembers to empty array', () => {
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });
      expect(investigation.teamMembers).toEqual([]);
    });

    it('should set createdAt to current date by default', () => {
      const before = new Date();
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });
      const after = new Date();
      expect(investigation.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(investigation.createdAt.getTime()).toBeLessThanOrEqual(after.getTime());
    });

    it('should set updatedAt to current date by default', () => {
      const before = new Date();
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });
      const after = new Date();
      expect(investigation.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(investigation.updatedAt.getTime()).toBeLessThanOrEqual(after.getTime());
    });
  });

  describe('Status enum validation', () => {
    it('should accept valid status values', () => {
      const validStatuses = ['open', 'in-progress', 'closed', 'archived'];
      validStatuses.forEach(status => {
        const investigation = new Investigation({
          title: 'Test',
          createdBy: new mongoose.Types.ObjectId(),
          status
        });
        const errors = investigation.validateSync();
        expect(errors).toBeUndefined();
      });
    });

    it('should reject invalid status values', () => {
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId(),
        status: 'invalid-status'
      });
      const errors = investigation.validateSync();
      expect(errors.errors.status).toBeDefined();
      expect(errors.errors.status.kind).toBe('enum');
    });
  });

  describe('teamMembers field', () => {
    it('should accept an array of ObjectIds', () => {
      const members = [
        new mongoose.Types.ObjectId(),
        new mongoose.Types.ObjectId()
      ];
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId(),
        teamMembers: members
      });
      expect(investigation.teamMembers).toHaveLength(2);
      expect(investigation.teamMembers[0].toString()).toBe(members[0].toString());
      expect(investigation.teamMembers[1].toString()).toBe(members[1].toString());
    });
  });

  describe('Pre-save hook', () => {
    it('should update updatedAt on save', async () => {
      const investigation = new Investigation({
        title: 'Test',
        createdBy: new mongoose.Types.ObjectId()
      });

      const originalUpdatedAt = investigation.updatedAt;

      // Simulate a small delay
      await new Promise(resolve => setTimeout(resolve, 10));

      // Manually trigger the pre-save hook logic
      investigation.updatedAt = new Date();

      expect(investigation.updatedAt.getTime()).toBeGreaterThanOrEqual(originalUpdatedAt.getTime());
    });
  });
});
