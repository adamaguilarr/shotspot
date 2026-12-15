'use strict';

// Photo upload pipeline: multer (memory) -> file-type (magic bytes) -> sharp
// (auto-orient, resize to max 1600px, re-encode to WebP, strip ALL metadata
// incl. GPS EXIF) -> random filename on disk outside public/.

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const { UPLOAD_DIR } = require('../db');
const { ValidationError } = require('../middleware/validate');

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const FILENAME_RE = /^[a-f0-9]{32}\.webp$/;

const multerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 20, fieldSize: 100 * 1024, parts: 25 },
}).single('photo');

/** Express middleware: parses an optional multipart "photo" field with friendly errors. */
function photoUpload(req, res, next) {
  multerUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new ValidationError('Photo must be 5 MB or smaller.', 413));
      return next(new ValidationError('Upload one photo using the photo field.'));
    }
    next(err);
  });
}

let fileTypeFromBuffer;
async function detectType(buffer) {
  if (!fileTypeFromBuffer) ({ fileTypeFromBuffer } = await import('file-type')); // ESM-only package
  return fileTypeFromBuffer(buffer);
}

/** Validates and re-encodes an uploaded image buffer. Returns the saved filename. */
async function savePhoto(file) {
  if (!file || !file.buffer || file.buffer.length === 0) throw new ValidationError('The photo file is empty.');
  if (file.buffer.length > MAX_BYTES) throw new ValidationError('Photo must be 5 MB or smaller.', 413);

  const type = await detectType(file.buffer);
  if (!type || !ALLOWED_MIME.has(type.mime)) {
    throw new ValidationError('Photo must be a JPEG, PNG or WebP image.', 415);
  }

  let output;
  try {
    output = await sharp(file.buffer, { limitInputPixels: 50_000_000 })
      .rotate() // apply EXIF orientation before metadata is dropped
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }) // sharp writes no EXIF/ICC/XMP unless withMetadata() is called
      .toBuffer();
  } catch {
    throw new ValidationError('That image could not be read. Please try a different photo.', 415);
  }

  const filename = crypto.randomBytes(16).toString('hex') + '.webp';
  await fs.writeFile(path.join(UPLOAD_DIR, filename), output, { flag: 'wx' });
  return filename;
}

async function deletePhoto(filename) {
  if (!filename || !FILENAME_RE.test(filename)) return;
  try {
    await fs.unlink(path.join(UPLOAD_DIR, filename));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Failed to delete photo', filename, err);
  }
}

/** Route handler that only serves names matching the random-name pattern (no path traversal). */
function servePhoto(req, res, next) {
  const { filename } = req.params;
  if (!FILENAME_RE.test(filename)) return res.status(404).json({ error: 'Photo not found.' });
  res.sendFile(filename, { root: UPLOAD_DIR, maxAge: '30d', immutable: true, dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Photo not found.' });
  });
}

module.exports = { photoUpload, savePhoto, deletePhoto, servePhoto, FILENAME_RE };
