'use strict';

const multer = require('multer');

const { BadRequestError } = require('../../utils/errors');

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

// Recognised by their first bytes, not by the file name or the browser's
// Content-Type, both of which the uploader controls. The detected type is what
// the image is later served as, so a file that is really HTML can never come
// back out of GET /:id/image as something a browser would run.
const sniff = (buf) => {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
};

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 20 },
}).single('image');

// Optional multipart upload of one image in the `image` field. JSON bodies
// pass straight through. On success req.image is { data, content_type, size }.
const imageUpload = (req, res, next) => {
  parser(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new BadRequestError('Image must be 2 MB or smaller'));
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return next(new BadRequestError('Send one image, in the field named "image"'));
      }
      return next(new BadRequestError(err.message));
    }
    if (req.file) {
      const contentType = sniff(req.file.buffer);
      if (!contentType) return next(new BadRequestError('Image must be a PNG, JPEG or WebP file'));
      req.image = { data: req.file.buffer, content_type: contentType, size: req.file.size };
    }
    return next();
  });
};

module.exports = { imageUpload };
