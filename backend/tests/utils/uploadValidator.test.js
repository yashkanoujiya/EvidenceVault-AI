const { validateUpload, isAllowedMimeType, MAX_FILE_SIZE } = require('../../src/utils/uploadValidator');

describe('UploadValidator', () => {
  describe('validateUpload', () => {
    describe('valid uploads', () => {
      it('should accept a valid image file within size limit', () => {
        const file = { size: 1024 * 1024, mimetype: 'image/png' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept a PDF file', () => {
        const file = { size: 5000, mimetype: 'application/pdf' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept a video file', () => {
        const file = { size: 100 * 1024 * 1024, mimetype: 'video/mp4' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept an audio file', () => {
        const file = { size: 10 * 1024 * 1024, mimetype: 'audio/mpeg' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept a plain text file', () => {
        const file = { size: 512, mimetype: 'text/plain' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept an RFC 822 email file', () => {
        const file = { size: 2048, mimetype: 'message/rfc822' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept a file exactly at the 500 MB limit', () => {
        const file = { size: MAX_FILE_SIZE, mimetype: 'image/jpeg' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });

      it('should accept various image subtypes', () => {
        const types = ['image/jpeg', 'image/png', 'image/gif', 'image/bmp', 'image/webp', 'image/tiff'];
        types.forEach(mimetype => {
          const file = { size: 1024, mimetype };
          expect(validateUpload(file)).toEqual({ valid: true });
        });
      });

      it('should accept various video subtypes', () => {
        const types = ['video/mp4', 'video/avi', 'video/quicktime', 'video/webm'];
        types.forEach(mimetype => {
          const file = { size: 1024, mimetype };
          expect(validateUpload(file)).toEqual({ valid: true });
        });
      });

      it('should accept various audio subtypes', () => {
        const types = ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac'];
        types.forEach(mimetype => {
          const file = { size: 1024, mimetype };
          expect(validateUpload(file)).toEqual({ valid: true });
        });
      });
    });

    describe('file size validation', () => {
      it('should reject a file exceeding 500 MB', () => {
        const file = { size: MAX_FILE_SIZE + 1, mimetype: 'image/png' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('exceeds the maximum allowed size of 500 MB');
      });

      it('should reject a very large file', () => {
        const file = { size: 1024 * 1024 * 1024, mimetype: 'video/mp4' }; // 1 GB
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('exceeds the maximum allowed size of 500 MB');
      });

      it('should reject an empty file (0 bytes)', () => {
        const file = { size: 0, mimetype: 'image/png' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('empty');
      });

      it('should reject when file size is missing', () => {
        const file = { mimetype: 'image/png' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('size');
      });
    });

    describe('MIME type validation', () => {
      it('should reject application/zip', () => {
        const file = { size: 1024, mimetype: 'application/zip' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('not allowed');
      });

      it('should reject application/javascript', () => {
        const file = { size: 1024, mimetype: 'application/javascript' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('not allowed');
      });

      it('should reject application/x-executable', () => {
        const file = { size: 1024, mimetype: 'application/x-executable' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('not allowed');
      });

      it('should reject text/html', () => {
        const file = { size: 1024, mimetype: 'text/html' };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('not allowed');
      });

      it('should reject when MIME type is missing', () => {
        const file = { size: 1024 };
        const result = validateUpload(file);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('MIME type');
      });

      it('should handle case-insensitive MIME types', () => {
        const file = { size: 1024, mimetype: 'IMAGE/PNG' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });
    });

    describe('edge cases', () => {
      it('should reject null file', () => {
        const result = validateUpload(null);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('No file provided');
      });

      it('should reject undefined file', () => {
        const result = validateUpload(undefined);
        expect(result.valid).toBe(false);
        expect(result.error).toContain('No file provided');
      });

      it('should accept a 1-byte file with valid type', () => {
        const file = { size: 1, mimetype: 'text/plain' };
        expect(validateUpload(file)).toEqual({ valid: true });
      });
    });
  });

  describe('isAllowedMimeType', () => {
    it('should return true for image/* types', () => {
      expect(isAllowedMimeType('image/png')).toBe(true);
      expect(isAllowedMimeType('image/jpeg')).toBe(true);
      expect(isAllowedMimeType('image/gif')).toBe(true);
    });

    it('should return true for video/* types', () => {
      expect(isAllowedMimeType('video/mp4')).toBe(true);
      expect(isAllowedMimeType('video/webm')).toBe(true);
    });

    it('should return true for audio/* types', () => {
      expect(isAllowedMimeType('audio/mpeg')).toBe(true);
      expect(isAllowedMimeType('audio/wav')).toBe(true);
    });

    it('should return true for application/pdf', () => {
      expect(isAllowedMimeType('application/pdf')).toBe(true);
    });

    it('should return true for text/plain', () => {
      expect(isAllowedMimeType('text/plain')).toBe(true);
    });

    it('should return true for message/rfc822', () => {
      expect(isAllowedMimeType('message/rfc822')).toBe(true);
    });

    it('should return false for disallowed types', () => {
      expect(isAllowedMimeType('application/zip')).toBe(false);
      expect(isAllowedMimeType('application/json')).toBe(false);
      expect(isAllowedMimeType('text/html')).toBe(false);
      expect(isAllowedMimeType('text/css')).toBe(false);
    });
  });

  describe('MAX_FILE_SIZE constant', () => {
    it('should be 524288000 bytes (500 MB)', () => {
      expect(MAX_FILE_SIZE).toBe(524288000);
    });
  });
});
